/**
 * @omn-edge/scan-kit: a dental scan read and shown in the browser, as it was stored. No framework here; the viewer is `@omn-edge/scan-kit/react`.
 */
export { readSlice, greys, rangeOf, type Slice, type ReadResult } from './dicom.js';
export { SERIES_TYPE, isSeries, packSeries, unpackSeries, packScan, scanIndex, type ScanIndex } from './series.js';
export {
  CHUNK, START, MAX_BYTES, MAX_STUDY, bigKey, chunkRange, chunksOf, sealedSize, sealHead, sealChunk, openHead, openChunk, openFile, sealFile, sealedSource, studySource, contentHash,
  type Sodium, type Sps2Header, type SealedSource,
} from './sps2.js';
export { openChunked, ChunkError, KEEP_CHUNKS, READS_AT_ONCE, type Chunked, type ReadRange } from './chunked.js';
export { openScan, fromSlices, fromWhole, AHEAD, WHOLE_BYTES, type ScanSource } from './scan.js';
