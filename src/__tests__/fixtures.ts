/**
 * DICOM files made here, at run time, from nothing: tiny slices of invented values, never a real scan. `file` writes the 128-byte preamble, "DICM", the file meta group and the
 * dataset, in explicit or implicit VR, little endian.
 */
export type El = [group: number, element: number, vr: string, value: Uint8Array | 'undefined-sq' | 'encapsulated'];
export const ascii = (s: string) => { const b = new TextEncoder().encode(s.length % 2 ? `${s} ` : s); return b; };
export const u16 = (...v: number[]) => { const b = new Uint8Array(v.length * 2); const d = new DataView(b.buffer); v.forEach((x, i) => d.setUint16(i * 2, x, true)); return b; };
export const i16 = (...v: number[]) => { const b = new Uint8Array(v.length * 2); const d = new DataView(b.buffer); v.forEach((x, i) => d.setInt16(i * 2, x, true)); return b; };
const LONG = new Set(['OB', 'OW', 'SQ', 'UN', 'UT']);

export function file(dataset: El[], syntax = '1.2.840.10008.1.2.1'): ArrayBuffer {
  const parts: Uint8Array[] = [new Uint8Array(128), ascii('DICM')];
  const put = (els: El[], explicit: boolean) => {
    for (const [g, e, vr, value] of els) {
      const head = new DataView(new ArrayBuffer(12));
      head.setUint16(0, g, true); head.setUint16(2, e, true);
      const len = value === 'undefined-sq' || value === 'encapsulated' ? 0xffffffff : value.length;
      if (explicit) {
        head.setUint8(4, vr.charCodeAt(0)); head.setUint8(5, vr.charCodeAt(1));
        if (LONG.has(vr)) { head.setUint32(8, len, true); parts.push(new Uint8Array(head.buffer, 0, 12)); } else { head.setUint16(6, len, true); parts.push(new Uint8Array(head.buffer, 0, 8)); }
      } else { head.setUint32(4, len, true); parts.push(new Uint8Array(head.buffer, 0, 8)); }
      if (value === 'undefined-sq') {
        // One item of unknown length holding one short element, then the item's and the sequence's delimiters.
        const item = new DataView(new ArrayBuffer(8)); item.setUint16(0, 0xfffe, true); item.setUint16(2, 0xe000, true); item.setUint32(4, 0xffffffff, true); parts.push(new Uint8Array(item.buffer));
        put([[0x0008, 0x0100, 'SH', ascii('X1')]], explicit);
        for (const end of [0xe00d, 0xe0dd]) { const d = new DataView(new ArrayBuffer(8)); d.setUint16(0, 0xfffe, true); d.setUint16(2, end, true); parts.push(new Uint8Array(d.buffer)); }
      } else if (value === 'encapsulated') {
        const d = new DataView(new ArrayBuffer(8)); d.setUint16(0, 0xfffe, true); d.setUint16(2, 0xe000, true); parts.push(new Uint8Array(d.buffer));
      } else parts.push(value);
    }
  };
  put([[0x0002, 0x0010, 'UI', ascii(syntax)]], true);
  put(dataset, syntax !== '1.2.840.10008.1.2');
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

/** A 2 × 2 slice of signed values, with a rescale and a saved window, at height `z`. */
export const slice = (z: number, extra: El[] = [], values = [-1000, 0, 500, 1000]): El[] => [
  [0x0020, 0x000e, 'UI', ascii('1.2.3.4')], [0x0020, 0x0013, 'IS', ascii('7')],
  [0x0020, 0x0032, 'DS', ascii(`0\\0\\${z}`)], [0x0020, 0x0037, 'DS', ascii('1\\0\\0\\0\\1\\0')],
  [0x0028, 0x0002, 'US', u16(1)], [0x0028, 0x0004, 'CS', ascii('MONOCHROME2')], [0x0028, 0x0010, 'US', u16(2)], [0x0028, 0x0011, 'US', u16(2)],
  [0x0028, 0x0100, 'US', u16(16)], [0x0028, 0x0103, 'US', u16(1)],
  [0x0028, 0x1050, 'DS', ascii('0')], [0x0028, 0x1051, 'DS', ascii('2000')], [0x0028, 0x1052, 'DS', ascii('0')], [0x0028, 0x1053, 'DS', ascii('1')],
  ...extra,
  [0x7fe0, 0x0010, 'OW', i16(...values)],
];

