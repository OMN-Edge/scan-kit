import { decodable, decodeFrame, frameOf, inflate, lossy, SYNTAX } from './decode.js';

/**
 * Reading a DICOM file in the browser, for the viewer (README, "What the viewer never does"): the slice's size, its pixels, where it lies in the series, and the display settings saved
 * with it. Nothing else is read and nothing is computed from the image: no measure, no filter, no other plane. `readSlice` reads uncompressed pixels (explicit or implicit VR,
 * little endian) at once; `openSlice` also opens the compressed forms `decode.ts` knows, each decoder loaded when first needed. A form neither knows is named as such, so the page
 * can say it cannot show it, rather than show it wrong.
 */

export interface Slice {
  rows: number; columns: number;
  /** The stored values, as numbers (before the file's rescale). */
  pixels: Int16Array | Uint16Array | Uint8Array;
  /** value × slope + intercept: what the file says the stored values mean. */
  slope: number; intercept: number;
  /** The display window saved in the file (centre and width, in rescaled values), if it has one. */
  window: { center: number; width: number } | null;
  /** MONOCHROME1 shows low values white; MONOCHROME2 shows them black. */
  inverted: boolean;
  /** Where the slice lies, for putting the series in order: the position along the slices' normal if the file says, else its instance number. */
  order: number;
  series: string;
  /** Stored with lossy compression (by its transfer syntax, or as the file says): what is shown is what the file holds, which may not be every value that was taken. */
  lossy: boolean;
}

export type ReadResult = { ok: true; slice: Slice } | { ok: false; why: 'not_dicom' | 'compressed' | 'unsupported' };

const EXPLICIT_LE = SYNTAX.explicit;
const IMPLICIT_LE = SYNTAX.implicit;
/** VRs whose length is 4 bytes after two reserved ones, in explicit VR. */
const LONG_VR = new Set(['OB', 'OD', 'OF', 'OL', 'OW', 'SQ', 'UC', 'UN', 'UR', 'UT', 'OV', 'SV', 'UV']);
const UNDEFINED = 0xffffffff;

const tag = (g: number, e: number) => (g << 16 | e) >>> 0;
const T = {
  transferSyntax: tag(0x0002, 0x0010), rows: tag(0x0028, 0x0010), columns: tag(0x0028, 0x0011), bitsAllocated: tag(0x0028, 0x0100), pixelRepresentation: tag(0x0028, 0x0103),
  samples: tag(0x0028, 0x0002), photometric: tag(0x0028, 0x0004), slope: tag(0x0028, 0x1053), intercept: tag(0x0028, 0x1052), center: tag(0x0028, 0x1050), width: tag(0x0028, 0x1051),
  bitsStored: tag(0x0028, 0x0101), lossy: tag(0x0028, 0x2110), groupLength: tag(0x0002, 0x0000), instance: tag(0x0020, 0x0013), position: tag(0x0020, 0x0032), orientation: tag(0x0020, 0x0037), series: tag(0x0020, 0x000e), frames: tag(0x0028, 0x0008), pixelData: tag(0x7fe0, 0x0010),
};
const WANTED = new Set(Object.values(T));

/** The text of an element, without its padding. */
const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b).replace(/[\0 ]+$/, '').trim();
/** The first of a backslash-separated list of numbers, or all of them. */
const numbers = (b: Uint8Array) => text(b).split('\\').map(Number).filter(n => Number.isFinite(n));

/** What one file holds for the viewer: the elements it needs, its transfer syntax, and its pixel data's items when they are encapsulated (compressed). */
interface Parsed { found: Map<number, Uint8Array>; syntax: string; encapsulated: Uint8Array | null }

/**
 * Reads the elements this viewer needs from one file. A deflated file's dataset cannot be walked as it is: where it starts is said (`deflated`), to be inflated and read again with
 * `dataset`, the inflated bytes after the meta group.
 */
