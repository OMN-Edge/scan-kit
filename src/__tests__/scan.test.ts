import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { openScan, WHOLE_BYTES } from '../scan.js';
import { packScan, packSeries, scanIndex, unpackSeries } from '../series.js';
import { ascii, file, i16, u16, type El } from './fixtures.js';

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

describe('a scan shown a slice at a time', { timeout: 120_000 }, () => {
  it('shows a slice of a scan after reading only that slice and the index, whatever the size of the whole', async () => {
    // 300 invented slices of 96 × 96 (18 KB each): about 5.5 MB, read through whatever reads the app gives (Spine's chunks, a local file).
    const files = Array.from({ length: 300 }, (_, i) => slice(300 - i, 96, true));
    const { blob } = await packScan(files);
    const packed = await bytesOf(blob);
    const asked: Array<[number, number]> = [];
    const scan = await openScan({ size: packed.length, read: async (a, b) => { asked.push([a, b]); return packed.slice(a, b); } });
    if (!scan || scan === 'too_large') throw new Error('not opened');
    expect(scan.count).toBe(300);
    const before = asked.length;
    const first = await scan.slice(0);
    // The first slice taken (z = 1).
    expect(first.ok && first.slice.order).toBe(1);
    const read = asked.slice(before).reduce((n, [a, b]) => n + (b - a), 0);
    // That slice and the three ahead of it, never the whole scan.
    expect(read).toBeLessThan(5 * 96 * 96 * 2 + 5 * 4096);
    expect(asked.reduce((n, [a, b]) => n + (b - a), 0)).toBeLessThan(packed.length / 10);
    const last = await scan.slice(299);
    expect(last.ok && last.slice.order).toBe(300);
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
  // Used by more than one app: it imports nothing but itself, React, and the decoders, and names no app that uses it.
  it('imports nothing of an app that uses it, and loads a decoder only when a slice needs it', () => {
    const dir = path.join(import.meta.dirname, '..');
    const sources = fs.readdirSync(dir).filter(f => /\.(ts|tsx)$/.test(f) && !f.endsWith('.d.ts')).map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')] as const);
    const imports = sources.flatMap(([f, src]) => [...src.matchAll(/from '([^']+)'|import\('([^']+)'\)|^import '([^']+)'/gm)].map(m => [f, m[1] ?? m[2] ?? m[3]!, m[2] ? 'lazy' : 'static'] as const));
    const DECODERS = ['@cornerstonejs/codec-openjpeg/decode', '@cornerstonejs/codec-charls/decode', '@cornerstonejs/codec-libjpeg-turbo-8bit/decode', 'jpeg-lossless-decoder-js'];
    expect(imports.filter(([, m]) => !m.startsWith('./') && m !== 'react' && !DECODERS.includes(m))).toEqual([]);
    // The decoders only in decode.ts, and only by import() when a slice of their form is opened: an app showing uncompressed scans loads none of them.
    expect(imports.filter(([, m]) => DECODERS.includes(m)).map(([f, m, how]) => `${f} ${how} ${m}`).sort()).toEqual(DECODERS.map(m => `decode.ts lazy ${m}`).sort());
    // Each written with its extension, so the build runs as it is in Node as well as in a bundler.
    expect(imports.filter(([, m]) => m.startsWith('./') && !m.endsWith('.js'))).toEqual([]);
    // Nor any path of an app's own (its docs, its pages).
    expect(sources.filter(([, src]) => /docs\/|web\/src/.test(src)).map(([f]) => f)).toEqual([]);
  });
});
