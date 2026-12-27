import type { GenerationConfig, QualityTier } from '../../src/types/contracts';
import { QUALITY_TIER_PROFILES } from '../../src/types/contracts';
import {
  createDefaultGenerationConfig,
  TIER_RECOMMENDED_GLYPH_BOUNDS,
} from '../../src/state/studioConfig';
import type { SubjectRegionBox } from '../../src/engine/diagnostics/portraitFidelity';

/**
 * Phase 0 portrait-fidelity baseline fixture manifest.
 *
 * Test/diagnostic configuration only: nothing here is imported by production code.
 * Samples are the four bundled local WebP fixtures served from `public/samples/`.
 */

export const PHASE0_SCHEMA_VERSION = 1 as const;
export const PHASE0_BASELINE_PATH =
  'tests/fixtures/portrait-fidelity/phase0-baseline.json' as const;
export const PHASE1_SCHEMA_VERSION = 1 as const;
export const PHASE1_BASELINE_PATH =
  'tests/fixtures/portrait-fidelity/phase1-baseline.json' as const;
export const PHASE2_SCHEMA_VERSION = 1 as const;
export const PHASE2_BASELINE_PATH =
  'tests/fixtures/portrait-fidelity/phase2-baseline.json' as const;
export const PHASE0_UPDATE_ENV_VAR = 'UPDATE_PHASE0_FIDELITY_BASELINE' as const;
export const PHASE1_UPDATE_ENV_VAR = 'UPDATE_PHASE1_FIDELITY_BASELINE' as const;
export const PHASE2_UPDATE_ENV_VAR = 'UPDATE_PHASE2_FIDELITY_BASELINE' as const;
export const PHASE3_SCHEMA_VERSION = 1 as const;
export const PHASE3_BASELINE_PATH =
  'tests/fixtures/portrait-fidelity/phase3-baseline.json' as const;
export const PHASE3_UPDATE_ENV_VAR = 'UPDATE_PHASE3_FIDELITY_BASELINE' as const;
export const PHASE4B_SCHEMA_VERSION = 1 as const;
export const PHASE4B_BASELINE_PATH =
  'tests/fixtures/portrait-fidelity/phase4b-baseline.json' as const;
export const PHASE4B_UPDATE_ENV_VAR = 'UPDATE_PHASE4B_FIDELITY_BASELINE' as const;
export const PHASE0_HARNESS_PATH = '/__fidelity_harness__' as const;
export const PHASE0_TEXT = 'DIVYANSHU' as const;
export const PHASE0_SEED = 104_729 as const;
export const PHASE0_GENERATION_ID = 1 as const;
export const PHASE0_FULL_CROP = { x: 0, y: 0, width: 1, height: 1 } as const;
export const PHASE0_TIERS: readonly QualityTier[] = ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'] as const;

export type Phase0SampleId =
  'classic-studio' | 'dramatic-lighting' | 'natural-portrait' | 'artistic-colour';

export interface Phase0SampleDefinition {
  readonly id: Phase0SampleId;
  readonly label: string;
  readonly fileName: string;
  /** Repository-relative path to the bundled WebP fixture. */
  readonly relativePath: string;
  /**
   * Manually selected approximate face/head box in normalized cropped-portrait space.
   * Chosen by visually inspecting the bundled 768x1024 fixtures with a temporary grid
   * overlay; not landmark data, not face-detection output, and not ground truth.
   */
  readonly subjectBox: SubjectRegionBox;
  readonly subjectBoxNote: string;
}

export const PHASE0_SAMPLES: readonly Phase0SampleDefinition[] = [
  {
    id: 'classic-studio',
    label: 'Classic Studio',
    fileName: 'classic-studio.webp',
    relativePath: 'public/samples/classic-studio.webp',
    subjectBox: { id: 'face-classic-studio', x: 0.32, y: 0.15, width: 0.37, height: 0.42 },
    subjectBoxNote:
      'Approximate head/upper-shoulders box manually read from grid overlay; includes hairline/background margin.',
  },
  {
    id: 'dramatic-lighting',
    label: 'Dramatic Lighting',
    fileName: 'dramatic-lighting.webp',
    relativePath: 'public/samples/dramatic-lighting.webp',
    subjectBox: { id: 'face-dramatic-lighting', x: 0.25, y: 0.15, width: 0.43, height: 0.37 },
    subjectBoxNote:
      'Approximate head box manually read from grid overlay; low-key frame, includes rim-lit hair margin.',
  },
  {
    id: 'natural-portrait',
    label: 'Natural Portrait',
    fileName: 'natural-portrait.webp',
    relativePath: 'public/samples/natural-portrait.webp',
    subjectBox: { id: 'face-natural-portrait', x: 0.32, y: 0.22, width: 0.33, height: 0.36 },
    subjectBoxNote:
      'Approximate head box manually read from grid overlay; includes some surrounding background.',
  },
  {
    id: 'artistic-colour',
    label: 'Artistic Colour',
    fileName: 'artistic-colour.webp',
    relativePath: 'public/samples/artistic-colour.webp',
    subjectBox: { id: 'face-artistic-colour', x: 0.31, y: 0.15, width: 0.38, height: 0.42 },
    subjectBoxNote:
      'Approximate head box manually read from grid overlay; includes coloured background margin.',
  },
] as const;

