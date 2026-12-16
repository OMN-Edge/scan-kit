// The decoders' own packages ship no types for these entry points: what scan-kit uses of each.
type EmscriptenFactory = (o: object) => Promise<Record<string, new () => { getEncodedBuffer(n: number): Uint8Array; decode(): void; getDecodedBuffer(): Uint8Array; getFrameInfo(): { width: number; height: number; bitsPerSample: number; componentCount: number }; delete?(): void }>>;
declare module '@cornerstonejs/codec-openjpeg/decode' { const f: EmscriptenFactory; export default f; }
declare module '@cornerstonejs/codec-charls/decode' { const f: EmscriptenFactory; export default f; }
declare module '@cornerstonejs/codec-libjpeg-turbo-8bit/decode' { const f: EmscriptenFactory; export default f; }
declare module 'jpeg-lossless-decoder-js' {
  export class Decoder { frame?: { dimX: number; dimY: number; numComp: number }; decompress(buffer: ArrayBuffer, offset?: number, length?: number): ArrayBuffer; }
}
