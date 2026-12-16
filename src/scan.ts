import { openSlice, rangeOf, type ReadResult, type Slice } from './dicom.js';
import { scanIndex, unpackSeries } from './series.js';

/**
 * A scan as the viewer reads it: how many slices, the range of values for slices with no saved window (the same for every slice, so nothing changes as one moves through it), and
 * any one slice when it is asked for. A scan kept in form 2 is read a slice at a time; one in form 1, or files opened from a computer, are read whole first.
 */
export interface ScanSource {
  count: number;
  range: { min: number; max: number };
  /** Slice `i` (0 is the first taken), or why it cannot be shown. */
  slice(i: number): Promise<ReadResult>;
  /** Files of the scan that are not shown, named (a slice in a compressed form this package does not open, a file that is not DICOM). */
  others: Array<{ name: string; why: 'compressed' | 'not_dicom' | 'unsupported' }>;
}

/** How many slices on each side of the one shown are fetched ahead, so moving through the scan does not wait. */
export const AHEAD = 3;

/** The most a scan read whole may be: its slices are all held at once. Form 2 has no such limit. */
export const WHOLE_BYTES = 1024 * 1024 * 1024;

/** Slices already read (files opened from a computer), in the order they were taken. */
export function fromSlices(slices: readonly Slice[], others: ScanSource['others'] = []): ScanSource {
  const sorted = [...slices].sort((a, b) => a.order - b.order);
  return { count: sorted.length, range: rangeOf(sorted.filter(s => !s.window)), others, slice: async (i: number): Promise<ReadResult> => (sorted[i] ? { ok: true, slice: sorted[i] } : { ok: false, why: 'unsupported' }) };
}

/** Form 1 (or anything whole): every file read (a compressed one decoded), the slices of the series kept in order. */
export async function fromWhole(bytes: Uint8Array): Promise<ScanSource | null> {
  const files = unpackSeries(bytes);
  if (!files) return null;
  const slices: Slice[] = [];
  const others: ScanSource['others'] = [];
  for (const f of files) {
    const r = await openSlice(f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength) as ArrayBuffer);
    if (r.ok) slices.push(r.slice); else others.push({ name: f.name, why: r.why });
  }
  return fromSlices(slices, others);
}

/**
 * A packed scan, read from its content a piece at a time (`read(from, to)`: bytes `from` to `to`, not included, as `openChunked` gives them): the index first, then each slice when
 * it is asked for, with the slices around it fetched ahead. Form 1 is read whole, when it is no larger than `WHOLE_BYTES`. null when it is not a packed scan, or 'too_large'.
 */
export async function openScan(content: { size: number; read(from: number, to: number, wanted?: () => boolean): Promise<Uint8Array> }): Promise<ScanSource | 'too_large' | null> {
  let r = scanIndex(await content.read(0, Math.min(content.size, 64 * 1024)), content.size);
  if (r && 'need' in r) r = scanIndex(await content.read(0, Math.min(content.size, r.need)), content.size);
  if (!r || 'need' in r) return null;
  if (r.form === 1) return content.size > WHOLE_BYTES ? 'too_large' : fromWhole(await content.read(0, content.size));
  const { index, at } = r;
  const asked = new Map<number, Promise<ReadResult>>();
  // The slice last asked for: a slice far from it (scrolled past) is no longer wanted, and its read is not made if its turn has not come.
  let current = 0;
  const near = (i: number) => () => Math.abs(i - current) <= AHEAD * 4;
  const get = (i: number): Promise<ReadResult> => {
    const had = asked.get(i);
    if (had) return had;
    const p: Promise<ReadResult> = content.read(at[i]!, at[i]! + index.slices[i]!.size, near(i)).then(b => openSlice(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer));
    p.catch(() => { if (asked.get(i) === p) asked.delete(i); });
    asked.set(i, p);
    // Only the slices near the one shown are kept read: the rest are fetched again if asked.
    for (const k of asked.keys()) if (Math.abs(k - i) > AHEAD * 4) asked.delete(k);
    return p;
  };
  return {
    count: index.slices.length,
    range: index.range ?? { min: 0, max: 1 },
    others: index.others.map(o => ({ name: o.name, why: o.why })),
    async slice(i: number): Promise<ReadResult> {
      if (i < 0 || i >= index.slices.length) return { ok: false, why: 'unsupported' };
      current = i;
      const shown = get(i);
      for (let d = 1; d <= AHEAD; d++) for (const k of [i + d, i - d]) if (k >= 0 && k < index.slices.length) void get(k).catch(() => undefined);
      return shown;
    },
  };
}
