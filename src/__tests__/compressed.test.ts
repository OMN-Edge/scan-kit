import { describe, expect, it } from 'vitest';
import { openSlice, readSlice } from '../dicom.js';
import { SYNTAX } from '../decode.js';
import { openScan } from '../scan.js';
import { packScan } from '../series.js';
import { deflatedFile, encapsulatedFile, head, j2k, jpeg, jpegLossless, jpegLS, pattern, rle } from './encoders.js';
import { file, i16, type El } from './fixtures.js';

const R = 48, C = 64;
const open = async (buf: ArrayBuffer) => { const r = await openSlice(buf); if (!r.ok) throw new Error(`not opened: ${r.why}`); return r.slice; };
const most = (a: ArrayLike<number>, b: ArrayLike<number>) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!)); return m; };

describe('a compressed slice opened to the values it stores', { timeout: 60_000 }, () => {
  it('opens JPEG Lossless (Process 14, both of its syntaxes) to exactly the values encoded', async () => {
    const v = pattern(R, C);
    for (const syntax of [SYNTAX.jpegLosslessFirstOrder, SYNTAX.jpegLossless]) {
      const s = await open(encapsulatedFile(head({ rows: R, columns: C }), syntax, jpegLossless(v, R, C)));
      expect([...s.pixels]).toEqual([...v]);
      expect(s.lossy).toBe(false);
    }
  });

  it('gives a signed value stored in fewer bits than it has its sign back, as the uncompressed file would hold it', async () => {
    // Twelve bits stored, signed: -2048 to 2047, encoded as the codec sees them (their twelve bits).
    const signed = Int16Array.from({ length: R * C }, (_, i) => ((i * 97) % 4096) - 2048);
    const stored = Uint16Array.from(signed, x => x & 0xfff);
    for (const [syntax, frame] of [[SYNTAX.jpegLosslessFirstOrder, jpegLossless(stored, R, C, 12)], [SYNTAX.jpegLS, await jpegLS(stored, R, C, 12)]] as const) {
      const s = await open(encapsulatedFile(head({ rows: R, columns: C, stored: 12, signed: true }), syntax, frame));
      expect(s.pixels).toBeInstanceOf(Int16Array);
      expect([...s.pixels]).toEqual([...signed]);
    }
  });

  it('opens JPEG 2000: reversible exactly; with loss close to the values and said to be lossy', async () => {
    const v = pattern(R, C);
    const exact = await open(encapsulatedFile(head({ rows: R, columns: C }), SYNTAX.j2kLossless, await j2k(v, R, C)));
    expect([...exact.pixels]).toEqual([...v]);
    expect(exact.lossy).toBe(false);
    const lossy = await open(encapsulatedFile(head({ rows: R, columns: C }), SYNTAX.j2k, await j2k(v, R, C, 4)));
    expect(lossy.lossy).toBe(true);
    expect(most(lossy.pixels, v)).toBeLessThan(4096);
    // The same syntax, said by the file to have lost nothing: not lossy.
    expect((await open(encapsulatedFile(head({ rows: R, columns: C, lossy: '00' }), SYNTAX.j2k, await j2k(v, R, C)))).lossy).toBe(false);
  });

  it('opens JPEG-LS: lossless exactly; near-lossless within its bound and said to be lossy', async () => {
    const v = pattern(R, C);
    const exact = await open(encapsulatedFile(head({ rows: R, columns: C }), SYNTAX.jpegLS, await jpegLS(v, R, C)));
    expect([...exact.pixels]).toEqual([...v]);
    const near = await open(encapsulatedFile(head({ rows: R, columns: C }), SYNTAX.jpegLSNear, await jpegLS(v, R, C, 16, 3)));
    expect(most(near.pixels, v)).toBeLessThanOrEqual(3);
    expect(near.lossy).toBe(true);
  });

  it('opens RLE Lossless exactly, sixteen bits and eight', async () => {
    const v = pattern(R, C);
    expect([...(await open(encapsulatedFile(head({ rows: R, columns: C }), SYNTAX.rle, rle(v)))).pixels]).toEqual([...v]);
    const v8 = Uint8Array.from(v, x => x & 0xff);
    expect([...(await open(encapsulatedFile(head({ rows: R, columns: C, bits: 8 }), SYNTAX.rle, rle(v8)))).pixels]).toEqual([...v8]);
  });

  it('opens JPEG baseline (eight bits) close to the values, said to be lossy', async () => {
    const v8 = Uint8Array.from({ length: R * C }, (_, i) => (i % C) * 6);
    const s = await open(encapsulatedFile(head({ rows: R, columns: C, bits: 8 }), SYNTAX.jpegBaseline, await jpeg(v8, R, C)));
    expect(s.lossy).toBe(true);
    const mean = Array.from(s.pixels).reduce((n, x, i) => n + Math.abs(x - v8[i]!), 0) / v8.length;
    expect(mean).toBeLessThan(4);
  });

  it('opens a deflated file, with its meta group\'s length or without it', async () => {
    const values = [-1000, 0, 500, 1000];
    const ds: El[] = [...head({ rows: 2, columns: 2, signed: true }), [0x7fe0, 0x0010, 'OW', i16(...values)]];
    for (const withLength of [true, false]) expect([...(await open(await deflatedFile(ds, withLength))).pixels]).toEqual(values);
    // Deflated bytes that begin as the meta group's elements do: its group length says where it ends.
    expect([...(await open(await deflatedFile(ds, true, true))).pixels]).toEqual(values);
    expect(readSlice(await deflatedFile(ds, true))).toEqual({ ok: false, why: 'compressed' });
  });

  it('joins a frame split across fragments, after a Basic Offset Table that is not empty', async () => {
    const v = pattern(R, C);
    const s = await open(encapsulatedFile(head({ rows: R, columns: C }), SYNTAX.j2kLossless, await j2k(v, R, C), 3, true));
    expect([...s.pixels]).toEqual([...v]);
  });

  it('still names a form it does not open, leaves compressed files to openSlice, and does not show a frame of another size than its header says', async () => {
    const frame = jpegLossless(pattern(R, C), R, C);
    // High-Throughput JPEG 2000: no decoder here.
    expect(await openSlice(encapsulatedFile(head({ rows: R, columns: C }), '1.2.840.10008.1.2.4.201', frame))).toEqual({ ok: false, why: 'compressed' });
    expect(readSlice(encapsulatedFile(head({ rows: R, columns: C }), SYNTAX.jpegLosslessFirstOrder, frame))).toEqual({ ok: false, why: 'compressed' });
    for (const rows of [R + 1, R - 1]) expect(await openSlice(encapsulatedFile(head({ rows, columns: C }), SYNTAX.jpegLosslessFirstOrder, frame))).toEqual({ ok: false, why: 'unsupported' });
    expect(await openSlice(encapsulatedFile(head({ rows: R - 1, columns: C }), SYNTAX.j2kLossless, await j2k(pattern(R, C), R, C)))).toEqual({ ok: false, why: 'unsupported' });
    expect(await openSlice(encapsulatedFile(head({ rows: R, columns: C }), SYNTAX.j2kLossless, new Uint8Array([1, 2, 3, 4])))).toEqual({ ok: false, why: 'unsupported' });
  });

  it('says an uncompressed slice was compressed with loss before, when its file says so', async () => {
    const s = await open(file([...head({ rows: 2, columns: 2, lossy: '01' }), [0x7fe0, 0x0010, 'OW', i16(1, 2, 3, 4)]]));
    expect(s.lossy).toBe(true);
    const plain = await open(file([...head({ rows: 2, columns: 2 }), [0x7fe0, 0x0010, 'OW', i16(1, 2, 3, 4)]]));
    expect(plain.lossy).toBe(false);
  });
});

