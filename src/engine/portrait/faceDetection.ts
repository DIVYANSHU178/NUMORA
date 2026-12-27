/**
 * Phase 12B-8: Local-first face detection engine.
 *
 * Strictly local face localization (NOT facial recognition, NOT landmark detection,
 * NOT identity matching, NOT segmentation). No external network requests, no cloud APIs.
 *
 * Primary backend (`local-pico`):
 * - Pure TypeScript runner for the MIT-licensed Pico binary decision-tree cascade
 *   (`public/models/facefinder`, 239,632 bytes, SHA-256
 *   d8014993e7298c7b1865d1f8b855d6dbf4ec5c808bf879e2091ab6837abf90cd,
 *   from nenadmarkus/pico commit 6ed0feb156a66965b0383fa0e1f5cf2573239567,
 *   license at `public/models/LICENSE-PICO-MIT.txt`).
 * - Deterministic, zero-dependency, runs identically in Web Workers, Node.js, and all
 *   browsers without WASM or WebGL.
 * - Loaded lazily only when face detection is explicitly requested.
 *
 * Optional secondary backend (`native-shape-detection`):
 * - Wraps browser-native `window.FaceDetector` (Shape Detection API) when explicitly
 *   selected and supported by the host browser.
 */

import {
  FOCUS_REGION_MAX_RADIUS,
  FOCUS_REGION_MIN_RADIUS,
  type FocusRegion,
  type FocusRegionPriority,
} from './focusRegions';

export type FaceDetectorBackend = 'local-pico' | 'native-shape-detection' | 'custom';

export type FaceDetectionStatus =
  'idle' | 'running' | 'detected' | 'no-faces' | 'unavailable' | 'failed' | 'cancelled';

export type FaceDetectionTerminalStatus = Exclude<FaceDetectionStatus, 'idle' | 'running'>;

/**
 * Normalized face bounding box in active-crop `[0, 1] x [0, 1]` coordinates.
 * Origin is top-left of the active cropped upright image (EXIF orientation applied).
 */
export interface DetectedFace {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
  /** Normalized confidence score in `[0, 1]`. */
  readonly confidence: number;
  /** Raw backend score (for `local-pico`, positive cascade margin above threshold). */
  readonly rawScore: number;
  readonly source: FaceDetectorBackend;
}

export interface FaceDetectionInputImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray | Uint8Array;
}

export interface FaceDetectionOptions {
  /** Maximum processing edge in pixels (downsamples larger images). Default: `480`. */
  readonly maxEdgePx?: number | undefined;
  /** Cascade score threshold for `local-pico`. Default: `5.0`. */
  readonly scoreThreshold?: number | undefined;
  /** Minimum face size as fraction of shorter image edge. Default: `0.05`. */
  readonly minFaceFraction?: number | undefined;
  /** Minimum normalized face box side to accept after clamping. Default: `0.02`. */
  readonly minNormalizedBoxSize?: number | undefined;
  /** IoU clustering threshold for non-maximum suppression. Default: `0.2`. */
  readonly iouThreshold?: number | undefined;
  /** Maximum detections returned after sorting. Default: `12`. */
  readonly maxFaces?: number | undefined;
  /** Optional raw Pico cascade bytes (for Node/worker injection without fetching). */
  readonly cascadeBytes?: Uint8Array | undefined;
  /** Optional relative local model path. External URLs are strictly rejected. */
  readonly modelUrl?: string | undefined;
  /** Optional AbortSignal for cooperative cancellation. */
  readonly signal?: AbortSignal | undefined;
  /** Optional injected detector provider (e.g. native Shape Detection or test stub). */
  readonly provider?: FaceDetectorProvider | undefined;
}

export interface FaceDetectionRawBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Optional raw score; defaults to `null` if backend provides no score. */
  readonly rawScore?: number | null | undefined;
  /** Optional pre-normalized confidence in `[0, 1]`. */
  readonly confidence?: number | null | undefined;
}