export interface Phase0FidelityCase {
  readonly id: string;
  readonly kind: 'primary' | 'neutral-colour-control';
  readonly sampleId: Phase0SampleId;
  readonly sampleLabel: string;
  readonly sampleFileName: string;
  readonly description: string;
  readonly crop: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly text: string;
  readonly seed: number;
  readonly tier: QualityTier;
  readonly configOverrides: Readonly<Partial<GenerationConfig>>;
  readonly subjectBox: SubjectRegionBox;
}

/** Distinct glyph cell sizes needed by the generated browser glyph atlas cells. */
export const PHASE0_CELL_SIZES_PX: readonly number[] = Array.from(
  new Set(PHASE0_TIERS.map((tier) => QUALITY_TIER_PROFILES[tier].glyphCellSizePx)),
).sort((a, b) => a - b);

/**
 * Deterministic baseline config derived from the production default config and the
 * tier-recommended glyph bounds. `configOverrides` are diagnostic config values (for
 * example neutral-colour control vibrance/toe settings), never production code edits.
 */
export function createPhase0CaseConfig(caseDef: Phase0FidelityCase): GenerationConfig {
  const base = createDefaultGenerationConfig();
  const bounds = TIER_RECOMMENDED_GLYPH_BOUNDS[caseDef.tier];
  return {
    ...base,
    generationId: PHASE0_GENERATION_ID,
    seed: caseDef.seed,
    characterSource: caseDef.text,
    qualityTier: caseDef.tier,
    minGlyphSize: bounds.minGlyphSize,
    maxGlyphSize: bounds.maxGlyphSize,
    ...caseDef.configOverrides,
  };
}

/**
 * 4 bundled samples x 4 quality tiers = 16 primary cases, plus one neutral-colour control
 * (classic-studio, HIGH tier, colorVibrance 1.0, shadowInkFloor 0.0). All cases use the full
 * uncropped normalized frame and the same fixed text/seed/font family.
 */
export function buildPhase0BaselineCases(): readonly Phase0FidelityCase[] {
  const cases: Phase0FidelityCase[] = [];
  for (const sample of PHASE0_SAMPLES) {
    for (const tier of PHASE0_TIERS) {
      cases.push({
        id: `${sample.id}-${tier.toLowerCase()}`,
        kind: 'primary',
        sampleId: sample.id,
        sampleLabel: sample.label,
        sampleFileName: sample.fileName,
        description: `${sample.label} bundled fixture at ${tier} tier (full frame, fixed seed/text).`,
        crop: { ...PHASE0_FULL_CROP },
        text: PHASE0_TEXT,
        seed: PHASE0_SEED,
        tier,
        configOverrides: {},
        subjectBox: sample.subjectBox,
      });
    }
  }
  const classic = PHASE0_SAMPLES.find((sample) => sample.id === 'classic-studio')!;
  cases.push({
    id: 'control-neutral-colour-classic-studio-high',
    kind: 'neutral-colour-control',
    sampleId: classic.id,
    sampleLabel: classic.label,
    sampleFileName: classic.fileName,
    description:
      'Neutral-colour diagnostic control: bundled classic-studio HIGH with colorVibrance=1.0 and shadowInkFloor=0.0 (no production edits).',
    crop: { ...PHASE0_FULL_CROP },
    text: PHASE0_TEXT,
    seed: PHASE0_SEED,
    tier: 'HIGH',
    configOverrides: { colorVibrance: 1.0, shadowInkFloor: 0.0 },
    subjectBox: classic.subjectBox,
  });
  return cases;
}
