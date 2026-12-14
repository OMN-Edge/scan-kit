import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { KEEP_CHUNKS, READS_AT_ONCE, openChunked } from '../chunked.js';
import { openScan, WHOLE_BYTES } from '../scan.js';
import { packScan, packSeries, scanIndex, unpackSeries } from '../series.js';
import { CHUNK, START, sealFile } from '../sps2.js';
import { ascii, file, i16, u16, type El } from './fixtures.js';
import { sodium } from './sodium.js';

/** An invented slice of `n` × `n` values, at height `z`, with or without a saved window. */
const slice = (z: number, n: number, window: boolean, fill = (i: number) => (i % 2000) - 1000): File => {
  const els: El[] = [
    [0x0020, 0x000e, 'UI', ascii('1.2.3.4')], [0x0020, 0x0013, 'IS', ascii(String(z))],
    [0x0020, 0x0032, 'DS', ascii(`0\\0\\${z}`)], [0x0020, 0x0037, 'DS', ascii('1\\0\\0\\0\\1\\0')],
    [0x0028, 0x0002, 'US', u16(1)], [0x0028, 0x0004, 'CS', ascii('MONOCHROME2')], [0x0028, 0x0010, 'US', u16(n)], [0x0028, 0x0011, 'US', u16(n)],
    [0x0028, 0x0100, 'US', u16(16)], [0x0028, 0x0103, 'US', u16(1)],
    ...(window ? [[0x0028, 0x1050, 'DS', ascii('0')], [0x0028, 0x1051, 'DS', ascii('2000')]] as El[] : []),
    [0x0028, 0x1052, 'DS', ascii('0')], [0x0028, 0x1053, 'DS', ascii('1')],
    [0x7fe0, 0x0010, 'OW', i16(...Array.from({ length: n * n }, (_, i) => fill(i)))],
  ];
  return new File([file(els)], `IMG${String(z).padStart(4, '0')}.dcm`);
};
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

describe('a scan kept in form 2', () => {
  it('keeps the slices in the order they were taken, with the range of the slices that save no window, and the other files after them', async () => {
    const files = [slice(3, 4, false, () => 50), slice(1, 4, false, i => i), slice(2, 4, true, () => 9999), new File([new Uint8Array([1, 2, 3])], 'DICOMDIR-note.txt')];
    const { blob, index } = await packScan(files);
    expect(index.slices.map(s => s.name)).toEqual(['IMG0001.dcm', 'IMG0002.dcm', 'IMG0003.dcm']);
    // The windowed slice's values (9999) are not in the range: it is drawn with its own window.
    expect(index.range).toEqual({ min: 0, max: 50 });
    expect(index.others).toEqual([{ name: 'DICOMDIR-note.txt', size: 3, why: 'not_dicom' }]);
    const bytes = await bytesOf(blob);
    // Read back whole (for a zip to the patient): the slices in order, then the others, each file as it came.
    const back = unpackSeries(bytes)!;
    expect(back.map(f => f.name)).toEqual(['IMG0001.dcm', 'IMG0002.dcm', 'IMG0003.dcm', 'DICOMDIR-note.txt']);
    expect(back[0]!.bytes).toEqual(await bytesOf(files[1]!));
    // The index alone tells where each slice lies; a record that does not add up to its size is refused.
    const r = scanIndex(bytes, bytes.length);
    expect(r && 'form' in r && r.form === 2 && r.at.map((a, i) => bytes.subarray(a, a + r.index.slices[i]!.size).length)).toEqual(index.slices.map(s => s.size));
    expect(scanIndex(bytes.subarray(0, 4), bytes.length)).toEqual({ need: 8 });
    expect(scanIndex(bytes, bytes.length + 1)).toBeNull();
    // Form 1 is still known, and read whole.
    expect(scanIndex(await bytesOf(await packSeries(files)), (await packSeries(files)).size)).toEqual({ form: 1 });
  });
});