function elements(buf: ArrayBuffer, inflated?: { meta: number; dataset: Uint8Array }): Parsed | 'not_dicom' | { deflated: number } {
  let bytes = new Uint8Array(buf);
  if (bytes.length < 132 || text(bytes.subarray(128, 132)) !== 'DICM') return 'not_dicom';
  if (inflated) {
    const whole = new Uint8Array(inflated.meta + inflated.dataset.length);
    whole.set(bytes.subarray(0, inflated.meta)); whole.set(inflated.dataset, inflated.meta);
    bytes = whole;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = new Map<number, Uint8Array>();
  let pos = 132;
  let explicit = true;
  let switched = false;
  let metaEnd = 0;
  let encapsulated: Uint8Array | null = null;
  while (pos + 8 <= bytes.length) {
    const group = view.getUint16(pos, true);
    // The file meta group is always explicit; the dataset after it is as its transfer syntax says. It ends where its group length says, or where its group does.
    if (!switched && (metaEnd ? pos >= metaEnd : group !== 0x0002)) {
      switched = true;
      const ts = found.get(T.transferSyntax);
      if (ts && text(ts) === SYNTAX.deflated && !inflated) return { deflated: pos };
      explicit = !ts || text(ts) !== IMPLICIT_LE;
    }
    const t = tag(group, view.getUint16(pos + 2, true));
    let length: number;
    let vr = '';
    if (group === 0xfffe) { pos += 8; continue; } // an item or a delimiter, met while walking through a sequence: its contents are read as they come
    if (explicit) {
      vr = String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!);
      if (LONG_VR.has(vr)) { length = view.getUint32(pos + 8, true); pos += 12; } else { length = view.getUint16(pos + 6, true); pos += 8; }
    } else { length = view.getUint32(pos + 4, true); pos += 8; }
    if (t === T.pixelData) {
      // Encapsulated (compressed): its items, to be opened by `openSlice`.
      if (length === UNDEFINED) { encapsulated = bytes.subarray(pos); break; }
      found.set(t, bytes.subarray(pos, Math.min(bytes.length, pos + length)));
      break;
    }
    if (length === UNDEFINED) continue; // a sequence of unknown length: walk into it
    if (t === T.groupLength && length === 4) metaEnd = pos + 4 + view.getUint32(pos, true);
    if (WANTED.has(t)) found.set(t, bytes.subarray(pos, pos + length));
    pos += length;
  }
  const ts = found.get(T.transferSyntax);
  return { found, syntax: inflated ? EXPLICIT_LE : ts ? text(ts) : EXPLICIT_LE, encapsulated };
}

/** What a slice is, from its header, before its pixels are read: or why it cannot be one. */
type Head = Omit<Slice, 'pixels'> & { bits: 8 | 16; bitsStored: number; signed: boolean };
function headOf(e: Map<number, Uint8Array>, syntax: string): Head | 'unsupported' {
  const u16 = (k: number) => { const b = e.get(k); return b && b.length >= 2 ? new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(0, true) : null; };
  const rows = u16(T.rows), columns = u16(T.columns), bits = u16(T.bitsAllocated) ?? 16, signed = u16(T.pixelRepresentation) === 1, samples = u16(T.samples) ?? 1;
  const frames = e.get(T.frames) ? numbers(e.get(T.frames)!)[0] ?? 1 : 1;
  if (!rows || !columns || samples !== 1 || frames !== 1 || (bits !== 8 && bits !== 16)) return 'unsupported';
  const center = e.get(T.center) ? numbers(e.get(T.center)!)[0] : undefined;
  const width = e.get(T.width) ? numbers(e.get(T.width)!)[0] : undefined;
  const position = e.get(T.position) ? numbers(e.get(T.position)!) : [];
  const orientation = e.get(T.orientation) ? numbers(e.get(T.orientation)!) : [];
  let order = e.get(T.instance) ? numbers(e.get(T.instance)!)[0] ?? 0 : 0;
  if (position.length === 3 && orientation.length === 6) {
    // Along the normal of the slice's plane (the cross product of its row and column directions): the order the slices were taken in.
    const [a, b, c, d, f, g] = orientation as [number, number, number, number, number, number];
    const n = [b * g - c * f, c * d - a * g, a * f - b * d];
    order = position[0]! * n[0]! + position[1]! * n[1]! + position[2]! * n[2]!;
  }
  return {
    rows, columns, bits, signed, bitsStored: u16(T.bitsStored) ?? bits,
    slope: e.get(T.slope) ? numbers(e.get(T.slope)!)[0] ?? 1 : 1, intercept: e.get(T.intercept) ? numbers(e.get(T.intercept)!)[0] ?? 0 : 0,
    window: center !== undefined && width !== undefined && width > 0 ? { center, width } : null,
    inverted: e.get(T.photometric) ? text(e.get(T.photometric)!) === 'MONOCHROME1' : false,
    order, series: e.get(T.series) ? text(e.get(T.series)!) : '',
    lossy: lossy(syntax, e.get(T.lossy) ? text(e.get(T.lossy)!) : null),
  };
}

/** The slice from its header and its stored values (little endian, as many bytes as its bits allocated), or why not. */
function sliceOf(h: Head, data: Uint8Array): ReadResult {
  const count = h.rows * h.columns;
  if (data.length < count * (h.bits / 8)) return { ok: false, why: 'unsupported' };
  // A copy, aligned, so the pixels do not keep the whole file alive and can be read as 16-bit values.
  const copy = data.slice(0, count * (h.bits / 8));
  const pixels = h.bits === 8 ? copy : h.signed ? new Int16Array(copy.buffer, 0, count) : new Uint16Array(copy.buffer, 0, count);
  const { bits: _b, bitsStored: _s, signed: _g, ...rest } = h;
  return { ok: true, slice: { ...rest, pixels } };
}