export interface FaceDetectorProvider {
  readonly backend: FaceDetectorBackend;
  isAvailable(): boolean;
  detect(
    image: FaceDetectionInputImage,
    options: { readonly signal?: AbortSignal | undefined },
  ): Promise<readonly FaceDetectionRawBox[]>;
}

export interface FaceDetectionResult {
  readonly status: FaceDetectionTerminalStatus;
  readonly faces: readonly DetectedFace[];
  readonly backend: FaceDetectorBackend | 'none';
  readonly initTimeMs: number;
  readonly inferenceTimeMs: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly error?: string | undefined;
}

export const LOCAL_PICO_MODEL_URL = '/models/facefinder' as const;
export const DEFAULT_FACE_DETECT_MAX_EDGE_PX = 480 as const;
export const DEFAULT_PICO_SCORE_THRESHOLD = 5.0 as const;
export const DEFAULT_PICO_MIN_FACE_FRACTION = 0.05 as const;
export const DEFAULT_PICO_IOU_THRESHOLD = 0.2 as const;
export const DEFAULT_MIN_NORMALIZED_BOX_SIZE = 0.02 as const;
export const DEFAULT_MAX_DETECTED_FACES = 12 as const;
export const MAX_FACE_INPUT_DIMENSION_PX = 16384 as const;
export const MAX_FACE_PIXEL_COUNT = 64_000_000 as const;

const PICO_SCORE_SCALE = 35;

/**
 * Unpacked immutable representation of a Pico binary decision-tree cascade.
 */
export interface PicoCascadeClassifier {
  readonly treeDepth: number;
  readonly treeCount: number;
  readonly tcodes: Int8Array;
  readonly tpreds: Float32Array;
  readonly thresh: Float32Array;
}

interface RawPicoDetection {
  readonly r: number;
  readonly c: number;
  readonly s: number;
  readonly q: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v <= lo ? lo : v >= hi ? hi : v;
}

function round4(v: number): number {
  return Number(v.toFixed(4));
}

function isStrictlyLocalUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith('//')) {
    return false;
  }
  return trimmed.startsWith('/');
}

function normalizePicoScore(rawScore: number): number {
  if (!Number.isFinite(rawScore) || rawScore <= 0) {
    return 0;
  }
  return clamp(1 - Math.exp(-rawScore / PICO_SCORE_SCALE), 0, 1);
}

/**
 * Unpacks a Pico binary cascade file with strict bounds and finiteness validation.
 * Throws `RangeError` on truncated or malformed cascade bytes.
 */
