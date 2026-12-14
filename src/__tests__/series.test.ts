import { describe, expect, it } from 'vitest';
import { packSeries, unpackSeries } from '../series.js';

describe('a scan\'s slices kept as one record', () => {
  const file = (name: string, bytes: number[]) => new File([new Uint8Array(bytes)], name);

  it('gives back each file, named and whole, in order', async () => {
    const packed = new Uint8Array(await (await packSeries([file('IMG0001.dcm', [1, 2, 3]), file('IMG0002.dcm', []), file('felie-ș.dcm', [9])])).arrayBuffer());
    expect(unpackSeries(packed)?.map(f => [f.name, [...f.bytes]])).toEqual([['IMG0001.dcm', [1, 2, 3]], ['IMG0002.dcm', []], ['felie-ș.dcm', [9]]]);
  });

  it('refuses what is not one, or is cut short, or has more than its index says', async () => {
    const packed = new Uint8Array(await (await packSeries([file('a.dcm', [1, 2, 3])])).arrayBuffer());
    expect(unpackSeries(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
    expect(unpackSeries(packed.subarray(0, packed.length - 1))).toBeNull();
    expect(unpackSeries(new Uint8Array([...packed, 0]))).toBeNull();
  });
});