/** One uncompressed file read into a slice, at once, or why it cannot be shown: a compressed one is said to be (`compressed`), for `openSlice` to open. */
export function readSlice(buf: ArrayBuffer): ReadResult {
  const p = elements(buf);
  if (p === 'not_dicom') return { ok: false, why: 'not_dicom' };
  if ('deflated' in p || p.encapsulated || (p.syntax !== EXPLICIT_LE && p.syntax !== IMPLICIT_LE)) return { ok: false, why: 'compressed' };
  return readParsed(p);
}

/**
 * One file opened into a slice, whatever form of those this package knows it is stored in (README, "What it opens"): uncompressed as `readSlice` reads it, deflated by inflating its
 * dataset, encapsulated by decoding its frame with the decoder for its transfer syntax, loaded the first time one is needed. A form it does not know is `compressed`; a file in a
 * known form whose frame does not decode to the size its header says is `unsupported`.
 */
export async function openSlice(buf: ArrayBuffer): Promise<ReadResult> {
  let p = elements(buf);
  if (p === 'not_dicom') return { ok: false, why: 'not_dicom' };
  if ('deflated' in p) {
    const at = p.deflated;
    const dataset = await inflate(new Uint8Array(buf, at)).catch(() => null);
    if (!dataset) return { ok: false, why: 'unsupported' };
    p = elements(buf, { meta: at, dataset });
    if (p === 'not_dicom' || 'deflated' in p) return { ok: false, why: 'unsupported' };
  }
  if (!p.encapsulated) return p.syntax === EXPLICIT_LE || p.syntax === IMPLICIT_LE ? readParsed(p) : { ok: false, why: 'compressed' };
  if (!decodable(p.syntax)) return { ok: false, why: 'compressed' };
  const h = headOf(p.found, p.syntax);
  const frame = frameOf(p.encapsulated);
  if (h === 'unsupported' || !frame) return { ok: false, why: 'unsupported' };
  const values = await decodeFrame(p.syntax, frame, { rows: h.rows, columns: h.columns, bytesPerValue: h.bits / 8, bitsStored: h.bitsStored, signed: h.signed }).catch(() => null);
  return values ? sliceOf(h, values) : { ok: false, why: 'unsupported' };
}

/**
 * What `packScan` needs of a file without decoding it: where its slice lies and whether it saves a window, read from its header, and whether its pixels are compressed in a form
 * opened here. A file that is not a slice says why, as `openSlice` would (a compressed form not opened here: `compressed`).
 */
export async function sliceHead(buf: ArrayBuffer): Promise<{ ok: true; order: number; window: boolean; compressed: boolean } | { ok: false; why: 'not_dicom' | 'compressed' | 'unsupported' }> {
  let p = elements(buf);
  if (p === 'not_dicom') return { ok: false, why: 'not_dicom' };
  if ('deflated' in p) {
    const at = p.deflated;
    const dataset = await inflate(new Uint8Array(buf, at)).catch(() => null);
    p = dataset ? elements(buf, { meta: at, dataset }) : 'not_dicom';
    if (p === 'not_dicom' || 'deflated' in p) return { ok: false, why: 'unsupported' };
  }
  const known = p.encapsulated ? decodable(p.syntax) : p.syntax === EXPLICIT_LE || p.syntax === IMPLICIT_LE;
  if (!known) return { ok: false, why: 'compressed' };
  const h = headOf(p.found, p.syntax);
  if (h === 'unsupported' || (!p.encapsulated && !p.found.get(T.pixelData))) return { ok: false, why: 'unsupported' };
  return { ok: true, order: h.order, window: !!h.window, compressed: !!p.encapsulated };
}

function readParsed(p: Parsed): ReadResult {
  const h = headOf(p.found, p.syntax);
  const data = p.found.get(T.pixelData);
  return h === 'unsupported' || !data ? { ok: false, why: 'unsupported' } : sliceOf(h, data);
}

/**
 * A slice's grey levels, as the file says to show them: the saved window (DICOM's linear function, PS3.3 C.11.2.1.2), or, when the file has none, the series' own range from
 * its lowest to its highest value, straight. Nothing is chosen by the viewer and nothing can be changed by the person looking.
 */
export function greys(s: Slice, range: { min: number; max: number }): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(new ArrayBuffer(s.rows * s.columns * 4));
  const lo = s.window ? s.window.center - 0.5 - (s.window.width - 1) / 2 : range.min;
  const span = s.window ? s.window.width - 1 : Math.max(1, range.max - range.min);
  for (let i = 0; i < s.pixels.length; i++) {
    const v = s.pixels[i]! * s.slope + s.intercept;
    let g = ((v - lo) / span) * 255;
    g = g < 0 ? 0 : g > 255 ? 255 : g;
    if (s.inverted) g = 255 - g;
    const o = i * 4;
    out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
  }
  return out;
}

/** The lowest and highest rescaled values of a series, for the files that save no window. */
export function rangeOf(slices: readonly Slice[]) {
  let min = Infinity, max = -Infinity;
  for (const s of slices) for (let i = 0; i < s.pixels.length; i++) { const v = s.pixels[i]! * s.slope + s.intercept; if (v < min) min = v; if (v > max) max = v; }
  return { min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 1 };
}