export function unpackPicoCascade(bytes: Uint8Array): PicoCascadeClassifier {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16) {
    throw new RangeError('Invalid Pico cascade: buffer too short.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const treeDepth = view.getInt32(8, true);
  const treeCount = view.getInt32(12, true);

  if (!Number.isInteger(treeDepth) || treeDepth < 1 || treeDepth > 16) {
    throw new RangeError(`Invalid Pico cascade tree depth: ${String(treeDepth)}.`);
  }
  if (!Number.isInteger(treeCount) || treeCount < 1 || treeCount > 8192) {
    throw new RangeError(`Invalid Pico cascade tree count: ${String(treeCount)}.`);
  }

  const pow2Depth = 1 << treeDepth;
  const internalBytes = 4 * (pow2Depth - 1);
  const predBytes = 4 * pow2Depth;
  const treeStride = internalBytes + predBytes + 4;
  const expectedLength = 16 + treeCount * treeStride;

  if (bytes.byteLength < expectedLength) {
    throw new RangeError(
      `Truncated Pico cascade: expected at least ${expectedLength} bytes, got ${bytes.byteLength}.`,
    );
  }

  const tcodes = new Int8Array(treeCount * 4 * pow2Depth);
  const tpreds = new Float32Array(treeCount * pow2Depth);
  const thresh = new Float32Array(treeCount);

  let p = 16;
  for (let t = 0; t < treeCount; t += 1) {
    const codeBase = t * 4 * pow2Depth;
    // Root sentinel slot [0, 0, 0, 0] matches Pico 1-indexed binary-tree traversal.
    for (let i = 0; i < internalBytes; i += 1) {
      tcodes[codeBase + 4 + i] = view.getInt8(p + i);
    }
    p += internalBytes;

    const predBase = t * pow2Depth;
    for (let i = 0; i < pow2Depth; i += 1) {
      const pred = view.getFloat32(p, true);
      if (!Number.isFinite(pred)) {
        throw new RangeError(`Invalid non-finite Pico leaf prediction at tree ${t}.`);
      }
      tpreds[predBase + i] = pred;
      p += 4;
    }

    const th = view.getFloat32(p, true);
    if (!Number.isFinite(th)) {
      throw new RangeError(`Invalid non-finite Pico threshold at tree ${t}.`);
    }
    thresh[t] = th;
    p += 4;
  }

  return { treeDepth, treeCount, tcodes, tpreds, thresh };
}

function classifyPicoRegion(
  classifier: PicoCascadeClassifier,
  r: number,
  c: number,
  s: number,
  pixels: Uint8Array,
  ncols: number,
  nrows: number,
): number {
  const { treeDepth, treeCount, tcodes, tpreds, thresh } = classifier;
  const pow2Depth = 1 << treeDepth;
  const rf = 256 * r;
  const cf = 256 * c;
  let root = 0;
  let output = 0;

  for (let i = 0; i < treeCount; i += 1) {
    let idx = 1;
    for (let j = 0; j < treeDepth; j += 1) {
      const off = root + 4 * idx;
      const r1 = (rf + (tcodes[off] ?? 0) * s) >> 8;
      const c1 = (cf + (tcodes[off + 1] ?? 0) * s) >> 8;
      const r2 = (rf + (tcodes[off + 2] ?? 0) * s) >> 8;
      const c2 = (cf + (tcodes[off + 3] ?? 0) * s) >> 8;
      if (
        r1 < 0 ||
        r1 >= nrows ||
        c1 < 0 ||
        c1 >= ncols ||
        r2 < 0 ||
        r2 >= nrows ||
        c2 < 0 ||
        c2 >= ncols
      ) {
        return -1;
      }
      const p1 = pixels[r1 * ncols + c1] ?? 0;
      const p2 = pixels[r2 * ncols + c2] ?? 0;
      idx = 2 * idx + (p1 <= p2 ? 1 : 0);
    }

    output += tpreds[pow2Depth * i + idx - pow2Depth] ?? 0;
    if (output <= (thresh[i] ?? 0)) {
      return -1;
    }
    root += 4 * pow2Depth;
  }

  return output - (thresh[treeCount - 1] ?? 0);
}

function clusterPicoDetections(
  detections: RawPicoDetection[],
  iouThreshold: number,
): RawPicoDetection[] {
  const sorted = detections.slice().sort((a, b) => {
    if (b.q !== a.q) return b.q - a.q;
    if (a.r !== b.r) return a.r - b.r;
    if (a.c !== b.c) return a.c - b.c;
    return a.s - b.s;
  });

  const assigned = new Uint8Array(sorted.length);
  const clusters: RawPicoDetection[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    if (assigned[i] === 1) continue;
    const seed = sorted[i]!;
    let sumR = 0;
    let sumC = 0;
    let sumS = 0;
    let sumQ = 0;
    let count = 0;

    for (let j = i; j < sorted.length; j += 1) {
      if (assigned[j] === 1) continue;
      const other = sorted[j]!;
      const overR = Math.max(
        0,
        Math.min(seed.r + seed.s * 0.5, other.r + other.s * 0.5) -
          Math.max(seed.r - seed.s * 0.5, other.r - other.s * 0.5),
      );
      const overC = Math.max(
        0,
        Math.min(seed.c + seed.s * 0.5, other.c + other.s * 0.5) -
          Math.max(seed.c - seed.s * 0.5, other.c - other.s * 0.5),
      );
      const inter = overR * overC;
      const union = seed.s * seed.s + other.s * other.s - inter;
      const iou = union > 0 ? inter / union : 0;
      if (iou > iouThreshold) {
        assigned[j] = 1;
        sumR += other.r;
        sumC += other.c;
        sumS += other.s;
        sumQ += other.q;
        count += 1;
      }
    }

    if (count > 0) {
      clusters.push({
        r: sumR / count,
        c: sumC / count,
        s: sumS / count,
        q: sumQ,
      });
    }
  }

  return clusters;
}

function rgbaToGrayscaleDownsampled(
  image: FaceDetectionInputImage,
  maxEdgePx: number,
): { readonly pixels: Uint8Array; readonly width: number; readonly height: number } {
  const srcW = image.width;
  const srcH = image.height;
  const src = image.data;
  const maxDim = Math.max(srcW, srcH);

  let dstW = srcW;
  let dstH = srcH;
  if (maxDim > maxEdgePx) {
    const scale = maxEdgePx / maxDim;
    dstW = Math.max(16, Math.round(srcW * scale));
    dstH = Math.max(16, Math.round(srcH * scale));
  }

  const out = new Uint8Array(dstW * dstH);
  if (dstW === srcW && dstH === srcH) {
    for (let i = 0; i < srcW * srcH; i += 1) {
      const o = i * 4;
      out[i] = Math.round(
        0.299 * (src[o] ?? 0) + 0.587 * (src[o + 1] ?? 0) + 0.114 * (src[o + 2] ?? 0),
      );
    }
    return { pixels: out, width: dstW, height: dstH };
  }

  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) / dstH) * srcH));
    const rowOff = sy * srcW;
    const dstOff = y * dstW;
    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) / dstW) * srcW));
      const o = (rowOff + sx) * 4;
      out[dstOff + x] = Math.round(
        0.299 * (src[o] ?? 0) + 0.587 * (src[o + 1] ?? 0) + 0.114 * (src[o + 2] ?? 0),
      );
    }
  }
  return { pixels: out, width: dstW, height: dstH };
}

