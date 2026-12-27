import { isFontPresetId, isFontWeight, type FontWeight } from '../engine/typography/fontPresets';
import { MIN_SPACING_FACTOR } from '../types/contracts';

export const PHASE7_SCHEMA_VERSION = 1 as const;

/** Single authoritative numeric limit table for both Studio sliders and Phase 7 JSON validation. */
export const PHASE7_LIMITS = {
  minGlyphSize: { min: 0.003, max: 0.055, step: 0.001 },
  maxGlyphSize: { min: 0.005, max: 0.07, step: 0.001 },
  spacingFactor: { min: MIN_SPACING_FACTOR, max: 2.5, step: 0.05 },
  edgeAlignmentStrength: { min: 0, max: 1, step: 0.05 },
  subjectFocusBias: { min: 0, max: 0.5, step: 0.05 },
  colorVibrance: { min: 0.8, max: 1.5, step: 0.05 },
  shadowInkFloor: { min: 0, max: 0.25, step: 0.01 },
  exposureEV: { min: -1, max: 2, step: 0.1 },
  backgroundResidualStrength: { min: 0, max: 0.25, step: 0.01 },
  backgroundFillBias: { min: 0, max: 0.25, step: 0.01 },
  seed: { min: 0, max: 0xffffffff, step: 1 },
} as const;

export interface Phase7Config {
  readonly schemaVersion: typeof PHASE7_SCHEMA_VERSION;
  readonly fontPresetId: string;
  readonly fontWeight: FontWeight;
  readonly minGlyphSize: number;
  readonly maxGlyphSize: number;
  readonly spacingFactor: number;
  readonly edgeAlignmentStrength: number;
  readonly subjectFocusBias: number;
  readonly colorVibrance: number;
  readonly shadowInkFloor: number;
  /** Optional for backward compatibility: missing in older JSON resolves to 0 EV. */
  readonly exposureEV?: number | undefined;
  /** Optional for backward compatibility: missing in older JSON resolves to default 0.15. */
  readonly backgroundResidualStrength?: number | undefined;
  readonly preserveWordSpaces: boolean;
  readonly seed: number;
  readonly seedLocked: boolean;
}

export const PHASE7_DEFAULTS: Phase7Config = {
  schemaVersion: PHASE7_SCHEMA_VERSION,
  fontPresetId: 'system-ui',
  fontWeight: 600,
  minGlyphSize: 0.005,
  maxGlyphSize: 0.017,
  spacingFactor: 1,
  edgeAlignmentStrength: 1,
  subjectFocusBias: 0.25,
  colorVibrance: 1.1,
  shadowInkFloor: 0.08,
  exposureEV: 0,
  backgroundResidualStrength: 0.15,
  preserveWordSpaces: false,
  seed: 104729,
  seedLocked: true,
};

/** Validated Phase 7 runtime configuration state; no unvalidated draft values or `any`. */
export type Phase7State = Omit<Phase7Config, 'schemaVersion'>;

export function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function sanitizeSeed(value: unknown, fallback = PHASE7_DEFAULTS.seed): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const u32 = Math.floor(Math.abs(value)) % 0x100000000;
  return u32 >>> 0;
}

