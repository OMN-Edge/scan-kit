import { openSlice, sliceHead } from './dicom.js';

/**
 * A scan's slices kept as one record: the files of a DICOM series (a CBCT is a few hundred), one after another behind an index, simple on purpose: four bytes that say which form,
 * the index's length (4 bytes, big-endian), the index (JSON), then each file's bytes in the index's order. Nothing is changed in the files themselves.
 *
 * - Form 1 (`MSER`): the index holds each file's name and size, in the order chosen; the viewer reads every file to put them in order.
 * - Form 2 (`MSR2`, `packScan`): the index holds the slices already in the order they were taken, with what the viewer needs to show any one of them alone: where it lies in the
 *   record, and the series' range of values for files that save no display window. So a viewer reads the index first and then only the slices it shows (`openScan`).
 */
export const SERIES_TYPE = 'application/vnd.scan-kit.dicom-series';
export const isSeries = (type: string) => type === SERIES_TYPE;
const MAGIC = [0x4d, 0x53, 0x45, 0x52];
const MAGIC2 = [0x4d, 0x53, 0x52, 0x32];

export async function packSeries(files: readonly File[]): Promise<Blob> {
  const index = new TextEncoder().encode(JSON.stringify(files.map(f => ({ name: f.name, size: f.size }))));
  const head = new Uint8Array(8 + index.length);
  head.set(MAGIC); new DataView(head.buffer).setUint32(4, index.length, false); head.set(index, 8);
  return new Blob([head, ...files]);
}

/** The files of a packed series, as named and sized in its index; null when it is not one, or its sizes do not add up to what is there. */
export function unpackSeries(bytes: Uint8Array): Array<{ name: string; bytes: Uint8Array }> | null {
  if (bytes.length >= 8 && MAGIC2.every((b, i) => bytes[i] === b)) {
    // Form 2: the slices in order, then the files kept after them.
    const r = scanIndex(bytes, bytes.length);
    if (!r || !('form' in r) || r.form !== 2) return null;
    let pos = bytes.length - [...r.index.slices, ...r.index.others].reduce((n, e) => n + e.size, 0);
    return [...r.index.slices, ...r.index.others].map(e => { const out = { name: e.name, bytes: bytes.subarray(pos, pos + e.size) }; pos += e.size; return out; });
  }
  if (bytes.length < 8 || MAGIC.some((b, i) => bytes[i] !== b)) return null;
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, false);
  if (8 + len > bytes.length) return null;
  let index: Array<{ name: string; size: number }>;
  try { index = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len))); } catch { return null; }
  if (!Array.isArray(index) || index.some(e => typeof e?.name !== 'string' || !Number.isInteger(e?.size) || e.size < 0)) return null;
  let at = 8 + len;
  const out = index.map(e => { const b = bytes.subarray(at, at + e.size); at += e.size; return { name: e.name, bytes: b }; });
  return at === bytes.length ? out : null;
}

/** Form 2's index: the slices in order, each with its file's name and where it lies after the index; the range of values for slices with no saved window; files left out. */
export interface ScanIndex {
  v: 2;
  slices: Array<{ name: string; size: number }>;
  range: { min: number; max: number } | null;
  /** Files that are not slices of the scan this viewer can read: kept after the slices, named, never shown (a slice in a compressed form it does not open, a file that is not DICOM). */
  others: Array<{ name: string; size: number; why: 'compressed' | 'not_dicom' | 'unsupported' }>;
}

/**
 * Packs the files of one scan in form 2: each file read once, here, for where its slice lies and its values (a compressed one decoded only when it saves no window of its own); the slices put in the order they were taken (by name where they do not
 * say); the files that are not readable slices kept after them, as they came, and counted. The bytes go into the record as they are: what is returned is a Blob of the files.
 */
export async function packScan(files: readonly File[]): Promise<{ blob: Blob; index: ScanIndex }> {
  const slices: Array<{ file: File; order: number; name: string }> = [];
  const others: Array<{ file: File; why: 'compressed' | 'not_dicom' | 'unsupported' }> = [];
  let min = Infinity, max = -Infinity;
  for (const f of files) {
    const buf = await f.arrayBuffer();
    // A compressed slice that saves its own window is indexed from its header: decoding it (a JPEG 2000 slice of 512 × 512 takes a quarter of a second) would add nothing the
    // index keeps. Every other slice is read whole here: an uncompressed one costs nothing more, and a compressed one with no window holds values the range needs.
    const h = await sliceHead(buf);
    if (h.ok && h.compressed && h.window) { slices.push({ file: f, order: h.order, name: f.webkitRelativePath || f.name }); continue; }
    const r = await openSlice(buf);
    if (!r.ok) { others.push({ file: f, why: r.why }); continue; }
    slices.push({ file: f, order: r.slice.order, name: f.webkitRelativePath || f.name });
    // Only slices with no saved window are drawn with the series' range: the range is theirs.
    if (!r.slice.window) for (let i = 0; i < r.slice.pixels.length; i++) { const v = r.slice.pixels[i]! * r.slice.slope + r.slice.intercept; if (v < min) min = v; if (v > max) max = v; }
  }
  slices.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const index: ScanIndex = {
    v: 2,
    slices: slices.map(x => ({ name: x.file.name, size: x.file.size })),
    range: Number.isFinite(min) ? { min, max } : null,
    others: others.map(x => ({ name: x.file.name, size: x.file.size, why: x.why })),
  };
  const json = new TextEncoder().encode(JSON.stringify(index));
  const head = new Uint8Array(8 + json.length);
  head.set(MAGIC2); new DataView(head.buffer).setUint32(4, json.length, false); head.set(json, 8);
  return { blob: new Blob([head, ...slices.map(x => x.file), ...others.map(x => x.file)]), index };
}

/**
 * Where a packed scan's index ends and what it says, from its first bytes: `{ need }` when more bytes are needed to read it (the index's whole length is known from the first eight),
 * the index of form 2 with each slice's place (`at`, from the record's first byte), or form 1 (read whole, `unpackSeries`), or null when it is neither or does not add up to `size`.
 */
export function scanIndex(first: Uint8Array, size: number): { need: number } | { form: 1 } | { form: 2; index: ScanIndex; at: number[] } | null {
  if (first.length < 8) return { need: 8 };
  const form = MAGIC.every((b, i) => first[i] === b) ? 1 : MAGIC2.every((b, i) => first[i] === b) ? 2 : 0;
  if (!form) return null;
  if (form === 1) return { form: 1 };
  const len = new DataView(first.buffer, first.byteOffset, first.byteLength).getUint32(4, false);
  if (8 + len > size) return null;
  if (first.length < 8 + len) return { need: 8 + len };
  let index: ScanIndex;
  try { index = JSON.parse(new TextDecoder().decode(first.subarray(8, 8 + len))) as ScanIndex; } catch { return null; }
  const ok = (e: unknown): e is { name: string; size: number } => typeof (e as { name?: unknown })?.name === 'string' && Number.isSafeInteger((e as { size?: unknown }).size) && (e as { size: number }).size >= 0;
  if (index?.v !== 2 || !Array.isArray(index.slices) || !Array.isArray(index.others) || !index.slices.every(ok) || !index.others.every(ok)) return null;
  if (index.range !== null && !(Number.isFinite(index.range?.min) && Number.isFinite(index.range?.max))) return null;
  const at: number[] = [];
  let pos = 8 + len;
  for (const e of index.slices) { at.push(pos); pos += e.size; }
  for (const e of index.others) pos += e.size;
  return pos === size ? { form: 2, index, at } : null;
}