/**
 * Validates, clamps, filters, deterministically orders, and ID-assigns raw bounding boxes
 * expressed in pixel coordinates of an `imageWidth x imageHeight` image.
 */
export function normalizeDetectedFaces(
  rawBoxes: readonly FaceDetectionRawBox[],
  imageWidth: number,
  imageHeight: number,
  source: FaceDetectorBackend,
  options: {
    readonly minNormalizedBoxSize?: number | undefined;
    readonly maxFaces?: number | undefined;
  } = {},
): readonly DetectedFace[] {
  if (
    !Array.isArray(rawBoxes) ||
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return [];
  }

  const minSide = clamp(
    options.minNormalizedBoxSize ?? DEFAULT_MIN_NORMALIZED_BOX_SIZE,
    0.005,
    0.5,
  );
  const maxFaces = Math.max(1, Math.floor(options.maxFaces ?? DEFAULT_MAX_DETECTED_FACES));

  const valid: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
    confidence: number;
    rawScore: number;
    area: number;
  }> = [];

  for (let i = 0; i < rawBoxes.length; i += 1) {
    const box = rawBoxes[i];
    if (!box || typeof box !== 'object') continue;
    const { x, y, width, height } = box;
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      continue;
    }

    const x0 = clamp(x / imageWidth, 0, 1);
    const y0 = clamp(y / imageHeight, 0, 1);
    const x1 = clamp((x + width) / imageWidth, 0, 1);
    const y1 = clamp((y + height) / imageHeight, 0, 1);
    const nw = x1 - x0;
    const nh = y1 - y0;
    if (!Number.isFinite(nw) || !Number.isFinite(nh) || nw < minSide || nh < minSide) {
      continue;
    }

    const rawScore =
      typeof box.rawScore === 'number' && Number.isFinite(box.rawScore) && box.rawScore >= 0
        ? box.rawScore
        : 0;
    const confidence =
      typeof box.confidence === 'number' && Number.isFinite(box.confidence)
        ? clamp(box.confidence, 0, 1)
        : rawScore > 0
          ? normalizePicoScore(rawScore)
          : 0.5;

    valid.push({
      x: round4(x0),
      y: round4(y0),
      width: round4(nw),
      height: round4(nh),
      centerX: round4(x0 + nw * 0.5),
      centerY: round4(y0 + nh * 0.5),
      confidence: round4(confidence),
      rawScore: round4(rawScore),
      area: nw * nh,
    });
  }

  valid.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    if (b.area !== a.area) return b.area - a.area;
    if (a.y !== b.y) return a.y - b.y;
    return a.x - b.x;
  });

  return valid.slice(0, maxFaces).map((f, idx) => ({
    id: `face-${idx + 1}`,
    x: f.x,
    y: f.y,
    width: f.width,
    height: f.height,
    centerX: f.centerX,
    centerY: f.centerY,
    confidence: f.confidence,
    rawScore: f.rawScore,
    source,
  }));
}

