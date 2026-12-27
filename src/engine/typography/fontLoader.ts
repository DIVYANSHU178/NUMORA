import { getFontAssetFacesForSelection, type FontAssetFace, type FontWeight } from './fontPresets';

const loadedMainFaceKeys = new Set<string>();
const inFlightMainLoads = new Map<string, Promise<void>>();
const loadedWorkerFaceKeys = new Set<string>();
const inFlightWorkerLoads = new Map<string, Promise<void>>();

interface FontFaceSetLike {
  readonly add?: (face: FontFace) => void;
  readonly ready?: Promise<unknown>;
  readonly load?: (font: string, text?: string) => Promise<unknown>;
  readonly [Symbol.iterator]?: () => IterableIterator<FontFace>;
}

function normalizeFontFamilyName(family: string): string {
  return family
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();
}

function normalizeUnicodeRange(range: string): string {
  return range
    .split(',')
    .map((part) =>
      part
        .trim()
        .toUpperCase()
        .replace(/^U\+/, '')
        .split('-')
        .map((hex) =>
          /^[0-9A-F]+$/.test(hex) ? Number.parseInt(hex, 16).toString(16).toUpperCase() : hex,
        )
        .join('-'),
    )
    .filter(Boolean)
    .join(',');
}

function findMatchingFontFace(
  fontSet: FontFaceSetLike,
  descriptor: FontAssetFace,
): FontFace | null {
  const iterator = fontSet[Symbol.iterator];
  if (typeof iterator !== 'function') {
    return null;
  }
  const targetFamily = normalizeFontFamilyName(descriptor.family);
  const targetWeight = String(descriptor.weight);
  const targetRange = normalizeUnicodeRange(descriptor.unicodeRange);

  for (const face of fontSet as Iterable<FontFace>) {
    if (
      face.status !== 'error' &&
      normalizeFontFamilyName(face.family) === targetFamily &&
      String(face.weight) === targetWeight &&
      (face.style || 'normal') === 'normal' &&
      normalizeUnicodeRange(face.unicodeRange) === targetRange
    ) {
      return face;
    }
  }
  return null;
}

function getGlobalOrigin(): string {
  if (
    typeof globalThis !== 'undefined' &&
    'location' in globalThis &&
    globalThis.location?.origin
  ) {
    return globalThis.location.origin;
  }
  return '';
}

function resolveFontAssetUrl(url: string): string {
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) {
    return url;
  }
  const origin = getGlobalOrigin();
  return origin && origin !== 'null' ? `${origin}${url}` : url;
}

async function ensureFontFacesInTargetSet(
  fontSet: FontFaceSetLike | undefined,
  faces: readonly FontAssetFace[],
  loadedKeys: Set<string>,
  inFlightMap: Map<string, Promise<void>>,
  awaitReadySet: boolean,
): Promise<void> {
  if (!fontSet || typeof FontFace !== 'function') {
    return;
  }

  const tasks: Promise<void>[] = [];
  for (const descriptor of faces) {
    const key = `${descriptor.family}|${descriptor.weight}|${descriptor.url}`;
    if (loadedKeys.has(key)) {
      continue;
    }
    const existingFace = findMatchingFontFace(fontSet, descriptor);
    if (existingFace?.status === 'loaded') {
      loadedKeys.add(key);
      continue;
    }
    let promise = inFlightMap.get(key);
    if (!promise) {
      promise = (async () => {
        try {
          if (existingFace) {
            await existingFace.load();
            loadedKeys.add(key);
            return;
          }
          const resolvedUrl = resolveFontAssetUrl(descriptor.url);
          const fontFace = new FontFace(
            descriptor.family,
            `url("${resolvedUrl}") format("woff2")`,
            {
              style: 'normal',
              weight: String(descriptor.weight),
              unicodeRange: descriptor.unicodeRange,
            },
          );
          const loadedFace = await fontFace.load();
          fontSet.add?.(loadedFace);
          loadedKeys.add(key);
        } catch {
          // Graceful fallback when running under headless or offline synthetic environments
          // without HTTP static `/fonts/` hosting; Canvas2D falls back safely without throwing.
        } finally {
          inFlightMap.delete(key);
        }
      })();
      inFlightMap.set(key, promise);
    }
    tasks.push(promise);
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
  if (awaitReadySet && fontSet.ready) {
    try {
      await fontSet.ready;
    } catch {
      // Proceed cleanly with loaded or fallback system faces
    }
  }
}

/**
 * Ensures self-hosted `.woff2` assets matching `(fontFamily, fontWeight)` are decoded and ready
 * inside main-thread `document.fonts` prior to typography measurement or atlas baking.
 */
export async function ensureMainThreadFontsLoaded(
  fontFamily: string,
  fontWeight: FontWeight,
  textSample?: string,
): Promise<void> {
  const docFonts =
    typeof document !== 'undefined' ? (document.fonts as unknown as FontFaceSetLike) : undefined;
  const faces = getFontAssetFacesForSelection(fontFamily, fontWeight, textSample);
  await ensureFontFacesInTargetSet(docFonts, faces, loadedMainFaceKeys, inFlightMainLoads, true);
}

/**
 * Ensures self-hosted `.woff2` assets passed from main thread are loaded inside the DedicatedWorker
 * `self.fonts` registry (`WorkerGlobalScope.fonts`) so OffscreenCanvas matches main-thread font metrics.
 * Avoids awaiting `self.fonts.ready`, which can stall indefinitely in Chromium DedicatedWorkers.
 */
export async function ensureWorkerFontsLoaded(
  faces: readonly FontAssetFace[] | undefined,
): Promise<void> {
  if (!faces || faces.length === 0) {
    return;
  }
  const workerFonts =
    typeof self !== 'undefined' && 'fonts' in self
      ? (self.fonts as unknown as FontFaceSetLike)
      : undefined;
  await ensureFontFacesInTargetSet(
    workerFonts,
    faces,
    loadedWorkerFaceKeys,
    inFlightWorkerLoads,
    false,
  );
}
