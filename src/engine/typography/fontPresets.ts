/**
 * Phase 7 curated self-hosted typography presets backed by local `/fonts/*.woff2` assets.
 * Zero Google Fonts CDNs, zero runtime remote requests, explicit SIL OFL-1.1 provenance.
 */
export type FontWeight = 400 | 600 | 700;

export interface FontAssetFace {
  readonly family: string;
  readonly url: string;
  readonly weight: FontWeight;
  readonly subset: string;
  readonly unicodeRange: string;
}

export interface FontPreset {
  readonly id: string;
  readonly label: string;
  readonly cssFamilyName: string;
  readonly family: string;
  readonly weight: FontWeight;
  readonly styleNote: string;
  readonly supportedScripts: readonly string[];
  readonly license: string;
  readonly provenance: string;
  readonly selfHosted: boolean;
  readonly faces: readonly FontAssetFace[];
}

const UR_LATIN =
  'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const UR_LATIN_EXT =
  'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF';
const UR_CYRILLIC = 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116';
const UR_GREEK = 'U+0370-0377,U+037A-037F,U+0384-038A,U+038C,U+038E-03A1,U+03A3-03FF';
const UR_DEVANAGARI =
  'U+0900-097F,U+1CD0-1CF4,U+1CF7-1CF9,U+200C-200D,U+20A8,U+20B9,U+20F0,U+25CC,U+A830-A839,U+A8E0-A8FF,U+11B00-11B0A';
const UR_ARABIC =
  'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC';

function buildFamilyFaces(params: {
  readonly family: string;
  readonly prefix: string;
  readonly subsets: readonly { readonly name: string; readonly unicodeRange: string }[];
}): readonly FontAssetFace[] {
  const weights: readonly FontWeight[] = [400, 600, 700];
  const faces: FontAssetFace[] = [];
  for (const weight of weights) {
    for (const subset of params.subsets) {
      faces.push({
        family: params.family,
        url: `/fonts/${params.prefix}-${subset.name}-${weight}-normal.woff2`,
        weight,
        subset: subset.name,
        unicodeRange: subset.unicodeRange,
      });
    }
  }
  return faces;
}

const INTER_FACES = buildFamilyFaces({
  family: 'Numora Inter',
  prefix: 'inter',
  subsets: [
    { name: 'latin', unicodeRange: UR_LATIN },
    { name: 'latin-ext', unicodeRange: UR_LATIN_EXT },
    { name: 'cyrillic', unicodeRange: UR_CYRILLIC },
    { name: 'greek', unicodeRange: UR_GREEK },
  ],
});

const LORA_FACES = buildFamilyFaces({
  family: 'Numora Lora',
  prefix: 'lora',
  subsets: [
    { name: 'latin', unicodeRange: UR_LATIN },
    { name: 'latin-ext', unicodeRange: UR_LATIN_EXT },
    { name: 'cyrillic', unicodeRange: UR_CYRILLIC },
  ],
});

const JETBRAINS_MONO_FACES = buildFamilyFaces({
  family: 'Numora JetBrains Mono',
  prefix: 'jetbrains-mono',
  subsets: [
    { name: 'latin', unicodeRange: UR_LATIN },
    { name: 'latin-ext', unicodeRange: UR_LATIN_EXT },
    { name: 'cyrillic', unicodeRange: UR_CYRILLIC },
    { name: 'greek', unicodeRange: UR_GREEK },
  ],
});

const SPACE_GROTESK_FACES = buildFamilyFaces({
  family: 'Numora Space Grotesk',
  prefix: 'space-grotesk',
  subsets: [
    { name: 'latin', unicodeRange: UR_LATIN },
    { name: 'latin-ext', unicodeRange: UR_LATIN_EXT },
  ],
});

const NOTO_DEVANAGARI_FACES = buildFamilyFaces({
  family: 'Numora Noto Sans Devanagari',
  prefix: 'noto-sans-devanagari',
  subsets: [
    { name: 'devanagari', unicodeRange: UR_DEVANAGARI },
    { name: 'latin', unicodeRange: UR_LATIN },
    { name: 'latin-ext', unicodeRange: UR_LATIN_EXT },
  ],
});