describe('a sealed record read a piece at a time', { timeout: 30_000 }, () => {
  const at = { clinic: 'c', file: 'f', record: 'r' };
  const seal = async (content: Uint8Array) => { const s = await sodium(); const key = s.crypto_secretbox_keygen(); return { s, key, sealed: await bytesOf(await sealFile(s, key, new Blob([content as Uint8Array<ArrayBuffer>]), { ...at, name: 'x', type: 'application/octet-stream' })) }; };
  /** Range reads of `sealed`, counted, as Spine answers them. */
  const reader = (sealed: Uint8Array) => { const asked: Array<[number, number]> = []; return { asked, read: async (a: number, b: number) => { asked.push([a, b]); return sealed.slice(a, b + 1); } }; };

  it('fetches only the chunks that hold the bytes asked for, and keeps the last ones opened', async () => {
    const content = new Uint8Array(CHUNK * 3 + 500).map((_, i) => i % 251);
    const { s, key, sealed } = await seal(content);
    const r = reader(sealed);
    const c = (await openChunked(s, key, r.read, at))!;
    expect(c.header.size).toBe(content.length);
    // Bytes across the boundary of chunks 1 and 2: those two, and the header, are fetched; nothing else.
    expect(await c.read(CHUNK * 2 - 10, CHUNK * 2 + 10)).toEqual(content.slice(CHUNK * 2 - 10, CHUNK * 2 + 10));
    expect(r.asked.map(([a]) => a)).toEqual([0, START + (CHUNK + 16), START + 2 * (CHUNK + 16)]);
    await c.read(CHUNK * 2, CHUNK * 2 + 5);
    expect(r.asked).toHaveLength(3);
    expect(await c.read(content.length - 3, content.length)).toEqual(content.slice(-3));
  });

  it('refuses a chunk swapped for another, a short answer, or a header of another record', async () => {
    const content = new Uint8Array(CHUNK * 2 + 10).fill(7);
    const { s, key, sealed } = await seal(content);
    const swapped = sealed.slice();
    swapped.set(sealed.subarray(START, START + CHUNK + 16), START + CHUNK + 16);
    const c = (await openChunked(s, key, reader(swapped).read, at))!;
    await expect(c.read(CHUNK, CHUNK + 1)).rejects.toThrow(/does not open/);
    const short = (await openChunked(s, key, async (a, b) => sealed.slice(a, a === 0 ? b + 1 : b), at))!;
    await expect(short.read(0, 1)).rejects.toThrow(/came/);
    expect(await openChunked(s, key, reader(sealed).read, { ...at, record: 'other' })).toBeNull();
  });
});

