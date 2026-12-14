# scan-kit

A dental scan read and shown in the browser, as it was stored: DICOM slices, a scan's slices kept as one record that a viewer reads a slice at a time, and a viewer that moves through the slices and does nothing else.

It reads and draws; it fetches and opens nothing itself. Where the bytes come from (a record kept sealed on Spine, opened by [spine-client](https://github.com/OMN-Edge/spine-client); a file on the person's computer) and the words on the screen are the app's: it is given a function that reads a range of bytes.

It imports nothing but React, and names no app that uses it (`src/__tests__/scan.test.ts`, "the package").

## What is in it

| Part | What it does |
|---|---|
| `readSlice`, `greys`, `rangeOf` | One DICOM file read into a slice (uncompressed, explicit or implicit VR, little endian), or why not (`compressed`, `not_dicom`, `unsupported`); its grey levels as the file says to show them. |
| `packScan`, `scanIndex`, `unpackSeries`, `isSeries`, `SERIES_TYPE` | A scan's files kept as one record. Form 2 (`packScan`) puts the slices in the order they were taken, with an index of where each lies and the range of values for slices that save no display window, so one slice can be read alone; files that are not readable slices are kept after them, named. Form 1 (`packSeries`) is still read, whole. |
| `openScan`, `fromSlices`, `fromWhole` | A scan as the viewer reads it (`ScanSource`), from a size and a function that reads bytes `from` to `to`: the count, the range, and any one slice when asked, with the three on each side fetched ahead. Form 2 is read a slice at a time, whatever its size; form 1 whole, up to 1 GB. |
| `@omn-edge/scan-kit/react`: `ScanViewer` | The viewer: through the slices, each drawn with its saved window, each stored pixel as it is. A slider, two arrows and the arrow keys; nothing else. |

## What the viewer never does

No ruler, no brightness, contrast or window control, no filter, no other plane rebuilt from the slices, no 3D, no mark on an image. That is the whole of it on purpose: a viewer only for looking at what was stored is the narrowest there is, which keeps an app built on it from being a tool for diagnosis by what it does. An app that wants any of these is taking a regulatory decision, not adding a feature.

## What it opens, and when that is known

What a slice is decides it, from its own header: uncompressed pixels are drawn; a compressed slice (JPEG, JPEG-LS, JPEG 2000, RLE) is named as such and not drawn, since no decoder is here yet. `packScan` reads every file once when the scan is kept, so an app knows then how many it will not show (`index.others`) and can say so at that moment, not when someone opens it. Decoders would be added one transfer syntax at a time, decoding each slice as it is shown.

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
npm install https://github.com/OMN-Edge/scan-kit/releases/download/v0.2.0/omn-edge-scan-kit-0.2.0.tgz
```

## Checks

`./scripts/check.sh` (what CI runs): the type-check, the tests (vitest, on invented files made at run time, never a real scan), and the packed package, built from nothing, holding its code, types and stylesheet.

## Releasing

Raise `version` in `package.json` and add the version to `CHANGELOG.md`, merge to `main`, then tag that commit `v<version>` and push the tag. The release workflow (`.github/workflows/release.yml`) runs the checks, attaches the packed package to a GitHub release of the tag, and, when the repository's variable `NPM_PUBLISH` is `true`, publishes it to npm through npm's trusted publishing. A published version is never changed: a fix is the next version.

## Licence

MIT (`LICENSE`).