let cachedPicoClassifier: PicoCascadeClassifier | null = null;
let cachedPicoBytes: Uint8Array | null = null;

export function resetCachedPicoCascadeForTests(): void {
  cachedPicoClassifier = null;
  cachedPicoBytes = null;
}

export function setCachedPicoCascadeBytes(bytes: Uint8Array): PicoCascadeClassifier {
  const classifier = unpackPicoCascade(bytes);
  cachedPicoBytes = bytes;
  cachedPicoClassifier = classifier;
  return classifier;
}

async function resolveLocalPicoClassifier(
  options: FaceDetectionOptions,
): Promise<PicoCascadeClassifier> {
  if (options.cascadeBytes) {
    if (cachedPicoClassifier && cachedPicoBytes === options.cascadeBytes) {
      return cachedPicoClassifier;
    }
    return unpackPicoCascade(options.cascadeBytes);
  }
  if (cachedPicoClassifier) {
    return cachedPicoClassifier;
  }
  const url = options.modelUrl ?? LOCAL_PICO_MODEL_URL;
  if (!isStrictlyLocalUrl(url)) {
    throw new Error(`UNAVAILABLE: Refusing non-local face-detection model URL "${url}".`);
  }
  if (typeof fetch !== 'function') {
    throw new Error('UNAVAILABLE: Local model fetch is unavailable in this environment.');
  }
  let response: Response;
  try {
    response = await fetch(url, options.signal ? { signal: options.signal } : undefined);
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
    throw new Error(
      `UNAVAILABLE: Local facefinder model could not be fetched (${err instanceof Error ? err.message : 'fetch failed'}).`,
      { cause: err },
    );
  }
  if (!response.ok) {
    throw new Error(`UNAVAILABLE: Local facefinder model failed to load (${response.status}).`);
  }
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  return setCachedPicoCascadeBytes(bytes);
}

/**
 * Validates RGBA input buffers for face detection.
 */
export function validateFaceDetectionInput(image: FaceDetectionInputImage): string | null {
  if (!image || typeof image !== 'object') {
    return 'Image data is required for face detection.';
  }
  const { width, height, data } = image;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_FACE_INPUT_DIMENSION_PX ||
    height > MAX_FACE_INPUT_DIMENSION_PX
  ) {
    return `Invalid image dimensions for face detection: ${String(width)}x${String(height)}.`;
  }
  const pixelCount = width * height;
  if (pixelCount > MAX_FACE_PIXEL_COUNT) {
    return `Image exceeds maximum supported pixel count (${MAX_FACE_PIXEL_COUNT}).`;
  }
  if (!(data instanceof Uint8ClampedArray) && !(data instanceof Uint8Array)) {
    return 'Image pixel buffer must be a Uint8ClampedArray or Uint8Array.';
  }
  const expectedLength = pixelCount * 4;
  if (data.length !== expectedLength) {
    return `Image RGBA length mismatch: expected ${expectedLength}, got ${data.length}.`;
  }
  return null;
}

