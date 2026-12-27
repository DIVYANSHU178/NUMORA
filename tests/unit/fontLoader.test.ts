import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensureMainThreadFontsLoaded,
  ensureWorkerFontsLoaded,
} from '../../src/engine/typography/fontLoader';
import { getFontAssetFacesForSelection } from '../../src/engine/typography/fontPresets';

describe('fontLoader deduplication and readiness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reuses already-loaded CSS FontFaces in document.fonts without constructing duplicates', async () => {
    const faceSpec = getFontAssetFacesForSelection(
      '"Numora Inter", ui-sans-serif, system-ui, sans-serif',
      600,
      'DIVYANSHU',
    )[0]!;

    const existingFace = {
      family: '"Numora Inter"',
      weight: '600',
      style: 'normal',
      unicodeRange:
        'U+0-FF, U+131, U+152-153, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+304, U+308, U+329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
      status: 'loaded',
      load: vi.fn(async () => existingFace),
    };

    const add = vi.fn();
    const docFonts = {
      add,
      ready: Promise.resolve(),
      [Symbol.iterator]: function* () {
        yield existingFace as unknown as FontFace;
      },
    };

    const FontFaceSpy = vi.fn();
    vi.stubGlobal('document', { fonts: docFonts });
    vi.stubGlobal('FontFace', FontFaceSpy);

    await ensureMainThreadFontsLoaded(
      '"Numora Inter", ui-sans-serif, system-ui, sans-serif',
      600,
      'DIVYANSHU',
    );

    expect(FontFaceSpy).not.toHaveBeenCalled();
    expect(existingFace.load).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(faceSpec.family).toBe('Numora Inter');
  });

  it('awaits existing unloaded CSS FontFace.load() instead of adding a duplicate face', async () => {
    const existingFace = {
      family: 'Numora Lora',
      weight: '600',
      style: 'normal',
      unicodeRange:
        'U+0-FF, U+131, U+152-153, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+304, U+308, U+329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
      status: 'unloaded',
      load: vi.fn(async () => {
        existingFace.status = 'loaded';
        return existingFace;
      }),
    };

    const add = vi.fn();
    const docFonts = {
      add,
      ready: Promise.resolve(),
      [Symbol.iterator]: function* () {
        yield existingFace as unknown as FontFace;
      },
    };

    const FontFaceSpy = vi.fn();
    vi.stubGlobal('document', { fonts: docFonts });
    vi.stubGlobal('FontFace', FontFaceSpy);

    await ensureMainThreadFontsLoaded('"Numora Lora", Georgia, serif', 600, 'ABC');

    expect(existingFace.load).toHaveBeenCalledTimes(1);
    expect(FontFaceSpy).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it('registers FontFace in worker self.fonts when no matching face is present and caches subsequent calls', async () => {
    const faces = getFontAssetFacesForSelection('"Numora Space Grotesk", sans-serif', 700, 'XYZ');
    const added: unknown[] = [];
    const workerFonts = {
      add: vi.fn((face: unknown) => {
        added.push(face);
      }),
      [Symbol.iterator]: function* () {
        yield* added as FontFace[];
      },
    };

    const loadMock = vi.fn(async function (this: unknown) {
      return this;
    });
    const FontFaceMock = vi.fn(function (
      this: Record<string, unknown>,
      family: string,
      _src: string,
      init: { weight: string; style: string; unicodeRange: string },
    ) {
      this.family = family;
      this.weight = init.weight;
      this.style = init.style;
      this.unicodeRange = init.unicodeRange;
      this.status = 'loaded';
      this.load = loadMock;
    });

    vi.stubGlobal('self', { fonts: workerFonts });
    vi.stubGlobal('FontFace', FontFaceMock);

    await ensureWorkerFontsLoaded(faces);
    await ensureWorkerFontsLoaded(faces);

    expect(FontFaceMock).toHaveBeenCalledTimes(faces.length);
    expect(workerFonts.add).toHaveBeenCalledTimes(faces.length);
  });
});