const NOTO_ARABIC_FACES = buildFamilyFaces({
  family: 'Numora Noto Sans Arabic',
  prefix: 'noto-sans-arabic',
  subsets: [
    { name: 'arabic', unicodeRange: UR_ARABIC },
    { name: 'latin', unicodeRange: UR_LATIN },
    { name: 'latin-ext', unicodeRange: UR_LATIN_EXT },
  ],
});

export const PHASE7_FONT_PRESETS: readonly FontPreset[] = [
  {
    id: 'system-ui',
    label: 'System Sans (Inter)',
    cssFamilyName: 'Numora Inter',
    family: '"Numora Inter", ui-sans-serif, system-ui, sans-serif',
    weight: 600,
    styleNote: 'Clean neo-grotesk proportions (Inter)',
    supportedScripts: ['Latin', 'Cyrillic', 'Greek'],
    license: 'SIL OFL-1.1 (@fontsource/inter@5.3.2)',
    provenance: 'Self-hosted local WOFF2 in /public/fonts/ (no remote request)',
    selfHosted: true,
    faces: INTER_FACES,
  },
  {
    id: 'editorial-serif',
    label: 'Editorial Serif',
    cssFamilyName: 'Numora Lora',
    family: '"Numora Lora", Georgia, serif',
    weight: 600,
    styleNote: 'High-contrast calligraphic serif strokes (Lora)',
    supportedScripts: ['Latin', 'Cyrillic'],
    license: 'SIL OFL-1.1 (@fontsource/lora@5.3.1)',
    provenance: 'Self-hosted local WOFF2 in /public/fonts/ (no remote request)',
    selfHosted: true,
    faces: LORA_FACES,
  },
  {
    id: 'studio-mono',
    label: 'Technical Mono',
    cssFamilyName: 'Numora JetBrains Mono',
    family: '"Numora JetBrains Mono", ui-monospace, monospace',
    weight: 600,
    styleNote: 'Uniform rhythmic monospace grid (JetBrains Mono)',
    supportedScripts: ['Latin', 'Cyrillic', 'Greek'],
    license: 'SIL OFL-1.1 (@fontsource/jetbrains-mono@5.3.1)',
    provenance: 'Self-hosted local WOFF2 in /public/fonts/ (no remote request)',
    selfHosted: true,
    faces: JETBRAINS_MONO_FACES,
  },
  {
    id: 'bold-grotesk',
    label: 'Grotesk Display',
    cssFamilyName: 'Numora Space Grotesk',
    family: '"Numora Space Grotesk", sans-serif',
    weight: 700,
    styleNote: 'Geometric display strokes (Space Grotesk)',
    supportedScripts: ['Latin'],
    license: 'SIL OFL-1.1 (@fontsource/space-grotesk@5.3.1)',
    provenance: 'Self-hosted local WOFF2 in /public/fonts/ (no remote request)',
    selfHosted: true,
    faces: SPACE_GROTESK_FACES,
  },
  {
    id: 'devanagari-sans',
    label: 'Devanagari Sans (Noto)',
    cssFamilyName: 'Numora Noto Sans Devanagari',
    family: '"Numora Noto Sans Devanagari", "Numora Inter", sans-serif',
    weight: 600,
    styleNote: 'Self-hosted Devanagari & Latin typography (Noto)',
    supportedScripts: ['Devanagari', 'Latin'],
    license: 'SIL OFL-1.1 (@fontsource/noto-sans-devanagari@5.3.2)',
    provenance: 'Self-hosted local WOFF2 in /public/fonts/ (no remote request)',
    selfHosted: true,
    faces: [...NOTO_DEVANAGARI_FACES, ...INTER_FACES],
  },
  {
    id: 'arabic-sans',
    label: 'Arabic Sans (Noto)',
    cssFamilyName: 'Numora Noto Sans Arabic',
    family: '"Numora Noto Sans Arabic", "Numora Inter", sans-serif',
    weight: 600,
    styleNote: 'Self-hosted Arabic & Latin typography (Noto)',
    supportedScripts: ['Arabic', 'Latin'],
    license: 'SIL OFL-1.1 (@fontsource/noto-sans-arabic@5.3.1)',
    provenance: 'Self-hosted local WOFF2 in /public/fonts/ (no remote request)',
    selfHosted: true,
    faces: [...NOTO_ARABIC_FACES, ...INTER_FACES],
  },
] as const;