/**
 * Optional provider wrapping browser-native Shape Detection API (`window.FaceDetector`)
 * when available on the host device.
 */
export function createNativeShapeDetectionProvider(): FaceDetectorProvider {
  type NativeBox = {
    readonly boundingBox?: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
  };
  type NativeFaceDetectorCtor = new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
    detect(source: ImageData): Promise<readonly NativeBox[]>;
  };

  const getCtor = (): NativeFaceDetectorCtor | null => {
    const g = globalThis as unknown as { FaceDetector?: NativeFaceDetectorCtor };
    return typeof g.FaceDetector === 'function' ? g.FaceDetector : null;
  };

  return {
    backend: 'native-shape-detection',
    isAvailable: () => getCtor() !== null && typeof ImageData === 'function',
    async detect(image) {
      const Ctor = getCtor();
      if (!Ctor || typeof ImageData !== 'function') {
        throw new Error('UNAVAILABLE: Browser-native FaceDetector API is not available.');
      }
      const detector = new Ctor({ fastMode: false, maxDetectedFaces: DEFAULT_MAX_DETECTED_FACES });
      const clamped =
        image.data instanceof Uint8ClampedArray ? image.data : new Uint8ClampedArray(image.data);
      const imageData = new ImageData(new Uint8ClampedArray(clamped), image.width, image.height);
      const raw = await detector.detect(imageData);
      if (!Array.isArray(raw)) {
        throw new Error('Malformed native FaceDetector output.');
      }
      const out: FaceDetectionRawBox[] = [];
      for (const item of raw) {
        const bb = item?.boundingBox;
        if (!bb) continue;
        out.push({
          x: bb.x,
          y: bb.y,
          width: bb.width,
          height: bb.height,
          rawScore: null,
          confidence: 0.75,
        });
      }
      return out;
    },
  };
}

/**
 * Runs local face detection over an upright active-crop RGBA image buffer.
 * Distinguishes `detected`, `no-faces`, `unavailable`, `failed`, and `cancelled`.
 */
