# Changelog

## 0.3.0 (not released)

Compressed slices are shown. `openSlice` (async) opens a slice stored uncompressed, deflated, or compressed as JPEG Lossless (Process 14), JPEG 2000, JPEG-LS, RLE Lossless or 8-bit JPEG baseline, each decoder loaded with `import()` the first time a slice in its form is met; a slice says whether it was stored with loss (`Slice.lossy`). `openScan` and `packScan` open compressed slices; `packScan` decodes one only when it saves no window, and `sliceHead` reads a slice's place without decoding it. `readSlice` still reads uncompressed files at once and says `compressed` of the others.

Breaking: `fromWhole` is async (it decodes), and `Slice` has `lossy`. An app that reads a computer's files with `readSlice` uses `openSlice` to show compressed ones. The package depends on @cornerstonejs/codec-openjpeg 1.3.6, @cornerstonejs/codec-charls 1.2.7, @cornerstonejs/codec-libjpeg-turbo-8bit 1.2.8 and jpeg-lossless-decoder-js 2.1.2.

## 0.2.0

Spine's chunked sealed format (SPS2), its chunk-at-a-time reader (`openChunked`) and the sealing for uploads moved to [spine-client](https://github.com/OMN-Edge/spine-client) 0.1.0, which holds everything an app does with Spine. scan-kit reads DICOM and draws it, from any function that reads a range of bytes; it no longer exports `CHUNK`, `START`, `MAX_BYTES`, `MAX_STUDY`, `bigKey`, `chunkRange`, `chunksOf`, `sealedSize`, `sealHead`, `sealChunk`, `openHead`, `openChunk`, `openFile`, `sealFile`, `sealedSource`, `studySource`, `contentHash`, `openChunked`, `ChunkError`, `KEEP_CHUNKS`, `READS_AT_ONCE` or their types. An app that used them imports them from spine-client, under the same names.

## 0.1.0

The first published version: DICOM slices read as stored; a scan's slices kept as one record (form 2: an index of where each slice lies, in the order taken, with the range for slices that save no window), so a viewer reads one slice alone; Spine's chunked sealed format (SPS2) sealed a piece at a time and opened a chunk at a time, three reads at once at most; and a viewer that moves through the slices and does nothing else, worded by the app and themed by CSS variables.
