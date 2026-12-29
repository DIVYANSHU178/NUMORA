import type {
  GifPalette,
  GifQuantizeFormat,
  GifQuantizeOptions,
  GifRgbColor,
  GifRgbaColor,
} from 'gifenc';

/**
 * Maximum histogram bin count across all supported `gifenc@1.0.3` quantization formats:
 * - `rgb565` (with exact `0x03e0` mask) / `rgba4444`: 65,536 bins
 * - `rgb444`: 4,096 bins
 */
export const SOA_PNN_MAX_BINS = 65_536;
export const SOA_PNN_RGB444_BINS = 4_096;
export const SOA_PNN_USE_SQRT_RATIO_THRESHOLD = 0.022;

/**
 * Extended options accepted by `SoaPnnQuantizer.quantize()`, preserving every option from
 * `gifenc@1.0.3`'s `pnnquant2.js` (including `useSqrt`, which `gifenc`'s `.d.ts` omits).
 */
export interface SoaPnnQuantizeOptions extends GifQuantizeOptions {
  readonly useSqrt?: boolean | undefined;
}

/**
 * Reusable, zero-dependency Structure-of-Arrays (SoA) TypedArray PNN color quantizer.
 *
 * Pre-allocates ~4.50 MiB of contiguous TypedArrays per instance:
 * - 6 × `Float64Array(65536)` = 3,145,728 bytes (`rc`, `gc`, `bc`, `ac`, `cnt`, `err`)
 * - 5 × `Int32Array(65536)`   = 1,310,720 bytes (`nn`, `fw`, `bk`, `tm`, `mtm`)
 * - 1 × `Int32Array(65537)`   =   262,148 bytes (`heap`)
 * Total: 4,718,596 bytes (~4.50 MiB).
 *
 * Field mapping from `gifenc@1.0.3` `pnnquant2.js` bin object `{ ac, rc, gc, bc, cnt, nn, fw, bk, tm, mtm, err }`:
 * - `bin.rc`  -> `rc[idx]`  (`Float64Array`): accumulated/mean red channel
 * - `bin.gc`  -> `gc[idx]`  (`Float64Array`): accumulated/mean green channel
 * - `bin.bc`  -> `bc[idx]`  (`Float64Array`): accumulated/mean blue channel
 * - `bin.ac`  -> `ac[idx]`  (`Float64Array`): accumulated/mean alpha channel (used for `rgba4444`)
 * - `bin.cnt` -> `cnt[idx]` (`Float64Array`): pixel count (doubles as histogram accumulator; `sqrt(cnt)` when `useSqrt` is active)
 * - `bin.err` -> `err[idx]` (`Float64Array`): nearest-neighbor merge error metric
 * - `bin.nn`  -> `nn[idx]`  (`Int32Array`): index of current nearest-neighbor bin
 * - `bin.fw`  -> `fw[idx]`  (`Int32Array`): forward pointer in active doubly-linked bin list
 * - `bin.bk`  -> `bk[idx]`  (`Int32Array`): backward pointer in active doubly-linked bin list
 * - `bin.tm`  -> `tm[idx]`  (`Int32Array`): iteration index when `nn[idx]`/`err[idx]` was computed
 * - `bin.mtm` -> `mtm[idx]` (`Int32Array`): last merge iteration index (`bincount - 1` marks deleted bin)
 * - `heap`    -> `heap`     (`Int32Array(65537)`): 1-indexed binary min-heap (`heap[0]` = current size)
 */
export interface SoaPnnQuantizer {
  quantize(
    rgba: Uint8Array | Uint8ClampedArray,
    maxColors: number,
    options?: SoaPnnQuantizeOptions,
  ): GifPalette;
  dispose(): void;
  isDisposed(): boolean;
}

function clampByte(value: number): number {
  return value < 0 ? 0 : value > 0xff ? 0xff : value;
}

function isArrayBufferDetached(buffer: ArrayBufferLike): boolean {
  return 'detached' in buffer && (buffer as { readonly detached?: unknown }).detached === true;
}