export async function detectFaces(
  image: FaceDetectionInputImage,
  options: FaceDetectionOptions = {},
): Promise<FaceDetectionResult> {
  const safeW = Number.isFinite(image?.width) ? Math.max(0, Math.floor(image.width)) : 0;
  const safeH = Number.isFinite(image?.height) ? Math.max(0, Math.floor(image.height)) : 0;

  if (options.signal?.aborted) {
    return {
      status: 'cancelled',
      faces: [],
      backend: options.provider?.backend ?? 'none',
      initTimeMs: 0,
      inferenceTimeMs: 0,
      imageWidth: safeW,
      imageHeight: safeH,
    };
  }

  const validationError = validateFaceDetectionInput(image);
  if (validationError) {
    return {
      status: 'failed',
      faces: [],
      backend: options.provider?.backend ?? 'none',
      initTimeMs: 0,
      inferenceTimeMs: 0,
      imageWidth: safeW,
      imageHeight: safeH,
      error: validationError,
    };
  }

  if (options.provider) {
    const provider = options.provider;
    if (!provider.isAvailable()) {
      return {
        status: 'unavailable',
        faces: [],
        backend: provider.backend,
        initTimeMs: 0,
        inferenceTimeMs: 0,
        imageWidth: image.width,
        imageHeight: image.height,
        error: `Face detector backend "${provider.backend}" is unavailable.`,
      };
    }
    const t0 = performance.now();
    try {
      const raw = await provider.detect(image, { signal: options.signal });
      const inferenceTimeMs = Math.max(0, performance.now() - t0);
      if (options.signal?.aborted) {
        return {
          status: 'cancelled',
          faces: [],
          backend: provider.backend,
          initTimeMs: 0,
          inferenceTimeMs,
          imageWidth: image.width,
          imageHeight: image.height,
        };
      }
      if (!Array.isArray(raw)) {
        return {
          status: 'failed',
          faces: [],
          backend: provider.backend,
          initTimeMs: 0,
          inferenceTimeMs,
          imageWidth: image.width,
          imageHeight: image.height,
          error: 'Detector provider returned malformed non-array output.',
        };
      }
      const faces = normalizeDetectedFaces(raw, image.width, image.height, provider.backend, {
        minNormalizedBoxSize: options.minNormalizedBoxSize,
        maxFaces: options.maxFaces,
      });
      return {
        status: faces.length > 0 ? 'detected' : 'no-faces',
        faces,
        backend: provider.backend,
        initTimeMs: 0,
        inferenceTimeMs,
        imageWidth: image.width,
        imageHeight: image.height,
      };
    } catch (err) {
      const inferenceTimeMs = Math.max(0, performance.now() - t0);
      if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return {
          status: 'cancelled',
          faces: [],
          backend: provider.backend,
          initTimeMs: 0,
          inferenceTimeMs,
          imageWidth: image.width,
          imageHeight: image.height,
        };
      }
      const message = err instanceof Error ? err.message : 'Face detector provider failed.';
      const isUnavailable = message.startsWith('UNAVAILABLE:');
      return {
        status: isUnavailable ? 'unavailable' : 'failed',
        faces: [],
        backend: provider.backend,
        initTimeMs: 0,
        inferenceTimeMs,
        imageWidth: image.width,
        imageHeight: image.height,
        error: message.replace(/^UNAVAILABLE:\s*/, ''),
      };
    }
  }

  // Primary local Pico cascade backend.
  const tInit0 = performance.now();
  let classifier: PicoCascadeClassifier;
  try {
    classifier = await resolveLocalPicoClassifier(options);
  } catch (err) {
    const initTimeMs = Math.max(0, performance.now() - tInit0);
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return {
        status: 'cancelled',
        faces: [],
        backend: 'local-pico',
        initTimeMs,
        inferenceTimeMs: 0,
        imageWidth: image.width,
        imageHeight: image.height,
      };
    }
    const message =
      err instanceof Error ? err.message : 'Failed to initialize local face detector.';
    const isUnavailable = message.startsWith('UNAVAILABLE:');
    return {
      status: isUnavailable ? 'unavailable' : 'failed',
      faces: [],
      backend: 'local-pico',
      initTimeMs,
      inferenceTimeMs: 0,
      imageWidth: image.width,
      imageHeight: image.height,
      error: message.replace(/^UNAVAILABLE:\s*/, ''),
    };
  }
  const initTimeMs = Math.max(0, performance.now() - tInit0);

  if (options.signal?.aborted) {
    return {
      status: 'cancelled',
      faces: [],
      backend: 'local-pico',
      initTimeMs,
      inferenceTimeMs: 0,
      imageWidth: image.width,
      imageHeight: image.height,
    };
  }

  const tInfer0 = performance.now();
  try {
    const maxEdgePx = clamp(
      Math.round(options.maxEdgePx ?? DEFAULT_FACE_DETECT_MAX_EDGE_PX),
      64,
      1024,
    );
    const scoreThreshold =
      typeof options.scoreThreshold === 'number' && Number.isFinite(options.scoreThreshold)
        ? Math.max(0.5, options.scoreThreshold)
        : DEFAULT_PICO_SCORE_THRESHOLD;
    const minFaceFraction = clamp(
      options.minFaceFraction ?? DEFAULT_PICO_MIN_FACE_FRACTION,
      0.02,
      0.5,
    );
    const iouThreshold = clamp(options.iouThreshold ?? DEFAULT_PICO_IOU_THRESHOLD, 0.05, 0.8);

    const gray = rgbaToGrayscaleDownsampled(image, maxEdgePx);
    const minDim = Math.min(gray.width, gray.height);
    const minSize = Math.max(20, Math.round(minDim * minFaceFraction));
    const maxSize = minDim;

    const rawDetections: RawPicoDetection[] = [];
    if (minSize <= maxSize) {
      let scale = minSize;
      while (scale <= maxSize) {
        if (options.signal?.aborted) {
          return {
            status: 'cancelled',
            faces: [],
            backend: 'local-pico',
            initTimeMs,
            inferenceTimeMs: Math.max(0, performance.now() - tInfer0),
            imageWidth: image.width,
            imageHeight: image.height,
          };
        }
        const step = Math.max(Math.floor(0.1 * scale), 1);
        const offset = Math.floor(scale * 0.5 + 1);
        for (let r = offset; r <= gray.height - offset; r += step) {
          for (let c = offset; c <= gray.width - offset; c += step) {
            const q = classifyPicoRegion(
              classifier,
              r,
              c,
              scale,
              gray.pixels,
              gray.width,
              gray.height,
            );
            if (q > 0) {
              rawDetections.push({ r, c, s: scale, q });
            }
          }
        }
        scale *= 1.1;
      }
    }

    const clustered = clusterPicoDetections(rawDetections, iouThreshold).filter(
      (d) => d.q >= scoreThreshold,
    );

    const rawBoxes: FaceDetectionRawBox[] = clustered.map((d) => ({
      x: d.c - d.s * 0.5,
      y: d.r - d.s * 0.5,
      width: d.s,
      height: d.s,
      rawScore: d.q,
    }));

    const faces = normalizeDetectedFaces(rawBoxes, gray.width, gray.height, 'local-pico', {
      minNormalizedBoxSize: options.minNormalizedBoxSize,
      maxFaces: options.maxFaces,
    });
    const inferenceTimeMs = Math.max(0, performance.now() - tInfer0);

    return {
      status: faces.length > 0 ? 'detected' : 'no-faces',
      faces,
      backend: 'local-pico',
      initTimeMs,
      inferenceTimeMs,
      imageWidth: image.width,
      imageHeight: image.height,
    };
  } catch (err) {
    return {
      status: 'failed',
      faces: [],
      backend: 'local-pico',
      initTimeMs,
      inferenceTimeMs: Math.max(0, performance.now() - tInfer0),
      imageWidth: image.width,
      imageHeight: image.height,
      error: err instanceof Error ? err.message : 'Local face detection failed unexpectedly.',
    };
  }
}

