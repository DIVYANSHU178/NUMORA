declare module 'gifenc' {
  export type GifRgbColor = readonly [number, number, number];
  export type GifRgbaColor = readonly [number, number, number, number];
  export type GifPalette = ReadonlyArray<GifRgbColor | GifRgbaColor>;
  export type GifQuantizeFormat = 'rgb565' | 'rgb444' | 'rgba4444';

  export interface GifQuantizeOptions {
    readonly format?: GifQuantizeFormat | undefined;
    readonly oneBitAlpha?: boolean | number | undefined;
    readonly clearAlpha?: boolean | undefined;
    readonly clearAlphaThreshold?: number | undefined;
    readonly clearAlphaColor?: number | undefined;
  }

  export interface GifEncoderFrameOptions {
    readonly transparent?: boolean | undefined;
    readonly transparentIndex?: number | undefined;
    readonly delay?: number | undefined;
    readonly palette?: GifPalette | null | undefined;
    readonly repeat?: number | undefined;
    readonly colorDepth?: number | undefined;
    readonly dispose?: number | undefined;
    readonly first?: boolean | undefined;
  }

  export interface GifEncoderInstance {
    reset(): void;
    finish(): void;
    bytes(): Uint8Array;
    bytesView(): Uint8Array;
    writeHeader(): void;
    writeFrame(
      index: Uint8Array | Uint8ClampedArray,
      width: number,
      height: number,
      opts?: GifEncoderFrameOptions,
    ): void;
  }

  export function GIFEncoder(opt?: {
    readonly initialCapacity?: number | undefined;
    readonly auto?: boolean | undefined;
  }): GifEncoderInstance;

  export function quantize(
    rgba: Uint8Array | Uint8ClampedArray,
    maxColors: number,
    options?: GifQuantizeOptions,
  ): GifPalette;

  export function applyPalette(
    rgba: Uint8Array | Uint8ClampedArray,
    palette: GifPalette,
    format?: GifQuantizeFormat,
  ): Uint8Array;
}
