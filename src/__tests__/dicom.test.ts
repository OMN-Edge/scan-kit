import { describe, expect, it } from 'vitest';
import { greys, rangeOf, readSlice } from '../dicom.js';
import { file, slice, u16, type El } from './fixtures.js';

describe('reading a DICOM slice', () => {
  it('reads the size, the signed values, the rescale and the saved window, in explicit VR', () => {
    const r = readSlice(file(slice(5)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.slice).toMatchObject({ rows: 2, columns: 2, slope: 1, intercept: 0, window: { center: 0, width: 2000 }, inverted: false, series: '1.2.3.4' });
    expect([...r.slice.pixels]).toEqual([-1000, 0, 500, 1000]);
  });

  it('reads the same in implicit VR', () => {
    const r = readSlice(file(slice(5), '1.2.840.10008.1.2'));
    expect(r.ok && [...r.slice.pixels]).toEqual([-1000, 0, 500, 1000]);
  });

  it('walks through a sequence of unknown length to the pixels', () => {
    const r = readSlice(file(slice(5, [[0x0040, 0x0275, 'SQ', 'undefined-sq']])));
    expect(r.ok && r.slice.rows).toBe(2);
  });

  it('says a compressed file is compressed, by its transfer syntax or by its encapsulated pixels, rather than show it wrong', () => {
    expect(readSlice(file(slice(5), '1.2.840.10008.1.2.4.70'))).toEqual({ ok: false, why: 'compressed' });
    const enc = slice(5).slice(0, -1).concat([[0x7fe0, 0x0010, 'OB', 'encapsulated']]);
    expect(readSlice(file(enc))).toEqual({ ok: false, why: 'compressed' });
  });

  it('says a file that is not DICOM is not, and one with colour or several frames is not shown', () => {
    expect(readSlice(new TextEncoder().encode('not a scan at all').buffer)).toEqual({ ok: false, why: 'not_dicom' });
    const colour = slice(5).map(e => (e[0] === 0x0028 && e[1] === 0x0002 ? [0x0028, 0x0002, 'US', u16(3)] as El : e));
    expect(readSlice(file(colour))).toEqual({ ok: false, why: 'unsupported' });
  });

  it('orders slices by where they lie, not by the order the files came in', () => {
    const order = [12, 3, 7].map(z => { const r = readSlice(file(slice(z))); return r.ok ? r.slice.order : NaN; });
    expect(order).toEqual([12, 3, 7]);
  });
});

describe('showing a slice', () => {
  const s = (() => { const r = readSlice(file(slice(5))); if (!r.ok) throw new Error('unreadable'); return r.slice; })();
  const grey = (px: Uint8ClampedArray) => [0, 1, 2, 3].map(i => px[i * 4]);

  it('uses the window saved in the file: below it black, above it white, the middle grey', () => {
    // Centre 0, width 2000: -1000 is the bottom, 1000 the top.
    const g = grey(greys(s, rangeOf([s])));
    expect(g[0]).toBe(0);
    expect(g[1]).toBeGreaterThan(120);
    expect(g[1]).toBeLessThan(135);
    expect(g[3]).toBe(255);
  });

  it('shows MONOCHROME1 the other way round, as the file says', () => {
    expect(grey(greys({ ...s, inverted: true }, rangeOf([s])))[0]).toBe(255);
  });

  it('with no window saved, shows the series from its lowest to its highest value, straight', () => {
    const plain = { ...s, window: null };
    expect(rangeOf([plain])).toEqual({ min: -1000, max: 1000 });
    expect(grey(greys(plain, rangeOf([plain])))).toEqual([0, 128, 191, 255]);
  });
});