export function validatePhase7Config(
  input: unknown,
):
  | { readonly ok: true; readonly value: Phase7Config }
  | { readonly ok: false; readonly error: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: 'Configuration must be a JSON object.' };
  }
  const r = input as Record<string, unknown>;
  if (r.schemaVersion !== PHASE7_SCHEMA_VERSION) {
    return { ok: false, error: `Unsupported schema version. Expected ${PHASE7_SCHEMA_VERSION}.` };
  }

  // Required fields; unknown fields are safely ignored. Atomic rejection prevents partial apply.
  const required = [
    'fontPresetId',
    'fontWeight',
    'minGlyphSize',
    'maxGlyphSize',
    'spacingFactor',
    'edgeAlignmentStrength',
    'subjectFocusBias',
    'colorVibrance',
    'shadowInkFloor',
    'preserveWordSpaces',
    'seed',
    'seedLocked',
  ] as const;
  for (const k of required) {
    if (!(k in r)) return { ok: false, error: `Missing required field: ${k}` };
  }

  if (!isFontPresetId(r.fontPresetId)) return { ok: false, error: 'Unknown fontPresetId.' };
  if (!isFontWeight(r.fontWeight)) return { ok: false, error: 'Invalid fontWeight.' };

  const num = (key: keyof typeof PHASE7_LIMITS): number | null => {
    const v = r[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    return v;
  };
  const min = num('minGlyphSize');
  const max = num('maxGlyphSize');
  const spacing = num('spacingFactor');
  const edge = num('edgeAlignmentStrength');
  const focus = num('subjectFocusBias');
  const vibrance = num('colorVibrance');
  const ink = num('shadowInkFloor');
  const seed = num('seed');
  if (
    min === null ||
    max === null ||
    spacing === null ||
    edge === null ||
    focus === null ||
    vibrance === null ||
    ink === null ||
    seed === null
  ) {
    return { ok: false, error: 'Invalid numeric field (expected finite number).' };
  }

  if (min < PHASE7_LIMITS.minGlyphSize.min || min > PHASE7_LIMITS.minGlyphSize.max) {
    return { ok: false, error: 'minGlyphSize out of allowed range.' };
  }
  if (max < PHASE7_LIMITS.maxGlyphSize.min || max > PHASE7_LIMITS.maxGlyphSize.max) {
    return { ok: false, error: 'maxGlyphSize out of allowed range.' };
  }
  if (min > max) {
    return { ok: false, error: 'minGlyphSize cannot exceed maxGlyphSize.' };
  }
  if (spacing < PHASE7_LIMITS.spacingFactor.min || spacing > PHASE7_LIMITS.spacingFactor.max) {
    return { ok: false, error: 'spacingFactor out of allowed range.' };
  }
  if (
    edge < PHASE7_LIMITS.edgeAlignmentStrength.min ||
    edge > PHASE7_LIMITS.edgeAlignmentStrength.max
  ) {
    return { ok: false, error: 'edgeAlignmentStrength out of allowed range.' };
  }
  if (focus < PHASE7_LIMITS.subjectFocusBias.min || focus > PHASE7_LIMITS.subjectFocusBias.max) {
    return { ok: false, error: 'subjectFocusBias out of allowed range.' };
  }
  if (vibrance < PHASE7_LIMITS.colorVibrance.min || vibrance > PHASE7_LIMITS.colorVibrance.max) {
    return { ok: false, error: 'colorVibrance out of allowed range.' };
  }
  if (ink < PHASE7_LIMITS.shadowInkFloor.min || ink > PHASE7_LIMITS.shadowInkFloor.max) {
    return { ok: false, error: 'shadowInkFloor out of allowed range.' };
  }
  // exposureEV is optional for backward compatibility: missing resolves to neutral 0 EV.
  let exposureEV = 0;
  if ('exposureEV' in r && r.exposureEV !== undefined) {
    const ev = num('exposureEV');
    if (ev === null) {
      return { ok: false, error: 'Invalid numeric field (expected finite number).' };
    }
    if (ev < PHASE7_LIMITS.exposureEV.min || ev > PHASE7_LIMITS.exposureEV.max) {
      return { ok: false, error: 'exposureEV out of allowed range.' };
    }
    exposureEV = ev;
  }
  // backgroundResidualStrength is optional for backward compatibility: missing resolves to 0.15.
  let backgroundResidualStrength = PHASE7_DEFAULTS.backgroundResidualStrength ?? 0.15;
  if ('backgroundResidualStrength' in r && r.backgroundResidualStrength !== undefined) {
    const res = num('backgroundResidualStrength');
    if (res === null) {
      return { ok: false, error: 'Invalid numeric field (expected finite number).' };
    }
    if (
      res < PHASE7_LIMITS.backgroundResidualStrength.min ||
      res > PHASE7_LIMITS.backgroundResidualStrength.max
    ) {
      return { ok: false, error: 'backgroundResidualStrength out of allowed range.' };
    }
    backgroundResidualStrength = res;
  }
  if (seed < 0 || seed > 0xffffffff || Math.floor(seed) !== seed) {
    return { ok: false, error: 'seed must be an unsigned 32-bit integer.' };
  }
  if (typeof r.preserveWordSpaces !== 'boolean') {
    return { ok: false, error: 'preserveWordSpaces must be boolean.' };
  }
  if (typeof r.seedLocked !== 'boolean') {
    return { ok: false, error: 'seedLocked must be boolean.' };
  }

  return {
    ok: true,
    value: {
      schemaVersion: PHASE7_SCHEMA_VERSION,
      fontPresetId: r.fontPresetId,
      fontWeight: r.fontWeight,
      minGlyphSize: min,
      maxGlyphSize: max,
      spacingFactor: spacing,
      edgeAlignmentStrength: edge,
      subjectFocusBias: focus,
      colorVibrance: vibrance,
      shadowInkFloor: ink,
      exposureEV,
      backgroundResidualStrength,
      preserveWordSpaces: r.preserveWordSpaces,
      seed: seed >>> 0,
      seedLocked: r.seedLocked,
    },
  };
}

export function parsePhase7ConfigJson(
  text: string,
):
  | { readonly ok: true; readonly value: Phase7Config }
  | { readonly ok: false; readonly error: string } {
  try {
    const parsed: unknown = JSON.parse(text);
    return validatePhase7Config(parsed);
  } catch {
    return { ok: false, error: 'Malformed JSON.' };
  }
}

export function phase7StateToConfig(state: Phase7State): Phase7Config {
  return { schemaVersion: PHASE7_SCHEMA_VERSION, ...state };
}

/** Explicit user-triggered randomization using Web Crypto CSPRNG (never called silently during locked playback/gen). */
export function randomizeSeed(): number {
  const buf = new Uint32Array(1);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf);
    return buf[0]!;
  }
  return (Date.now() ^ 0x9e3779b9) >>> 0;
}