describe('a scan of compressed slices kept in form 2', { timeout: 60_000 }, () => {
  it('indexes compressed slices with the others, takes their values into the range, and opens one alone', async () => {
    const a = pattern(R, C), b = Uint16Array.from(pattern(R, C), x => x >> 1);
    const files = [
      new File([encapsulatedFile(head({ rows: R, columns: C, z: 2 }), SYNTAX.j2kLossless, await j2k(a, R, C))], 'B.dcm'),
      new File([encapsulatedFile(head({ rows: R, columns: C, z: 1 }), SYNTAX.rle, rle(b))], 'A.dcm'),
      new File([encapsulatedFile(head({ rows: R, columns: C, z: 3 }), '1.2.840.10008.1.2.4.201', new Uint8Array(8))], 'C.dcm'),
    ];
    const { blob, index } = await packScan(files);
    expect(index.slices.map(s => s.name)).toEqual(['A.dcm', 'B.dcm']);
    // A compressed slice with its own window is indexed from its header, never decoded here: its frame here is not even a frame, and it still takes its place; its values are
    // not in the range (it is drawn with its window).
    const windowed = new File([encapsulatedFile(head({ rows: R, columns: C, z: 0, window: true }), SYNTAX.j2kLossless, new Uint8Array(8))], 'W.dcm');
    const withWindow = await packScan([...files, windowed]);
    expect(withWindow.index.slices.map(s => s.name)).toEqual(['W.dcm', 'A.dcm', 'B.dcm']);
    expect(withWindow.index.range).toEqual(index.range);
    expect(index.others).toEqual([{ name: 'C.dcm', size: files[2]!.size, why: 'compressed' }]);
    expect(index.range).toEqual({ min: Math.min(...a, ...b), max: Math.max(...a, ...b) });
    const packed = new Uint8Array(await blob.arrayBuffer());
    const asked: Array<[number, number]> = [];
    const scan = await openScan({ size: packed.length, read: async (x, y) => { asked.push([x, y]); return packed.slice(x, y); } });
    if (!scan || scan === 'too_large') throw new Error('not opened');
    const second = await scan.slice(1);
    expect(second.ok && [...second.slice.pixels]).toEqual([...a]);
  });
});
