/**
 * Reading a DICOM file in the browser, for the viewer (README, "What the viewer never does"): the slice's size, its pixels, where it lies in the series, and the display settings saved
 * with it. Nothing else is read and nothing is computed from the image: no measure, no filter, no other plane. Uncompressed pixels only (explicit or implicit VR, little endian);
 * a compressed file is named as such, so the page can say it cannot show it, rather than show it wrong.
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
}

export type ReadResult = { ok: true; slice: Slice } | { ok: false; why: 'not_dicom' | 'compressed' | 'unsupported' };

const EXPLICIT_LE = '1.2.840.10008.1.2.1';
const IMPLICIT_LE = '1.2.840.10008.1.2';
/** VRs whose length is 4 bytes after two reserved ones, in explicit VR. */
const LONG_VR = new Set(['OB', 'OD', 'OF', 'OL', 'OW', 'SQ', 'UC', 'UN', 'UR', 'UT', 'OV', 'SV', 'UV']);
const UNDEFINED = 0xffffffff;

const tag = (g: number, e: number) => (g << 16 | e) >>> 0;
const T = {
  transferSyntax: tag(0x0002, 0x0010), rows: tag(0x0028, 0x0010), columns: tag(0x0028, 0x0011), bitsAllocated: tag(0x0028, 0x0100), pixelRepresentation: tag(0x0028, 0x0103),
  samples: tag(0x0028, 0x0002), photometric: tag(0x0028, 0x0004), slope: tag(0x0028, 0x1053), intercept: tag(0x0028, 0x1052), center: tag(0x0028, 0x1050), width: tag(0x0028, 0x1051),
  instance: tag(0x0020, 0x0013), position: tag(0x0020, 0x0032), orientation: tag(0x0020, 0x0037), series: tag(0x0020, 0x000e), frames: tag(0x0028, 0x0008), pixelData: tag(0x7fe0, 0x0010),
};
const WANTED = new Set(Object.values(T));

/** The text of an element, without its padding. */
const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b).replace(/[\0 ]+$/, '').trim();
/** The first of a backslash-separated list of numbers, or all of them. */
const numbers = (b: Uint8Array) => text(b).split('\\').map(Number).filter(n => Number.isFinite(n));

/** Reads the elements this viewer needs from one file. */
function elements(buf: ArrayBuffer): Map<number, Uint8Array> | 'not_dicom' {
  const bytes = new Uint8Array(buf);
  if (bytes.length < 132 || text(bytes.subarray(128, 132)) !== 'DICM') return 'not_dicom';
  const view = new DataView(buf);
  const found = new Map<number, Uint8Array>();
  let pos = 132;
  let explicit = true;
  let switched = false;
  while (pos + 8 <= bytes.length) {
    const group = view.getUint16(pos, true);
    // The file meta group is always explicit; the dataset after it is as its transfer syntax says.
    if (group !== 0x0002 && !switched) {
      switched = true;
      const ts = found.get(T.transferSyntax);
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
      if (length === UNDEFINED) { found.set(t, new Uint8Array(0)); found.set(0, new Uint8Array([1])); break; } // encapsulated: compressed
      found.set(t, bytes.subarray(pos, Math.min(bytes.length, pos + length)));
      break;
    }
    if (length === UNDEFINED) continue; // a sequence of unknown length: walk into it
    if (WANTED.has(t)) found.set(t, bytes.subarray(pos, pos + length));
    pos += length;
  }
  return found;
}

/** One file read into a slice, or why it cannot be shown. */
export function readSlice(buf: ArrayBuffer): ReadResult {
  const e = elements(buf);
  if (e === 'not_dicom') return { ok: false, why: 'not_dicom' };
  const ts = e.get(T.transferSyntax);
  const syntax = ts ? text(ts) : EXPLICIT_LE;
  if (e.has(0) || (syntax !== EXPLICIT_LE && syntax !== IMPLICIT_LE)) return { ok: false, why: 'compressed' };
  const u16 = (k: number) => { const b = e.get(k); return b && b.length >= 2 ? new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(0, true) : null; };
  const rows = u16(T.rows), columns = u16(T.columns), bits = u16(T.bitsAllocated) ?? 16, signed = u16(T.pixelRepresentation) === 1, samples = u16(T.samples) ?? 1;
  const data = e.get(T.pixelData);
  const frames = e.get(T.frames) ? numbers(e.get(T.frames)!)[0] ?? 1 : 1;
  if (!rows || !columns || !data || samples !== 1 || frames !== 1 || (bits !== 8 && bits !== 16)) return { ok: false, why: 'unsupported' };
  const count = rows * columns;
  if (data.length < count * (bits / 8)) return { ok: false, why: 'unsupported' };
  // A copy, aligned, so the pixels do not keep the whole file alive and can be read as 16-bit values.
  const copy = data.slice(0, count * (bits / 8));
  const pixels = bits === 8 ? copy : signed ? new Int16Array(copy.buffer, 0, count) : new Uint16Array(copy.buffer, 0, count);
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
    ok: true,
    slice: {
      rows, columns, pixels,
      slope: e.get(T.slope) ? numbers(e.get(T.slope)!)[0] ?? 1 : 1, intercept: e.get(T.intercept) ? numbers(e.get(T.intercept)!)[0] ?? 0 : 0,
      window: center !== undefined && width !== undefined && width > 0 ? { center, width } : null,
      inverted: e.get(T.photometric) ? text(e.get(T.photometric)!) === 'MONOCHROME1' : false,
      order, series: e.get(T.series) ? text(e.get(T.series)!) : '',
    },
  };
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
