import {
  MIN_SPACING_FACTOR,
  QUALITY_TIER_PROFILES,
  type GenerationConfig,
} from '../../types/contracts';

/** Minimum safe aspect ratio used identically by generator, spatial hash, and diagnostics. */
export const MIN_SAFE_GLYPH_ASPECT_RATIO = 0.2 as const;

export function assertFiniteNumber(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`Expected finite number for ${name}, received ${String(value)}.`);
  }
  return value;
}

export function assertPositiveFiniteNumber(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`Expected positive finite number for ${name}, received ${String(value)}.`);
  }
  return value;
}

export function assertFiniteInRange(value: number, min: number, max: number, name: string): number {
  assertFiniteNumber(value, name);
  if (value < min || value > max) {
    throw new RangeError(`Expected ${name} within [${min}, ${max}], received ${String(value)}.`);
  }
  return value;
}

export function normalizeEffectiveGlyphAspectRatio(aspectRatio: number): number {
  const valid = assertPositiveFiniteNumber(aspectRatio, 'maxGlyphAspectRatio');
  return Math.max(MIN_SAFE_GLYPH_ASPECT_RATIO, valid);
}

export function validateSpacingFactor(spacingFactor: number): number {
  assertFiniteNumber(spacingFactor, 'spacingFactor');
  if (spacingFactor < MIN_SPACING_FACTOR) {
    throw new RangeError(
      `Expected spacingFactor >= ${MIN_SPACING_FACTOR}, received ${String(spacingFactor)}.`,
    );
  }
  return spacingFactor;
}

export function validateGlyphSizeBounds(
  minGlyphSize: number,
  maxGlyphSize: number,
): { readonly minGlyphSize: number; readonly maxGlyphSize: number } {
  const minVal = assertPositiveFiniteNumber(minGlyphSize, 'minGlyphSize');
  const maxVal = assertPositiveFiniteNumber(maxGlyphSize, 'maxGlyphSize');
  if (minVal > maxVal) {
    throw new RangeError(
      `Invalid glyph size bounds: minGlyphSize (${minVal}) exceeds maxGlyphSize (${maxVal}).`,
    );
  }
  return { minGlyphSize: minVal, maxGlyphSize: maxVal };
}

export function validateAnalysisDimensionsInt(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } {
  if (!Number.isInteger(width) || width < 1) {
    throw new RangeError(`Expected positive integer analysis width, received ${String(width)}.`);
  }
  if (!Number.isInteger(height) || height < 1) {
    throw new RangeError(`Expected positive integer analysis height, received ${String(height)}.`);
  }
  return { width, height };
}

export function validateSubjectFocusBias(subjectFocusBias: number): number {
  return assertFiniteInRange(subjectFocusBias, 0, 0.5, 'subjectFocusBias');
}

export function validateTargetBudget(targetBudget: number): number {
  if (!Number.isInteger(targetBudget) || targetBudget <= 0) {
    throw new RangeError(
      `Expected positive integer targetBudget, received ${String(targetBudget)}.`,
    );
  }
  return targetBudget;
}

export function validateSolvePortraitInputs(
  width: number,
  height: number,
  sourceAspectRatio: number,
  config: GenerationConfig,
  maxGlyphAspectRatio: number,
): {
  readonly aspectRatio: number;
  readonly minGlyphSize: number;
  readonly maxGlyphSize: number;
  readonly spacingFactor: number;
  readonly maxGlyphAspectRatio: number;
  readonly requestedTargetCount: number;
  readonly vibrance: number;
  readonly inkFloor: number;
  readonly exposureEV: number;
  readonly backgroundFillBias: number;
} {
  validateAnalysisDimensionsInt(width, height);
  const aspectRatio = assertPositiveFiniteNumber(sourceAspectRatio, 'sourceAspectRatio');
  const { minGlyphSize, maxGlyphSize } = validateGlyphSizeBounds(
    config.minGlyphSize,
    config.maxGlyphSize,
  );
  const spacingFactor = validateSpacingFactor(config.spacingFactor);
  const safeAspect = normalizeEffectiveGlyphAspectRatio(maxGlyphAspectRatio);
  const tierProfile = QUALITY_TIER_PROFILES[config.qualityTier];
  if (!tierProfile) {
    throw new RangeError(`Unknown qualityTier: ${String(config.qualityTier)}.`);
  }
  const requestedTargetCount = validateTargetBudget(tierProfile.maxParticles);
  const vibrance = assertFiniteInRange(config.colorVibrance, 0.8, 1.5, 'colorVibrance');
  const inkFloor = assertFiniteInRange(config.shadowInkFloor, 0, 0.25, 'shadowInkFloor');
  const exposureEV = assertFiniteInRange(config.exposureEV ?? 0, -1, 2, 'exposureEV');
  const backgroundFillBias = assertFiniteInRange(
    config.backgroundFillBias,
    0,
    0.25,
    'backgroundFillBias',
  );

  return {
    aspectRatio,
    minGlyphSize,
    maxGlyphSize,
    spacingFactor,
    maxGlyphAspectRatio: safeAspect,
    requestedTargetCount,
    vibrance,
    inkFloor,
    exposureEV,
    backgroundFillBias,
  };
}
