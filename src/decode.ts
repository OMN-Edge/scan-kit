/**
 * The compressed forms a DICOM slice may be stored in, opened back into the values that were stored (README, "What it opens"). Each decoder is loaded the first time a slice in its
 * form is met, never before: an app that shows only uncompressed scans loads none of them. A decoder gives back the values as the file holds them; nothing is computed from them.
 */

/** The transfer syntaxes read here, by their DICOM UIDs (PS3.5, section 10 and Annex A). */
export const SYNTAX = {
  explicit: '1.2.840.10008.1.2.1',
  implicit: '1.2.840.10008.1.2',
  deflated: '1.2.840.10008.1.2.1.99',
  jpegBaseline: '1.2.840.10008.1.2.4.50',
  jpegLossless: '1.2.840.10008.1.2.4.57',
  jpegLosslessFirstOrder: '1.2.840.10008.1.2.4.70',
  jpegLS: '1.2.840.10008.1.2.4.80',
  jpegLSNear: '1.2.840.10008.1.2.4.81',
  j2kLossless: '1.2.840.10008.1.2.4.90',
  j2k: '1.2.840.10008.1.2.4.91',
  rle: '1.2.840.10008.1.2.5',
} as const;

type Codec = 'jpegLossless' | 'jpegLS' | 'j2k' | 'jpeg' | 'rle';
const CODEC: Record<string, Codec> = {
  [SYNTAX.jpegLossless]: 'jpegLossless', [SYNTAX.jpegLosslessFirstOrder]: 'jpegLossless',
  [SYNTAX.jpegLS]: 'jpegLS', [SYNTAX.jpegLSNear]: 'jpegLS',
  [SYNTAX.j2kLossless]: 'j2k', [SYNTAX.j2k]: 'j2k',
  [SYNTAX.jpegBaseline]: 'jpeg',
  [SYNTAX.rle]: 'rle',
};

/** Whether slices stored in this transfer syntax are opened here (the encapsulated ones; the deflated one is read as explicit once inflated). */
export const decodable = (syntax: string) => syntax in CODEC;

/**
 * Whether a slice in this transfer syntax may hold values that are not the ones taken: JPEG baseline always, JPEG 2000 (.91) and near-lossless JPEG-LS (.81) unless the file says
 * no loss was made, any syntax when the file says there was ((0028,2110) "01", a slice compressed with loss before it was stored this way).
 */
export function lossy(syntax: string, said: string | null): boolean {
  if (said === '01') return true;
  if (syntax === SYNTAX.jpegBaseline) return true;
  return (syntax === SYNTAX.j2k || syntax === SYNTAX.jpegLSNear) && said !== '00';
}

const UNDEFINED = 0xffffffff;

/**
 * The bytes of the one frame held in encapsulated pixel data (PS3.5, A.4): the Basic Offset Table item first (empty or not), then the fragments, each an item, up to the
 * sequence delimiter. A slice is one frame, so every fragment is part of it, joined in order. null when the items do not add up.
 */
