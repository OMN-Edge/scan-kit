/**
 * @omn-edge/scan-kit: a dental scan read and shown in the browser, as it was stored. No framework here; the viewer is `@omn-edge/scan-kit/react`.
 */
export { readSlice, openSlice, sliceHead, greys, rangeOf, type Slice, type ReadResult } from './dicom.js';
export { SYNTAX } from './decode.js';
export { SERIES_TYPE, isSeries, packSeries, unpackSeries, packScan, scanIndex, type ScanIndex } from './series.js';
export { openScan, fromSlices, fromWhole, AHEAD, WHOLE_BYTES, type ScanSource } from './scan.js';
