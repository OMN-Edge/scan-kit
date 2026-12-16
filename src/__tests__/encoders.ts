/**
 * Compressed slices made here, at run time, from invented values: never a real scan. The codecs' own encoders where their packages have one (JPEG 2000, JPEG-LS, JPEG baseline);
 * RLE and JPEG Lossless (Process 14, first-order prediction) written here, as small as the standard allows, so each decoder is checked against values known before encoding.
 */
import { createRequire } from 'node:module';
import { ascii, file, u16, type El } from './fixtures.js';

/** An invented 16-bit image: a ramp, a sharp edge and a band that wraps around, so every size of difference between neighbours is met. */
export function pattern(rows: number, columns: number, bits = 16): Uint16Array {
  const max = (1 << bits) - 1;
  return new Uint16Array(rows * columns).map((_, i) => {
    const x = i % columns, y = Math.floor(i / columns);
    if (y % 7 === 3) return (x * 4099 + y * 31) & max;
    return x < columns / 2 ? Math.min(max, x * 37 + y * 11) : max - ((x * 13 + y * 5) & 0xff);
  });
}

/** The header of an invented single-frame slice (no pixel data). */
export function head(o: { rows: number; columns: number; bits?: 8 | 16; stored?: number; signed?: boolean; window?: boolean; z?: number; lossy?: '00' | '01' }): El[] {
  const bits = o.bits ?? 16;
  return [
    [0x0020, 0x000e, 'UI', ascii('1.2.3.4')], [0x0020, 0x0013, 'IS', ascii(String(o.z ?? 1))],
    [0x0020, 0x0032, 'DS', ascii(`0\\0\\${o.z ?? 1}`)], [0x0020, 0x0037, 'DS', ascii('1\\0\\0\\0\\1\\0')],
    [0x0028, 0x0002, 'US', u16(1)], [0x0028, 0x0004, 'CS', ascii('MONOCHROME2')], [0x0028, 0x0010, 'US', u16(o.rows)], [0x0028, 0x0011, 'US', u16(o.columns)],
    [0x0028, 0x0100, 'US', u16(bits)], [0x0028, 0x0101, 'US', u16(o.stored ?? bits)], [0x0028, 0x0103, 'US', u16(o.signed ? 1 : 0)],
    ...(o.window ? [[0x0028, 0x1050, 'DS', ascii('2000')], [0x0028, 0x1051, 'DS', ascii('4000')]] as El[] : []),
    [0x0028, 0x1052, 'DS', ascii('0')], [0x0028, 0x1053, 'DS', ascii('1')],
    ...(o.lossy ? [[0x0028, 0x2110, 'CS', ascii(o.lossy)]] as El[] : []),
  ];
}