function existsInPalette(
  palette: ReadonlyArray<GifRgbColor | GifRgbaColor>,
  r: number,
  g: number,
  b: number,
  a: number,
  hasAlpha: boolean,
): boolean {
  for (let i = 0; i < palette.length; i += 1) {
    const p = palette[i]!;
    if (p[0] === r && p[1] === g && p[2] === b && (!hasAlpha || p[3] === a)) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the nearest forward neighbor for bin `idx` using the exact error metric and
 * strict `>= err` early-outs of `gifenc@1.0.3`'s `find_nn(bins, idx, false)`.
 *
 * NOTE: `gifenc@1.0.3` ALWAYS invokes `find_nn` with `hasAlpha = false`, even for `rgba4444`.
 * That behavior is preserved intentionally for exact bit-for-bit palette equivalence.
 */
function findNearestNeighborRgb(
  idx: number,
  rc: Float64Array,
  gc: Float64Array,
  bc: Float64Array,
  cnt: Float64Array,
  fw: Int32Array,
  nn: Int32Array,
  err: Float64Array,
): void {
  let bestNn = 0;
  let bestErr = 1e100;

  const n1 = cnt[idx]!;
  const wr = rc[idx]!;
  const wg = gc[idx]!;
  const wb = bc[idx]!;

  for (let i = fw[idx]!; i !== 0; i = fw[i]!) {
    const n2 = cnt[i]!;
    const nerr2 = (n1 * n2) / (n1 + n2);
    if (nerr2 >= bestErr) continue;

    let nerr = 0;
    const dr = rc[i]! - wr;
    nerr += nerr2 * (dr * dr);
    if (nerr >= bestErr) continue;

    const dg = gc[i]! - wg;
    nerr += nerr2 * (dg * dg);
    if (nerr >= bestErr) continue;

    const db = bc[i]! - wb;
    nerr += nerr2 * (db * db);
    if (nerr >= bestErr) continue;

    bestErr = nerr;
    bestNn = i;
  }

  err[idx] = bestErr;
  nn[idx] = bestNn;
}

/**
 * Creates a reusable, exact Structure-of-Arrays TypedArray replacement for `gifenc@1.0.3`'s
 * `quantize()` (`pnnquant2.js`).
 *
 * Preserves verbatim:
 * - `rgb565` packing mask `0x03e0` (`((r << 8) & 0xf800) | ((g << 2) & 0x03e0) | (b >> 3)`)
 * - `rgb444` packing (`((r >> 4) << 8) | (g & 0xf0) | (b >> 4)`)
 * - `rgba4444` packing (`(r >> 4) | (g & 0xf0) | ((b & 0xf0) << 4) | ((a & 0xf0) << 8)`)
 * - Ascending key clustering order (`0 .. bincount - 1`)
 * - `useSqrt` threshold (`(maxColors * maxColors) / maxbins < 0.022`)
 * - `find_nn(bins, i, false)` RGB-only distance (even for `rgba4444`)
 * - Min-heap construction, lazy deletion (`mtm === bincount - 1`), and tie-breaking
 * - Pairwise merge averaging (`d = 1.0 / (n1 + n2)`)
 * - `Math.round` + `[0, 255]` clamping, `oneBitAlpha` truthiness, `clearAlpha`, and deduplication
 */
export function createSoaPnnQuantizer(): SoaPnnQuantizer {
  let rc: Float64Array | null = new Float64Array(SOA_PNN_MAX_BINS);
  let gc: Float64Array | null = new Float64Array(SOA_PNN_MAX_BINS);
  let bc: Float64Array | null = new Float64Array(SOA_PNN_MAX_BINS);
  let ac: Float64Array | null = new Float64Array(SOA_PNN_MAX_BINS);
  let cnt: Float64Array | null = new Float64Array(SOA_PNN_MAX_BINS);
  let err: Float64Array | null = new Float64Array(SOA_PNN_MAX_BINS);
  let nn: Int32Array | null = new Int32Array(SOA_PNN_MAX_BINS);
  let fw: Int32Array | null = new Int32Array(SOA_PNN_MAX_BINS);
  let bk: Int32Array | null = new Int32Array(SOA_PNN_MAX_BINS);
  let tm: Int32Array | null = new Int32Array(SOA_PNN_MAX_BINS);
  let mtm: Int32Array | null = new Int32Array(SOA_PNN_MAX_BINS);
  let heap: Int32Array | null = new Int32Array(SOA_PNN_MAX_BINS + 1);
  let disposed = false;

  return {
    isDisposed() {
      return disposed;
    },

    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      rc = null;
      gc = null;
      bc = null;
      ac = null;
      cnt = null;
      err = null;
      nn = null;
      fw = null;
      bk = null;
      tm = null;
      mtm = null;
      heap = null;
    },

    quantize(
      rgba: Uint8Array | Uint8ClampedArray,
      maxColors: number,
      options?: SoaPnnQuantizeOptions,
    ): GifPalette {
      if (
        disposed ||
        !rc ||
        !gc ||
        !bc ||
        !ac ||
        !cnt ||
        !err ||
        !nn ||
        !fw ||
        !bk ||
        !tm ||
        !mtm ||
        !heap
      ) {
        throw new Error('SoaPnnQuantizer has been disposed and cannot be reused.');
      }

      if (!rgba || !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray)) {
        throw new Error('quantize() expected RGBA Uint8Array data');
      }
      if (!(rgba.buffer instanceof ArrayBuffer) || isArrayBufferDetached(rgba.buffer)) {
        throw new Error('quantize() received a detached or invalid RGBA ArrayBuffer');
      }
      if (rgba.byteLength % 4 !== 0) {
        throw new Error('quantize() expected RGBA byteLength to be a multiple of 4');
      }
      if (!Number.isInteger(maxColors) || maxColors <= 0) {
        throw new RangeError('quantize() expected maxColors to be a positive integer');
      }

      const format: GifQuantizeFormat = options?.format ?? 'rgb565';
      if (format !== 'rgb565' && format !== 'rgb444' && format !== 'rgba4444') {
        throw new Error(`quantize() received unsupported format "${String(format)}"`);
      }

      const clearAlpha = options?.clearAlpha ?? true;
      const clearAlphaColor = options?.clearAlphaColor ?? 0x00;
      const clearAlphaThreshold = options?.clearAlphaThreshold ?? 0;
      const oneBitAlpha = options?.oneBitAlpha ?? false;
      let useSqrt = options?.useSqrt !== false;

      const pixelCount = rgba.byteLength >>> 2;
      if (pixelCount === 0) {
        return [];
      }

      // Safely handle rare unaligned subarrays without mutating caller memory
      const data =
        rgba.byteOffset % 4 === 0
          ? new Uint32Array(rgba.buffer, rgba.byteOffset, pixelCount)
          : new Uint32Array(rgba.slice().buffer);

      const hasAlpha = format === 'rgba4444';
      const bincount = format === 'rgb444' ? SOA_PNN_RGB444_BINS : SOA_PNN_MAX_BINS;
      const bincountMinusOne = bincount - 1;

      const rcArr = rc;
      const gcArr = gc;
      const bcArr = bc;
      const acArr = ac;
      const cntArr = cnt;
      const errArr = err;
      const nnArr = nn;
      const fwArr = fw;
      const bkArr = bk;
      const tmArr = tm;
      const mtmArr = mtm;
      const heapArr = heap;

      // Only `cnt` needs clearing to distinguish empty vs occupied histogram bins.
      // Channel accumulators are overwritten on first hit (`cntArr[key] === 0`).
      cntArr.fill(0, 0, bincount);

      if (hasAlpha) {
        for (let i = 0; i < pixelCount; i += 1) {
          const color = data[i]!;
          const a = (color >>> 24) & 0xff;
          const b = (color >>> 16) & 0xff;
          const g = (color >>> 8) & 0xff;
          const r = color & 0xff;
          const key = (r >> 4) | (g & 0xf0) | ((b & 0xf0) << 4) | ((a & 0xf0) << 8);
          const prevCount = cntArr[key]!;
          if (prevCount === 0) {
            rcArr[key] = r;
            gcArr[key] = g;
            bcArr[key] = b;
            acArr[key] = a;
            cntArr[key] = 1;
          } else {
            rcArr[key] = rcArr[key]! + r;
            gcArr[key] = gcArr[key]! + g;
            bcArr[key] = bcArr[key]! + b;
            acArr[key] = acArr[key]! + a;
            cntArr[key] = prevCount + 1;
          }
        }
      } else if (format === 'rgb444') {
        for (let i = 0; i < pixelCount; i += 1) {
          const color = data[i]!;
          const b = (color >>> 16) & 0xff;
          const g = (color >>> 8) & 0xff;
          const r = color & 0xff;
          const key = ((r >> 4) << 8) | (g & 0xf0) | (b >> 4);
          const prevCount = cntArr[key]!;
          if (prevCount === 0) {
            rcArr[key] = r;
            gcArr[key] = g;
            bcArr[key] = b;
            cntArr[key] = 1;
          } else {
            rcArr[key] = rcArr[key]! + r;
            gcArr[key] = gcArr[key]! + g;
            bcArr[key] = bcArr[key]! + b;
            cntArr[key] = prevCount + 1;
          }
        }
      } else {
        // format === 'rgb565' (exact gifenc@1.0.3 mask 0x03e0 preserved intentionally)
        for (let i = 0; i < pixelCount; i += 1) {
          const color = data[i]!;
          const b = (color >>> 16) & 0xff;
          const g = (color >>> 8) & 0xff;
          const r = color & 0xff;
          const key = ((r << 8) & 0xf800) | ((g << 2) & 0x03e0) | (b >> 3);
          const prevCount = cntArr[key]!;
          if (prevCount === 0) {
            rcArr[key] = r;
            gcArr[key] = g;
            bcArr[key] = b;
            cntArr[key] = 1;
          } else {
            rcArr[key] = rcArr[key]! + r;
            gcArr[key] = gcArr[key]! + g;
            bcArr[key] = bcArr[key]! + b;
            cntArr[key] = prevCount + 1;
          }
        }
      }

      // Cluster nonempty bins in exact ascending key order (invariant: maxbins <= i)
      let maxbins = 0;
      for (let i = 0; i < bincount; i += 1) {
        const count = cntArr[i]!;
        if (count > 0) {
          const d = 1.0 / count;
          if (hasAlpha) {
            acArr[maxbins] = acArr[i]! * d;
          }
          rcArr[maxbins] = rcArr[i]! * d;
          gcArr[maxbins] = gcArr[i]! * d;
          bcArr[maxbins] = bcArr[i]! * d;
          cntArr[maxbins] = count;
          nnArr[maxbins] = 0;
          fwArr[maxbins] = 0;
          bkArr[maxbins] = 0;
          tmArr[maxbins] = 0;
          mtmArr[maxbins] = 0;
          errArr[maxbins] = 0;
          maxbins += 1;
        }
      }

      if (maxbins === 0) {
        return [];
      }

      if ((maxColors * maxColors) / maxbins < SOA_PNN_USE_SQRT_RATIO_THRESHOLD) {
        useSqrt = false;
      }

      let i = 0;
      for (; i < maxbins - 1; i += 1) {
        fwArr[i] = i + 1;
        bkArr[i + 1] = i;
        if (useSqrt) {
          cntArr[i] = Math.sqrt(cntArr[i]!);
        }
      }
      if (useSqrt) {
        cntArr[i] = Math.sqrt(cntArr[i]!);
      }

      // Initialize nearest neighbors and build 1-indexed binary min-heap
      heapArr[0] = 0;
      let h: number;
      let l: number;
      let l2: number;
      for (i = 0; i < maxbins; i += 1) {
        findNearestNeighborRgb(i, rcArr, gcArr, bcArr, cntArr, fwArr, nnArr, errArr);
        const e = errArr[i]!;
        const nextHeapSize: number = heapArr[0]! + 1;
        heapArr[0] = nextHeapSize;
        for (l = nextHeapSize; l > 1; l = l2) {
          l2 = l >> 1;
          h = heapArr[l2]!;
          if (errArr[h]! <= e) break;
          heapArr[l] = h;
        }
        heapArr[l] = i;
      }

      // Merge bins which increase error the least
      const extbins = maxbins - maxColors;
      for (i = 0; i < extbins;) {
        let b1: number;
        for (;;) {
          b1 = heapArr[1]!;
          const b1Tm = tmArr[b1]!;
          const b1Mtm = mtmArr[b1]!;
          if (b1Tm >= b1Mtm && mtmArr[nnArr[b1]!]! <= b1Tm) break;
          if (b1Mtm === bincountMinusOne) {
            const heapSize: number = heapArr[0]!;
            b1 = heapArr[heapSize]!;
            heapArr[1] = b1;
            heapArr[0] = heapSize - 1;
          } else {
            findNearestNeighborRgb(b1, rcArr, gcArr, bcArr, cntArr, fwArr, nnArr, errArr);
            tmArr[b1] = i;
          }
          const e = errArr[b1]!;
          const heapSize: number = heapArr[0]!;
          for (l = 1; (l2 = l + l) <= heapSize; l = l2) {
            if (l2 < heapSize && errArr[heapArr[l2]!]! > errArr[heapArr[l2 + 1]!]!) {
              l2 += 1;
            }
            h = heapArr[l2]!;
            if (e <= errArr[h]!) break;
            heapArr[l] = h;
          }
          heapArr[l] = b1;
        }

        const nb = nnArr[b1]!;
        const n1 = cntArr[b1]!;
        const n2 = cntArr[nb]!;
        const d = 1.0 / (n1 + n2);
        if (hasAlpha) {
          acArr[b1] = d * (n1 * acArr[b1]! + n2 * acArr[nb]!);
        }
        rcArr[b1] = d * (n1 * rcArr[b1]! + n2 * rcArr[nb]!);
        gcArr[b1] = d * (n1 * gcArr[b1]! + n2 * gcArr[nb]!);
        bcArr[b1] = d * (n1 * bcArr[b1]! + n2 * bcArr[nb]!);
        cntArr[b1] = n1 + n2;
        i += 1;
        mtmArr[b1] = i;

        // Unchain deleted bin
        fwArr[bkArr[nb]!] = fwArr[nb]!;
        bkArr[fwArr[nb]!] = bkArr[nb]!;
        mtmArr[nb] = bincountMinusOne;
      }

      // Fill output palette in linked-list order with exact rounding/alpha/dedupe semantics
      const palette: Array<GifRgbColor | GifRgbaColor> = [];
      for (i = 0; ;) {
        let r = clampByte(Math.round(rcArr[i]!));
        let g = clampByte(Math.round(gcArr[i]!));
        let b = clampByte(Math.round(bcArr[i]!));
        let a = 0xff;

        if (hasAlpha) {
          a = clampByte(Math.round(acArr[i]!));
          // Preserve gifenc@1.0.3 truthiness semantics (0 is treated as falsy)
          if (oneBitAlpha) {
            const threshold = typeof oneBitAlpha === 'number' ? oneBitAlpha : 127;
            a = a <= threshold ? 0x00 : 0xff;
          }
          if (clearAlpha && a <= clearAlphaThreshold) {
            r = clearAlphaColor;
            g = clearAlphaColor;
            b = clearAlphaColor;
            a = 0x00;
          }
        }

        if (!existsInPalette(palette, r, g, b, a, hasAlpha)) {
          palette.push(hasAlpha ? [r, g, b, a] : [r, g, b]);
        }

        i = fwArr[i]!;
        if (i === 0) break;
      }

      return palette;
    },
  };
}