/**
 * Converts detected face bounding boxes into bounded internal feathered `FocusRegion`
 * ellipses for portrait solver prioritization.
 *
 * IMPORTANT:
 * - Never writes into or overwrites user-defined manual `config.focusRegions`.
 * - Does NOT fabricate anatomical eye/nose/mouth landmark coordinates; each ellipse
 *   simply envelops the detected face bounding box with slight contour padding.
 * - Multiple faces map via equal confidence-tiered priorities so P6's `max` overlap rule
 *   prevents one face from starving another or dominating surrounding structure.
 */
export function faceDetectionsToFocusRegions(
  faces: readonly DetectedFace[] | undefined | null,
): readonly FocusRegion[] {
  if (!Array.isArray(faces) || faces.length === 0) {
    return [];
  }
  const regions: FocusRegion[] = [];
  for (let i = 0; i < faces.length; i += 1) {
    const f = faces[i];
    if (
      !f ||
      !Number.isFinite(f.centerX) ||
      !Number.isFinite(f.centerY) ||
      !Number.isFinite(f.width) ||
      !Number.isFinite(f.height) ||
      f.width <= 0 ||
      f.height <= 0
    ) {
      continue;
    }
    const conf = Number.isFinite(f.confidence) ? clamp(f.confidence, 0, 1) : 0.5;
    const priority: FocusRegionPriority = conf >= 0.5 ? 'high' : conf >= 0.25 ? 'medium' : 'low';
    regions.push({
      id: `auto-${f.id || `face-${i + 1}`}`,
      x: round4(clamp(f.centerX, 0, 1)),
      y: round4(clamp(f.centerY, 0, 1)),
      rx: round4(clamp(f.width * 0.5 * 1.12, FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS)),
      ry: round4(clamp(f.height * 0.5 * 1.22, FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS)),
      priority,
    });
  }
  return regions;
}