export const DEFAULT_FONT_PRESET_ID = 'system-ui' as const;

export function getFontPreset(id: string): FontPreset {
  return PHASE7_FONT_PRESETS.find((p) => p.id === id) ?? PHASE7_FONT_PRESETS[0]!;
}

export function resolveFontPresetByFamily(fontFamily: string): FontPreset {
  const exact = PHASE7_FONT_PRESETS.find((p) => p.family === fontFamily);
  if (exact) {
    return exact;
  }
  const byName = PHASE7_FONT_PRESETS.find((p) => fontFamily.includes(p.cssFamilyName));
  return byName ?? PHASE7_FONT_PRESETS[0]!;
}

const parsedRangeCache = new Map<string, readonly [number, number][]>();

function getUnicodeRangeIntervals(unicodeRange: string): readonly [number, number][] {
  const cached = parsedRangeCache.get(unicodeRange);
  if (cached) {
    return cached;
  }
  const intervals: [number, number][] = [];
  for (const rawPart of unicodeRange.split(',')) {
    const token = rawPart.trim().replace(/^U\+/i, '');
    if (!token) {
      continue;
    }
    const dashIdx = token.indexOf('-');
    if (dashIdx >= 0) {
      const start = Number.parseInt(token.slice(0, dashIdx), 16);
      const end = Number.parseInt(token.slice(dashIdx + 1), 16);
      if (Number.isInteger(start) && Number.isInteger(end)) {
        intervals.push([start, end]);
      }
    } else if (token.includes('?')) {
      const start = Number.parseInt(token.replaceAll('?', '0'), 16);
      const end = Number.parseInt(token.replaceAll('?', 'F'), 16);
      if (Number.isInteger(start) && Number.isInteger(end)) {
        intervals.push([start, end]);
      }
    } else {
      const point = Number.parseInt(token, 16);
      if (Number.isInteger(point)) {
        intervals.push([point, point]);
      }
    }
  }
  parsedRangeCache.set(unicodeRange, intervals);
  return intervals;
}

function faceMatchesAnyCodePoint(face: FontAssetFace, codePoints: readonly number[]): boolean {
  const intervals = getUnicodeRangeIntervals(face.unicodeRange);
  for (const cp of codePoints) {
    for (const [start, end] of intervals) {
      if (cp >= start && cp <= end) {
        return true;
      }
    }
  }
  return false;
}

export function getFontAssetFacesForSelection(
  fontFamily: string,
  fontWeight: FontWeight,
  textSample?: string,
): readonly FontAssetFace[] {
  const preset = resolveFontPresetByFamily(fontFamily);
  const weightFaces = preset.faces.filter((face) => face.weight === fontWeight);
  if (!textSample || textSample.trim().length === 0) {
    return weightFaces;
  }

  const codePointSet = new Set<number>();
  for (const ch of textSample) {
    if (!/^\s$/.test(ch)) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined) {
        codePointSet.add(cp);
      }
    }
  }
  if (codePointSet.size === 0) {
    return weightFaces.slice(0, 1);
  }
  const codePoints = Array.from(codePointSet);
  const matching = weightFaces.filter((face) => faceMatchesAnyCodePoint(face, codePoints));
  return matching.length > 0 ? matching : weightFaces.slice(0, 1);
}

export function isFontPresetId(id: unknown): id is string {
  return typeof id === 'string' && PHASE7_FONT_PRESETS.some((p) => p.id === id);
}

export function isFontWeight(value: unknown): value is FontWeight {
  return value === 400 || value === 600 || value === 700;
}