export function frameOf(enc: Uint8Array): Uint8Array | null {
  const view = new DataView(enc.buffer, enc.byteOffset, enc.byteLength);
  const parts: Uint8Array[] = [];
  let pos = 0, first = true;
  while (pos + 8 <= enc.length) {
    const group = view.getUint16(pos, true), element = view.getUint16(pos + 2, true), length = view.getUint32(pos + 4, true);
    pos += 8;
    if (group !== 0xfffe) return null;
    if (element === 0xe0dd) break;
    if (element !== 0xe000 || length === UNDEFINED || pos + length > enc.length) return null;
    if (!first) parts.push(enc.subarray(pos, pos + length));
    first = false;
    pos += length;
  }
  if (!parts.length) return null;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** The dataset of a deflated file (`SYNTAX.deflated`), inflated: the bytes after the file meta group are raw deflate (PS3.5, A.5). */
export async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * RLE Lossless (PS3.5, Annex G): a header of sixteen 32-bit numbers (how many segments, then where each starts), then each segment a byte plane, PackBits-encoded, the most
 * significant plane first. Written here: small enough not to need a library.
 */
export function decodeRle(frame: Uint8Array, count: number, bytesPerValue: number): Uint8Array | null {
  if (frame.length < 64) return null;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const segments = view.getUint32(0, true);
  if (segments !== bytesPerValue) return null;
  const out = new Uint8Array(count * bytesPerValue);
  for (let s = 0; s < segments; s++) {
    const start = view.getUint32(4 + s * 4, true);
    const end = s + 1 < segments ? view.getUint32(8 + s * 4, true) : frame.length;
    if (start < 64 || end > frame.length || start > end) return null;
    // Little endian: the most significant plane (segment 0) is each value's last byte.
    const at = bytesPerValue - 1 - s;
    let i = start, n = 0;
    while (i < end && n < count) {
      const c = (frame[i++]! << 24) >> 24;
      if (c >= 0) { for (let k = 0; k <= c && i < end && n < count; k++) out[(n++) * bytesPerValue + at] = frame[i++]!; }
      else if (c !== -128) { const v = frame[i++]!; for (let k = 0; k < 1 - c && n < count; k++) out[(n++) * bytesPerValue + at] = v; }
    }
    if (n < count) return null;
  }
  return out;
}

/** An Emscripten build of a codec, its WebAssembly inline (the packages' `decode` builds), made once and kept. */
type Wasm = Record<string, new () => { getEncodedBuffer(n: number): Uint8Array; decode(): void; getDecodedBuffer(): Uint8Array; getFrameInfo(): { width: number; height: number; bitsPerSample: number; componentCount: number }; delete?(): void }>;
const made = new Map<string, Promise<Wasm>>();
const wasm = (name: string, load: () => Promise<{ default: (o: object) => Promise<Wasm> }>) => {
  let m = made.get(name);
  // Each module its own options object, quiet (OpenJPEG writes to the console as it reads): Emscripten makes the object it is given the module itself.
  if (!m) { m = load().then(x => x.default({ print: () => undefined, printErr: () => undefined })); made.set(name, m); m.catch(() => made.delete(name)); }
  return m;
};

async function viaWasm(module: Promise<Wasm>, decoder: string, frame: Uint8Array, rows: number, columns: number): Promise<Uint8Array | null> {
  const d = new (await module)[decoder]!();
  try {
    d.getEncodedBuffer(frame.length).set(frame);
    d.decode();
    const info = d.getFrameInfo();
    if (info.width !== columns || info.height !== rows || info.componentCount !== 1) return null;
    return new Uint8Array(d.getDecodedBuffer()).slice();
  } finally { d.delete?.(); }
}

/**
 * One frame decoded to the values as the file stores them, little endian, `bytesPerValue` each (what the uncompressed path reads), or null when it does not decode to a frame of
 * this size. JPEG Lossless and JPEG-LS give a signed value's bits as they were stored, so a value stored in fewer than its allocated bits is given its sign back here.
 */
export async function decodeFrame(syntax: string, frame: Uint8Array, o: { rows: number; columns: number; bytesPerValue: number; bitsStored: number; signed: boolean }): Promise<Uint8Array | null> {
  const count = o.rows * o.columns;
  let out: Uint8Array | null = null;
  switch (CODEC[syntax]) {
    case 'rle': out = decodeRle(frame, count, o.bytesPerValue); break;
    case 'j2k': out = await viaWasm(wasm('j2k', () => import('@cornerstonejs/codec-openjpeg/decode')), 'J2KDecoder', frame, o.rows, o.columns); break;
    case 'jpegLS': out = await viaWasm(wasm('jpegLS', () => import('@cornerstonejs/codec-charls/decode')), 'JpegLSDecoder', frame, o.rows, o.columns); break;
    case 'jpeg': out = await viaWasm(wasm('jpeg', () => import('@cornerstonejs/codec-libjpeg-turbo-8bit/decode')), 'JPEGDecoder', frame, o.rows, o.columns); break;
    case 'jpegLossless': {
      const { Decoder } = await import('jpeg-lossless-decoder-js');
      const d = new Decoder();
      const own = frame.slice();
      const got = new Uint8Array(d.decompress(own.buffer, 0, own.length));
      out = d.frame?.dimX === o.columns && d.frame?.dimY === o.rows && d.frame?.numComp === 1 ? got : null;
      break;
    }
    default: return null;
  }
  if (!out || out.length < count * o.bytesPerValue) return null;
  out = out.length === count * o.bytesPerValue ? out : out.slice(0, count * o.bytesPerValue);
  const codec = CODEC[syntax];
  if (o.signed && o.bytesPerValue === 2 && o.bitsStored < 16 && (codec === 'jpegLossless' || codec === 'jpegLS')) {
    const v = new Uint16Array(out.buffer, out.byteOffset, count), shift = 32 - o.bitsStored;
    for (let i = 0; i < count; i++) v[i] = ((v[i]! << shift) >> shift) & 0xffff;
  }
  return out;
}