const join = (parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const item = (element: number, body: Uint8Array) => {
  const h = new DataView(new ArrayBuffer(8)); h.setUint16(0, 0xfffe, true); h.setUint16(2, element, true); h.setUint32(4, body.length, true);
  return join([new Uint8Array(h.buffer), body]);
};
const even = (b: Uint8Array) => (b.length % 2 ? join([b, new Uint8Array(1)]) : b);

/**
 * A file whose pixel data is encapsulated: the Basic Offset Table (empty, or with the frame's one offset), then the frame in `pieces` fragments, then the sequence delimiter.
 */
export function encapsulatedFile(dataset: El[], syntax: string, frame: Uint8Array, pieces = 1, offsets = false): ArrayBuffer {
  const start = new Uint8Array(file([...dataset, [0x7fe0, 0x0010, 'OB', 'encapsulated']], syntax));
  // `file` wrote the pixel data's header and an empty Basic Offset Table item; one with an offset is written instead when asked.
  const before = offsets ? start.subarray(0, start.length - 8) : start;
  const bot = offsets ? [item(0xe000, new Uint8Array(4))] : [];
  // Fragments of even length, as the standard asks, split at even places: only the last is padded, after the frame's end.
  const size = Math.ceil(frame.length / pieces / 2) * 2;
  const fragments = Array.from({ length: pieces }, (_, i) => item(0xe000, even(frame.subarray(i * size, Math.min(frame.length, (i + 1) * size)))));
  const end = new DataView(new ArrayBuffer(8)); end.setUint16(0, 0xfffe, true); end.setUint16(2, 0xe0dd, true);
  return join([before, ...bot, ...fragments, new Uint8Array(end.buffer)]).buffer;
}

const bytesOf = (v: Uint16Array | Uint8Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/** RLE Lossless (PS3.5, Annex G): each byte plane PackBits-encoded, the most significant first; runs of three or more repeated, the rest literal. */
export function rle(values: Uint16Array | Uint8Array): Uint8Array {
  const per = values instanceof Uint16Array ? 2 : 1;
  const planes = Array.from({ length: per }, (_, s) => Uint8Array.from(values, v => (v >> (8 * (per - 1 - s))) & 0xff));
  const segments = planes.map(p => {
    const out: number[] = [];
    let i = 0;
    while (i < p.length) {
      let run = 1;
      while (i + run < p.length && run < 128 && p[i + run] === p[i]) run++;
      if (run >= 3) { out.push(257 - run, p[i]!); i += run; continue; }
      const from = i;
      while (i < p.length && i - from < 128 && !(i + 2 < p.length && p[i] === p[i + 1] && p[i] === p[i + 2])) i++;
      out.push(i - from - 1, ...p.subarray(from, i));
    }
    if (out.length % 2) out.push(0x80);
    return Uint8Array.from(out);
  });
  const header = new DataView(new ArrayBuffer(64));
  header.setUint32(0, per, true);
  let at = 64;
  segments.forEach((s, k) => { header.setUint32(4 + k * 4, at, true); at += s.length; });
  return join([new Uint8Array(header.buffer), ...segments]);
}

/**
 * JPEG Lossless, Process 14 with first-order prediction (selection value 1, PS3.5's .70), precision `bits`: one Huffman table for the seventeen difference categories, every code five
 * bits long, which the standard allows and keeps this encoder short. A difference is taken modulo 2^16 (ITU T.81, H.1.2.1).
 */
export function jpegLossless(values: Uint16Array, rows: number, columns: number, bits = 16): Uint8Array {
  const out: number[] = [0xff, 0xd8];
  const marker = (m: number, body: number[]) => out.push(0xff, m, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body);
  marker(0xc3, [bits, rows >> 8, rows & 0xff, columns >> 8, columns & 0xff, 1, 1, 0x11, 0]);
  const counts = Array(16).fill(0); counts[4] = 17;
  marker(0xc4, [0x00, ...counts, ...Array.from({ length: 17 }, (_, k) => k)]);
  marker(0xda, [1, 1, 0x00, 1, 0, 0]);
  let acc = 0, n = 0;
  const put = (v: number, len: number) => {
    for (let b = len - 1; b >= 0; b--) {
      acc = (acc << 1) | ((v >> b) & 1); n++;
      if (n === 8) { out.push(acc); if (acc === 0xff) out.push(0); acc = 0; n = 0; }
    }
  };
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const i = y * columns + x;
    const pred = x > 0 ? values[i - 1]! : y > 0 ? values[i - columns]! : 1 << (bits - 1);
    let d = (values[i]! - pred) & 0xffff;
    if (d > 32768) d -= 65536;
    const ssss = d === 0 ? 0 : 32 - Math.clz32(Math.abs(d));
    put(ssss, 5);
    if (ssss > 0 && ssss < 16) put(d > 0 ? d : d + (1 << ssss) - 1, ssss);
  }
  if (n) put(0xff, 8 - n);
  out.push(0xff, 0xd9);
  return Uint8Array.from(out);
}

type Encoder = { getDecodedBuffer(info: object): Uint8Array; encode(): void; getEncodedBuffer(): Uint8Array; setQuality?(lossless: boolean, q: number): void; setNearLossless?(n: number): void; delete?(): void };
const need = createRequire(import.meta.url);
const encoders = new Map<string, Record<string, new () => Encoder> | Promise<Record<string, new () => Encoder>>>();
async function encodeWith(pkg: string, cls: string, values: Uint16Array | Uint8Array, rows: number, columns: number, bits: number, setup?: (e: Encoder) => void): Promise<Uint8Array> {
  // Each Emscripten module made once, with its own options object (the module makes it itself).
  let m = encoders.get(pkg);
  if (!m) { m = (need(pkg) as (o: object) => Promise<Record<string, new () => Encoder>>)({ print: () => undefined, printErr: () => undefined }); encoders.set(pkg, m); }
  m = await m;
  const e = new (m as Record<string, new () => Encoder>)[cls]!();
  e.getDecodedBuffer({ width: columns, height: rows, bitsPerSample: bits, componentCount: 1, isSigned: false, isUsingColorTransform: false }).set(bytesOf(values));
  setup?.(e);
  e.encode();
  const out = new Uint8Array(e.getEncodedBuffer()).slice();
  e.delete?.();
  return out;
}
/** JPEG 2000 by OpenJPEG's own encoder: reversible, or with loss at `quality` (a compression ratio). */
export const j2k = (v: Uint16Array, rows: number, columns: number, quality?: number) => encodeWith('@cornerstonejs/codec-openjpeg', 'J2KEncoder', v, rows, columns, 16, quality ? e => e.setQuality!(false, quality) : undefined);
/** JPEG-LS by CharLS's own encoder: lossless, or within `near` of each value. */
export const jpegLS = (v: Uint16Array, rows: number, columns: number, bits = 16, near = 0) => encodeWith('@cornerstonejs/codec-charls', 'JpegLSEncoder', v, rows, columns, bits, near ? e => e.setNearLossless!(near) : undefined);
/** JPEG baseline (8-bit, with loss) by libjpeg-turbo's own encoder. */
export const jpeg = (v: Uint8Array, rows: number, columns: number) => encodeWith('@cornerstonejs/codec-libjpeg-turbo-8bit', 'JPEGEncoder', v, rows, columns, 8, e => (e as unknown as { setQuality(q: number): void }).setQuality(90));

/**
 * A deflated file (PS3.5, A.5): the meta group as it is, with its group length when asked, then the dataset in explicit VR, raw deflate. `lookalike` deflates it by hand so the
 * compressed bytes begin 02 00, as the meta group's own elements do: an empty fixed-Huffman block (not the last), then the dataset in a stored block, then an empty last one. A
 * reader that took the end of the meta group from where group 0002 stops would read on into the deflated bytes; the group length says where it ends.
 */
export async function deflatedFile(dataset: El[], withGroupLength: boolean, lookalike = false): Promise<ArrayBuffer> {
  const syntax = '1.2.840.10008.1.2.1.99';
  const plain = new Uint8Array(file(dataset, syntax));
  const tsValue = ascii(syntax);
  const metaEnd = 132 + 8 + tsValue.length;
  const stream = new Blob([plain.subarray(metaEnd)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const raw = plain.subarray(metaEnd);
  const packed = lookalike
    ? join([Uint8Array.from([0x02, 0x00, raw.length & 0xff, raw.length >> 8, ~raw.length & 0xff, (~raw.length >> 8) & 0xff]), raw, Uint8Array.from([0x01, 0x00, 0x00, 0xff, 0xff])])
    : new Uint8Array(await new Response(stream).arrayBuffer());
  const parts: Uint8Array[] = [plain.subarray(0, 132)];
  if (withGroupLength) { const g = new DataView(new ArrayBuffer(12)); g.setUint16(0, 2, true); g.setUint16(2, 0, true); g.setUint8(4, 85); g.setUint8(5, 76); g.setUint16(6, 4, true); g.setUint32(8, 8 + tsValue.length, true); parts.push(new Uint8Array(g.buffer)); }
  parts.push(plain.subarray(132, metaEnd), packed);
  return join(parts).buffer;
}

