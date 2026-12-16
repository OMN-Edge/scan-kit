# scan-kit

A dental scan read and shown in the browser, as it was stored: DICOM slices, a scan's slices kept as one record that a viewer reads a slice at a time, and a viewer that moves through the slices and does nothing else.

It reads and draws; it fetches and opens nothing itself. Where the bytes come from (a record kept sealed on Spine, opened by [spine-client](https://github.com/OMN-Edge/spine-client); a file on the person's computer) and the words on the screen are the app's: it is given a function that reads a range of bytes.

It imports nothing but React and four decoders, and names no app that uses it (`src/__tests__/scan.test.ts`, "the package"). The decoders are loaded with `import()` the first time a slice in their form is opened, never before: an app that shows only uncompressed scans loads none of them (see "What it opens").

## What is in it

| Part | What it does |
|---|---|
| `openSlice`, `readSlice`, `sliceHead`, `greys`, `rangeOf`, `SYNTAX` | One DICOM file opened into a slice, in any form listed under "What it opens" (`openSlice`, async), or read at once when it is uncompressed (`readSlice`, which says `compressed` of the others), or why not (`compressed`, `not_dicom`, `unsupported`); a slice says whether it was stored with loss (`lossy`). `sliceHead` reads where a slice lies and whether it saves a window, without decoding it. Its grey levels as the file says to show them. |
| `packScan`, `scanIndex`, `unpackSeries`, `isSeries`, `SERIES_TYPE` | A scan's files kept as one record. Form 2 (`packScan`) puts the slices in the order they were taken, with an index of where each lies and the range of values for slices that save no display window, so one slice can be read alone; files that are not slices it opens are kept after them, named. Form 1 (`packSeries`) is still read, whole. |
| `openScan`, `fromSlices`, `fromWhole` (async) | A scan as the viewer reads it (`ScanSource`), from a size and a function that reads bytes `from` to `to`: the count, the range, and any one slice when asked, with the three on each side fetched ahead. Form 2 is read a slice at a time, whatever its size; form 1 whole, up to 1 GB. |
| `@omn-edge/scan-kit/react`: `ScanViewer` | The viewer: through the slices, each drawn with its saved window, each stored pixel as it is. A slider, two arrows and the arrow keys; nothing else. |

## What the viewer never does

No ruler, no brightness, contrast or window control, no filter, no other plane rebuilt from the slices, no 3D, no mark on an image. That is the whole of it on purpose: a viewer only for looking at what was stored is the narrowest there is, which keeps an app built on it from being a tool for diagnosis by what it does. An app that wants any of these is taking a regulatory decision, not adding a feature.

## What it opens, and when that is known

What a slice is decides it, from its own header. One frame of grey values (one sample a pixel, 8 or 16 bits allocated), stored in one of these transfer syntaxes, is drawn; each compressed one is decoded to the values the file stores, and nothing else is done to them:

| Stored as | Transfer syntax | Decoded by | With loss | Added to an app's build, when first met | 512 × 512, 16-bit slice decoded in (Node 26, Apple M4 Max) |
|---|---|---|---|---|---|
| Uncompressed, explicit or implicit VR, little endian | `1.2.840.10008.1.2.1`, `1.2.840.10008.1.2` | (read as it is) | no | nothing | – |
| Deflated, explicit VR | `1.2.840.10008.1.2.1.99` | the browser's `DecompressionStream` | no | nothing | – |
| JPEG Lossless, Process 14 (first-order prediction, or any) | `1.2.840.10008.1.2.4.70`, `.57` | [jpeg-lossless-decoder-js](https://github.com/rii-mango/JPEGLosslessDecoderJS) 2.1.2, MIT | no | 14.8 kB (4.3 kB gzipped) | 6 ms |
| JPEG 2000 | `1.2.840.10008.1.2.4.90` (lossless), `.91` | OpenJPEG, by [@cornerstonejs/codec-openjpeg](https://github.com/cornerstonejs/codecs) 1.3.6, MIT | `.91` unless the file says none | 503 kB (135 kB gzipped) | 254 ms |
| JPEG-LS | `1.2.840.10008.1.2.4.80` (lossless), `.81` (near-lossless) | CharLS, by [@cornerstonejs/codec-charls](https://github.com/cornerstonejs/codecs) 1.2.7, MIT | `.81` unless the file says none | 304 kB (73 kB gzipped) | 16 ms |
| RLE Lossless | `1.2.840.10008.1.2.5` | written here | no | nothing | 1 ms |
| JPEG baseline, 8-bit | `1.2.840.10008.1.2.4.50` | libjpeg-turbo, by [@cornerstonejs/codec-libjpeg-turbo-8bit](https://github.com/cornerstonejs/codecs) 1.2.8, ISC | always | 588 kB (152 kB gzipped) | – |

A file in any other form (JPEG extended 12-bit, High-Throughput JPEG 2000, JPEG XL, big endian, several frames, colour) is named, `compressed` or `unsupported`, and not drawn, rather than shown wrong. A slice also says it was stored with loss when its file says so ((0028,2110) `01`), whatever its form now; an app can say so beside it.

The sizes are the chunks a Vite 7 build of an app emits for each decoder, measured on 16 December 2026; each is loaded only when a slice in its form is first opened, and kept for the page's life. The three WebAssembly decoders carry their code inline (their packages' `decode` builds), so they need no setting in the app's bundler and no file served beside it. Decoding JPEG 2000 is slow: a scan stored so is shown a quarter of a second a slice on a fast machine, and more on a phone.

`packScan` reads every file once when the scan is kept, so an app knows then how many it will not show (`index.others`) and can say so at that moment, not when someone opens it. A compressed slice is decoded then only when it saves no display window (its values are needed for the range); one that saves its own is placed from its header, and decoded first when it is shown.

## Using it

```ts
import { openScan } from '@omn-edge/scan-kit';
import { ScanViewer } from '@omn-edge/scan-kit/react';
import '@omn-edge/scan-kit/style.css'; // before the app's own styles

// A scan kept sealed on Spine, opened a chunk at a time with spine-client:
const record = await openLargeRecord(sodium, at, clinic, file, recordId, keyOf);
const scan = record && await openScan({ size: record.header.size, read: (a, b, wanted) => record.read(a, b, wanted) });
// Or a file on the person's computer:
const local = await openScan({ size: file.size, read: async (a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer()) });
<ScanViewer source={scan} words={{ slice: (n, of) => `Slice ${n} of ${of}`, previous: 'Previous slice', next: 'Next slice', slider: 'Slice', loading: 'Loading…', failed: 'This slice did not open.' }} />
```

`read(from, to, wanted)` gives bytes `from` to `to` (not included); `wanted()` says whether they are still wanted, so a reader can skip a read for a slice scrolled far past.

## Look

Every colour and size is a variable (`--sk-text`, `--sk-text-muted`, `--sk-image-bg`, `--sk-border`, `--sk-button-bg`, `--sk-button-hover`, `--sk-accent`, `--sk-alert`, `--sk-max-width`, `--sk-gap`, `--sk-font`). Set the ones you want on `:root` after `style.css`. Each part is one class: `sk-viewer`, `sk-frame`, `sk-canvas`, `sk-controls`, `sk-step`, `sk-slider`, `sk-count`, `sk-loading`, `sk-failed`.

## Installing it

Install it from a release (React 18 or later is a peer dependency, needed only for the viewer):

```bash
npm install https://github.com/OMN-Edge/scan-kit/releases/download/v0.3.0/omn-edge-scan-kit-0.3.0.tgz
```

## Checks

`./scripts/check.sh` (what CI runs): the type-check, the tests (vitest, on invented files made at run time, never a real scan: compressed ones by the codecs' own encoders, and by an RLE and a JPEG Lossless encoder in `src/__tests__/encoders.ts`), and the packed package, built from nothing, holding its code, types and stylesheet.

## Releasing

Raise `version` in `package.json` and add the version to `CHANGELOG.md`, merge to `main`, then tag that commit `v<version>` and push the tag. The release workflow (`.github/workflows/release.yml`) runs the checks, attaches the packed package to a GitHub release of the tag, and, when the repository's variable `NPM_PUBLISH` is `true`, publishes it to npm through npm's trusted publishing. A published version is never changed: a fix is the next version.

## Licence

MIT (`LICENSE`). The decoders it loads are under their own licences, listed in "What it opens": the three `@cornerstonejs` packages are MIT or ISC builds of OpenJPEG (BSD 2-clause), CharLS (BSD 3-clause) and libjpeg-turbo (IJG, BSD 3-clause and zlib), whose notices an app that ships them keeps.