describe('reading chunks without crowding Spine', { timeout: 30_000 }, () => {
  const at = { clinic: 'c', file: 'f', record: 'r' };
  const sealedOf = async (n: number) => { const s = await sodium(); const key = s.crypto_secretbox_keygen(); const content = new Uint8Array(CHUNK * n).map((_, i) => i % 251); return { s, key, content, sealed: await bytesOf(await sealFile(s, key, new Blob([content]), { ...at, name: 'x', type: 'x' })) }; };

  it('reads three chunks at a time at most, however many are asked at once', async () => {
    const { s, key, content, sealed } = await sealedOf(8);
    let now = 0, most = 0;
    const read = async (a: number, b: number) => { now++; most = Math.max(most, now); await new Promise(r => setTimeout(r, 5)); now--; return sealed.slice(a, b + 1); };
    const c = (await openChunked(s, key, read, at))!;
    most = 0;
    const all = await c.read(0, content.length);
    expect(all).toEqual(content);
    expect(most).toBe(READS_AT_ONCE);
  });

  it('tries a read again when it fails (a server busy, no free slot), and gives up after a few tries', async () => {
    const { s, key, content, sealed } = await sealedOf(2);
    let fails = 2;
    const flaky = async (a: number, b: number) => { if (a > 0 && fails-- > 0) throw new Error('429 too_many_reads'); return sealed.slice(a, b + 1); };
    const c = (await openChunked(s, key, flaky, at, KEEP_CHUNKS, async () => undefined))!;
    expect(await c.read(CHUNK, CHUNK + 4)).toEqual(content.slice(CHUNK, CHUNK + 4));
    const never = (await openChunked(s, key, async (a, b) => { if (a > 0) throw new Error('down'); return sealed.slice(a, b + 1); }, at, KEEP_CHUNKS, async () => undefined))!;
    await expect(never.read(0, 4)).rejects.toThrow('down');
  });

  it('does not make a read nobody wants any more when its turn comes, and reads whole what is read whole', async () => {
    const { s, key, content, sealed } = await sealedOf(12);
    const made: number[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>(r => { release = r; });
    const read = async (a: number, b: number) => { if (a > 0) { made.push(a); await gate; } return sealed.slice(a, b + 1); };
    const c = (await openChunked(s, key, read, at, 2))!;
    // Eight chunks asked, then the reader moves on: those whose turn had not come are not read.
    let want = true;
    const asked = Array.from({ length: 8 }, (_, i) => c.read(i * CHUNK, i * CHUNK + 1, () => want).catch(() => 'dropped'));
    while (made.length < READS_AT_ONCE) await new Promise(r => setTimeout(r, 5));
    want = false;
    release();
    const out = await Promise.all(asked);
    expect(out.filter(x => x === 'dropped')).toHaveLength(8 - READS_AT_ONCE);
    expect(made).toHaveLength(READS_AT_ONCE);
    // A whole read of more chunks than are kept loses none of them.
    const whole = (await openChunked(s, key, async (a, b) => sealed.slice(a, b + 1), at, 2))!;
    expect(await whole.read(0, content.length)).toEqual(content);
  });
});

describe('a scan shown a slice at a time', { timeout: 60_000 }, () => {
  it('shows a slice of a scan of several chunks after fetching only the chunks that hold it', async () => {
    // 300 invented slices of 96 × 96 (18 KB each): about 5.5 MB, two chunks.
    const files = Array.from({ length: 300 }, (_, i) => slice(300 - i, 96, true));
    const { blob } = await packScan(files);
    const s = await sodium();
    const key = s.crypto_secretbox_keygen();
    const sealed = await bytesOf(await sealFile(s, key, blob, { clinic: 'c', file: 'f', record: 'r', name: 'Tomografie', type: 'x' }));
    const asked: Array<[number, number]> = [];
    const c = (await openChunked(s, key, async (a, b) => { asked.push([a, b]); return sealed.slice(a, b + 1); }, { clinic: 'c', file: 'f', record: 'r' }))!;
    const scan = await openScan({ size: c.header.size, read: (a, b) => c.read(a, b) });
    if (!scan || scan === 'too_large') throw new Error('not opened');
    expect(scan.count).toBe(300);
    const first = await scan.slice(0);
    // The first slice taken (z = 1), read from the first chunk: the header and one chunk fetched, of a record of two.
    expect(first.ok && first.slice.order).toBe(1);
    expect(asked).toHaveLength(2);
    expect(sealed.length).toBeGreaterThan(START + CHUNK + 16);
    const last = await scan.slice(299);
    expect(last.ok && last.slice.order).toBe(300);
    expect(asked).toHaveLength(3);
  });

  it('reads a scan kept in form 1 whole, and not one too large to hold', async () => {
    const files = [slice(2, 4, true), slice(1, 4, true)];
    const packed = await bytesOf(await packSeries(files));
    const scan = await openScan({ size: packed.length, read: async (a, b) => packed.slice(a, b) });
    if (!scan || scan === 'too_large') throw new Error('not opened');
    expect(scan.count).toBe(2);
    expect((await scan.slice(0)).ok && ((await scan.slice(0)) as { slice: { order: number } }).slice.order).toBe(1);
    expect(await openScan({ size: WHOLE_BYTES + 1, read: async (a, b) => packed.slice(a, Math.min(b, packed.length)) })).toBe('too_large');
  });
});

describe('the package', () => {
  // It is to be moved out and used by more than one app: it imports nothing but itself and React, and names no app that uses it.
  it('imports nothing of an app that uses it', () => {
    const dir = path.join(import.meta.dirname, '..');
    const sources = fs.readdirSync(dir).filter(f => /\.(ts|tsx)$/.test(f)).map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')] as const);
    const imports = sources.flatMap(([f, src]) => [...src.matchAll(/from '([^']+)'|import\('([^']+)'\)/g)].map(m => [f, m[1] ?? m[2]!] as const));
    expect(imports.filter(([, m]) => !m.startsWith('./') && m !== 'react')).toEqual([]);
    // Each written with its extension, so the build runs as it is in Node as well as in a bundler.
    expect(imports.filter(([, m]) => m.startsWith('./') && !m.endsWith('.js'))).toEqual([]);
    // Nor any path of an app's own (its docs, its pages).
    expect(sources.filter(([, src]) => /docs\/|web\/src/.test(src)).map(([f]) => f)).toEqual([]);
  });
});
