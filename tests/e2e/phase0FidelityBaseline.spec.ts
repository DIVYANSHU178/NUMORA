import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { format as formatWithPrettier } from 'prettier';
import { build as viteBuild } from 'vite';
import {
  DEFAULT_DIAGNOSTIC_RASTER_LONG_EDGE_PX,
  evaluatePortraitFidelityCase,
  extractDiagnosticGlyphMaskFromCell,
  summarizeGlyphInkMask,
  type DiagnosticGlyphInkMask,
  type GlyphInkMassSummary,
  type PortraitFidelityCaseDiagnostics,
} from '../../src/engine/diagnostics/portraitFidelity';
import { analyzeImagePixels, type ImageAnalysisGrids } from '../../src/engine/image/imageAnalysis';
import { cropAndResizeRgbaBuffer } from '../../src/engine/image/imagePreprocess';
import { decodeContractBToComposition } from '../../src/engine/portrait/contractB';
import { solvePortraitTargets } from '../../src/engine/portrait/portraitGenerator';
import { DEFAULT_PREFLIGHT_FONT_PX } from '../../src/engine/typography/typographyPreflight';
import {
  QUALITY_TIER_PROFILES,
  type GenerationConfig,
  type PortraitComposition,
  type TypographyMetricsPreflight,
} from '../../src/types/contracts';
import {
  buildPhase0BaselineCases,
  createPhase0CaseConfig,
  PHASE0_CELL_SIZES_PX,
  PHASE0_FULL_CROP,
  PHASE0_HARNESS_PATH,
  PHASE0_SAMPLES,
  PHASE0_SEED,
  PHASE0_TEXT,
  PHASE0_TIERS,
  PHASE1_BASELINE_PATH,
  PHASE1_SCHEMA_VERSION,
  PHASE1_UPDATE_ENV_VAR,
  PHASE2_BASELINE_PATH,
  PHASE2_SCHEMA_VERSION,
  PHASE2_UPDATE_ENV_VAR,
  PHASE3_BASELINE_PATH,
  PHASE3_SCHEMA_VERSION,
  PHASE3_UPDATE_ENV_VAR,
  PHASE4B_BASELINE_PATH,
  PHASE4B_SCHEMA_VERSION,
  PHASE4B_UPDATE_ENV_VAR,
  type Phase0FidelityCase,
  type Phase0SampleId,
} from '../fidelity/phase0FixtureManifest';
import type {
  PreparedTypographyHarnessResult,
  SerializedRasterizedGlyphCell,
} from '../fidelity/browserHarness';

const REPO_ROOT = process.cwd();
const PHASE1_UPDATE_MODE = process.env[PHASE1_UPDATE_ENV_VAR] === '1';
const PHASE2_UPDATE_MODE = process.env[PHASE2_UPDATE_ENV_VAR] === '1';
const PHASE4B_UPDATE_MODE = process.env[PHASE4B_UPDATE_ENV_VAR] === '1';
const PHASE3_UPDATE_MODE = process.env[PHASE3_UPDATE_ENV_VAR] === '1';
const BASELINE_ABSOLUTE_PATH = path.resolve(
  REPO_ROOT,
  PHASE1_UPDATE_MODE
    ? PHASE1_BASELINE_PATH
    : PHASE2_UPDATE_MODE
      ? PHASE2_BASELINE_PATH
      : PHASE3_UPDATE_MODE
        ? PHASE3_BASELINE_PATH
        : PHASE4B_BASELINE_PATH,
);
const REPRESENTATIVE_REPEAT_CASE_ID = 'classic-studio-high';
const SNAPSHOT_FLOAT_TOLERANCE = 1e-6;
const MAX_MISMATCH_REPORT = 25;

test.setTimeout(900_000);

interface HarnessGlobalApi {
  version: string;
  decodeWebpToRgbaBase64(
    webpBase64: string,
  ): Promise<{ width: number; height: number; rgbaBase64: string }>;
  prepareTypographyAndGlyphCells(params: {
    text: string;
    fontFamily: string;
    fontWeight: 400 | 600 | 700;
    cellSizesPx: readonly number[];
  }): Promise<PreparedTypographyHarnessResult>;
}

interface PreparedSample {
  readonly definition: (typeof PHASE0_SAMPLES)[number];
  readonly fileName: string;
  readonly webpSha256: string;
  readonly width: number;
  readonly height: number;
  readonly rgbaPixels: Uint8ClampedArray;
  readonly rgbaSha256: string;
}

interface GlyphAtlasSnapshotEntry {
  readonly cellSizePx: number;
  readonly glyphMaskSetSha256: string;
  readonly glyphs: readonly (GlyphInkMassSummary & { readonly alphaSha256: string })[];
}

interface CasePipelineHashes {
  readonly sampleWebpSha256: string;
  readonly decodedRgbaSha256: string;
  readonly preprocessedRgbaSha256: string;
  readonly analysisWidth: number;
  readonly analysisHeight: number;
  readonly analysisGridsSha256: string;
  readonly packedTargetBufferSha256: string;
  readonly packedTargetBufferBytes: number;
  readonly targetCount: number;
  readonly uniqueGraphemes: readonly string[];
}

interface PipelineRun {
  readonly preprocessed: ReturnType<typeof cropAndResizeRgbaBuffer>;
  readonly grids: ImageAnalysisGrids;
  readonly solved: Awaited<ReturnType<typeof solvePortraitTargets>>;
  readonly composition: PortraitComposition;
  readonly hashes: CasePipelineHashes;
  readonly timings: {
    readonly preprocessMs: number;
    readonly analysisMs: number;
    readonly solveMs: number;
  };
}

interface CaseSnapshot {
  readonly id: string;
  readonly kind: Phase0FidelityCase['kind'];
  readonly sampleId: Phase0SampleId;
  readonly sampleLabel: string;
  readonly sampleFileName: string;
  readonly tier: Phase0FidelityCase['tier'];
  readonly description: string;
  readonly crop: Phase0FidelityCase['crop'];
  readonly text: string;
  readonly seed: number;
  readonly config: GenerationConfig;
  readonly configSha256: string;
  readonly fontFamily: string;
  readonly fontWeight: 400 | 600 | 700;
  readonly glyphCellSizePx: number;
  readonly glyphMaskSetSha256: string;
  readonly subjectBox: Phase0FidelityCase['subjectBox'];
  readonly pipelineHashes: CasePipelineHashes;
  readonly generation: {
    readonly requestedTargetCount: number;
    readonly actualTargetCount: number;
    readonly rejectedCandidateCount: number;
    readonly budgetLimitedByCollision: boolean;
    readonly passCounts: readonly number[];
    readonly collisionRejectionCount: number;
    readonly boundaryRejectionCount: number;
    readonly candidateExhaustionCount: number;
  };
  readonly diagnostics: PortraitFidelityCaseDiagnostics;
  readonly repeatPipelineEqual: boolean;
}

interface BaselineSnapshot {
  readonly schemaVersion:
    | typeof PHASE1_SCHEMA_VERSION
    | typeof PHASE2_SCHEMA_VERSION
    | typeof PHASE3_SCHEMA_VERSION
    | typeof PHASE4B_SCHEMA_VERSION;
  readonly phase:
    | 'phase-1-portrait-fidelity-colour-alpha'
    | 'phase-2-portrait-fidelity-within-glyph'
    | 'phase-3-ink-aware-placement'
    | 'phase-4b-tone-aware-assignment';
  readonly producer: string;
  readonly environment: {
    readonly nodeVersion: string;
    readonly platform: string;
    readonly arch: string;
    readonly browserVersion: string;
    readonly browserUserAgent: string;
  };
  readonly parameters: {
    readonly sampleIds: readonly string[];
    readonly tiers: readonly string[];
    readonly text: string;
    readonly seed: number;
    readonly fontFamily: string;
    readonly fontWeight: number;
    readonly preflightFontPx: number;
    readonly diagnosticRasterLongEdgePx: number;
    readonly crop: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
    readonly cellSizesPx: readonly number[];
    readonly representativeRepeatCaseId: string;
    readonly snapshotFloatTolerance: number;
    readonly note: string;
  };
  readonly samples: readonly {
    readonly id: string;
    readonly fileName: string;
    readonly relativePath: string;
    readonly webpSha256: string;
    readonly decodedWidth: number;
    readonly decodedHeight: number;
    readonly decodedRgbaSha256: string;
    readonly subjectBox: Phase0FidelityCase['subjectBox'];
    readonly subjectBoxNote: string;
    readonly crop: Phase0FidelityCase['crop'];
  }[];
  readonly typographyPreflight: {
    readonly fontCheck: boolean;
    readonly loadedFontFaces: readonly string[];
    readonly sha256: string;
    readonly repeatedEqual: boolean;
    readonly value: TypographyMetricsPreflight;
  };
  readonly glyphAtlas: {
    readonly repeatedEqual: boolean;
    readonly cellSizesPx: readonly number[];
    readonly byCellSize: readonly GlyphAtlasSnapshotEntry[];
  };
  readonly determinism: {
    readonly allCasesRepeatedPipelineEqual: boolean;
    readonly repeatedPipelineCaseCount: number;
    readonly representativeCaseId: string;
    readonly representativeFullDiagnosticRepeatEqual: boolean;
    readonly representativeRepeatHashes: {
      readonly first: CasePipelineHashes | null;
      readonly second: CasePipelineHashes | null;
    };
  };
  readonly cases: readonly CaseSnapshot[];
}

interface TimingProfileRow {
  readonly id: string;
  readonly tier: string;
  readonly preprocessMs: number;
  readonly analysisMs: number;
  readonly solveMs: number;
  readonly diagnosticsMs: number;
  readonly repeatPipelineMs: number;
  readonly totalFirstPassMs: number;
  readonly targetCount: number;
}

function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function bytesView(bytes: Uint8Array | Uint8ClampedArray | Float32Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const buffer = Buffer.from(base64, 'base64');
  return new Uint8Array(buffer);
}

function hashAnalysisGrids(grids: ImageAnalysisGrids): string {
  const hash = createHash('sha256');
  hash.update(`phase0-analysis-grids-v1:${grids.width}x${grids.height}\n`);
  const ordered = [
    ['luminance', grids.luminance],
    ['luminanceSmooth', grids.luminanceSmooth],
    ['dog', grids.dog],
    ['edgeMagnitude', grids.edgeMagnitude],
    ['edgeAngle', grids.edgeAngle],
    ['localContrast', grids.localContrast],
    ['saliency', grids.saliency],
    ['alphaMask', grids.alphaMask],
    ['rgbaPixels', grids.rgbaPixels],
  ] as const;
  for (const [name, array] of ordered) {
    hash.update(`${name}:${array.length}:`);
    hash.update(bytesView(array));
  }
  return hash.digest('hex');
}

function hashGlyphMasks(masks: readonly DiagnosticGlyphInkMask[]): string {
  const hash = createHash('sha256');
  hash.update(`phase0-glyph-mask-set-v1:${masks.length}\n`);
  for (const mask of masks) {
    hash.update(`${mask.char}:${mask.width}x${mask.height}:`);
    hash.update(bytesView(mask.alpha));
  }
  return hash.digest('hex');
}

function buildGlyphAtlas(prepared: PreparedTypographyHarnessResult): {
  readonly masksByCellSize: ReadonlyMap<number, DiagnosticGlyphInkMask[]>;
  readonly snapshotEntries: GlyphAtlasSnapshotEntry[];
} {
  const masksByCellSize = new Map<number, DiagnosticGlyphInkMask[]>();
  const snapshotEntries: GlyphAtlasSnapshotEntry[] = [];
  for (const cellSizePx of prepared.cellSizesPx) {
    const serializedCells = prepared.glyphCellsBySize[String(cellSizePx)];
    expect(serializedCells, `glyph cells for cellSizePx=${cellSizePx}`).toBeDefined();
    const cells = serializedCells as readonly SerializedRasterizedGlyphCell[];
    expect(cells.map((cell) => cell.char)).toEqual(prepared.preflight.uniqueGraphemes);
    const masks = cells.map((cell) => {
      const cellMaskAlpha = decodeBase64ToUint8Array(cell.maskAlphaBase64);
      expect(cellMaskAlpha.length).toBe(cell.width * cell.height);
      return extractDiagnosticGlyphMaskFromCell({
        char: cell.char,
        cellMaskAlpha,
        cellWidth: cell.width,
        cellHeight: cell.height,
        inkMinX: cell.inkMinX,
        inkMinY: cell.inkMinY,
        inkWidth: cell.inkWidth,
        inkHeight: cell.inkHeight,
      });
    });
    masksByCellSize.set(cellSizePx, masks);
    snapshotEntries.push({
      cellSizePx,
      glyphMaskSetSha256: hashGlyphMasks(masks),
      glyphs: masks.map((mask) => {
        const summary = summarizeGlyphInkMask(mask);
        return {
          char: summary.char,
          width: summary.width,
          height: summary.height,
          aspectRatio: summary.aspectRatio,
          meanInkAlpha: summary.meanInkAlpha,
          normalizedAlphaSum: summary.normalizedAlphaSum,
          glyphInkMass: summary.glyphInkMass,
          alphaSha256: sha256(bytesView(mask.alpha)),
        };
      }),
    });
  }
  return { masksByCellSize, snapshotEntries };
}

function extractBundleCode(result: unknown): string {
  const outputs = (Array.isArray(result) ? result : [result]) as {
    output?: { type?: string; code?: string }[];
  }[];
  let code = '';
  for (const output of outputs) {
    for (const item of output.output ?? []) {
      if (item.type === 'chunk' && typeof item.code === 'string') {
        code += item.code;
      }
    }
  }
  if (code.length === 0) {
    throw new Error('Vite programmatic harness build did not produce a JavaScript chunk.');
  }
  return code;
}

async function runPipeline(
  caseDef: Phase0FidelityCase,
  sample: PreparedSample,
  preflight: TypographyMetricsPreflight,
  config: GenerationConfig,
): Promise<PipelineRun> {
  const tierProfile = QUALITY_TIER_PROFILES[caseDef.tier];
  const tPreStart = performance.now();
  const preprocessed = cropAndResizeRgbaBuffer(
    sample.rgbaPixels,
    sample.width,
    sample.height,
    caseDef.crop,
    tierProfile.analysisMaxEdgePx,
  );
  const tPreEnd = performance.now();
  const { grids } = await analyzeImagePixels(
    preprocessed.rgbaPixels,
    preprocessed.width,
    preprocessed.height,
    {
      backgroundColor: config.backgroundColor,
      subjectFocusBias: config.subjectFocusBias,
    },
  );
  const tAnalysisEnd = performance.now();
  const solved = await solvePortraitTargets(grids, preprocessed.aspectRatio, config, preflight, {});
  const tSolveEnd = performance.now();
  const composition = decodeContractBToComposition({
    generationId: config.generationId,
    seed: config.seed,
    aspectRatio: solved.aspectRatio,
    widthNorm: solved.widthNorm,
    heightNorm: solved.heightNorm,
    uniqueGraphemes: solved.uniqueGraphemes,
    targetCount: solved.targetCount,
    packedTargetsBuffer: solved.packedTargetsBuffer,
  });

  const preprocessedHash = createHash('sha256');
  preprocessedHash.update(`phase0-preprocessed-v1:${preprocessed.width}x${preprocessed.height}\n`);
  preprocessedHash.update(bytesView(preprocessed.rgbaPixels));
  const hashes: CasePipelineHashes = {
    sampleWebpSha256: sample.webpSha256,
    decodedRgbaSha256: sample.rgbaSha256,
    preprocessedRgbaSha256: preprocessedHash.digest('hex'),
    analysisWidth: grids.width,
    analysisHeight: grids.height,
    analysisGridsSha256: hashAnalysisGrids(grids),
    packedTargetBufferSha256: sha256(new Uint8Array(solved.packedTargetsBuffer)),
    packedTargetBufferBytes: solved.packedTargetsBuffer.byteLength,
    targetCount: solved.targetCount,
    uniqueGraphemes: [...composition.uniqueGraphemes],
  };

  return {
    preprocessed,
    grids,
    solved,
    composition,
    hashes,
    timings: {
      preprocessMs: tPreEnd - tPreStart,
      analysisMs: tAnalysisEnd - tPreEnd,
      solveMs: tSolveEnd - tAnalysisEnd,
    },
  };
}

function evaluateCaseDiagnostics(params: {
  readonly caseDef: Phase0FidelityCase;
  readonly config: GenerationConfig;
  readonly run: PipelineRun;
  readonly glyphMasks: readonly DiagnosticGlyphInkMask[];
  readonly maxGlyphAspectRatio: number;
}): PortraitFidelityCaseDiagnostics {
  const { caseDef, config, run, glyphMasks, maxGlyphAspectRatio } = params;
  return evaluatePortraitFidelityCase({
    composition: run.composition,
    source: run.grids,
    glyphMasks,
    requestedTargetCount: run.solved.stats.requestedTargetCount,
    maxGlyphAspectRatio,
    spacingFactor: config.spacingFactor,
    minGlyphSize: config.minGlyphSize,
    maxGlyphSize: config.maxGlyphSize,
    backgroundColor: config.backgroundColor,
    subjectBoxes: [caseDef.subjectBox],
    rasterLongEdgePx: DEFAULT_DIAGNOSTIC_RASTER_LONG_EDGE_PX,
    sourceTextured: true,
  });
}

function compareSnapshotValues(
  actual: unknown,
  expected: unknown,
  valuePath: string,
  mismatches: string[],
): void {
  if (mismatches.length >= MAX_MISMATCH_REPORT) {
    return;
  }
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      mismatches.push(
        `${valuePath}: expected finite number ${expected}, received ${String(actual)}`,
      );
      return;
    }
    const tolerance = SNAPSHOT_FLOAT_TOLERANCE * Math.max(1, Math.abs(expected));
    if (Math.abs(actual - expected) > tolerance) {
      mismatches.push(
        `${valuePath}: expected ${expected}, received ${actual} (delta ${actual - expected}, tolerance ${tolerance})`,
      );
    }
    return;
  }
  if (expected === null || typeof expected !== 'object') {
    if (actual !== expected) {
      mismatches.push(`${valuePath}: expected ${String(expected)}, received ${String(actual)}`);
    }
    return;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      mismatches.push(
        `${valuePath}: expected array of length ${expected.length}, received non-array`,
      );
      return;
    }
    if (actual.length !== expected.length) {
      mismatches.push(
        `${valuePath}: expected array length ${expected.length}, received ${actual.length}`,
      );
      return;
    }
    for (let i = 0; i < expected.length; i += 1) {
      compareSnapshotValues(actual[i], expected[i], `${valuePath}[${i}]`, mismatches);
      if (mismatches.length >= MAX_MISMATCH_REPORT) return;
    }
    return;
  }
  if (actual === null || typeof actual !== 'object') {
    mismatches.push(`${valuePath}: expected object, received ${String(actual)}`);
    return;
  }
  const actualRecord = actual as Record<string, unknown>;
  const expectedRecord = expected as Record<string, unknown>;
  const actualKeys = Object.keys(actualRecord).sort();
  const expectedKeys = Object.keys(expectedRecord).sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    mismatches.push(
      `${valuePath}: key mismatch; expected [${expectedKeys.join(', ')}], received [${actualKeys.join(', ')}]`,
    );
    return;
  }
  for (const key of expectedKeys) {
    compareSnapshotValues(
      actualRecord[key],
      expectedRecord[key],
      `${valuePath}.${key}`,
      mismatches,
    );
    if (mismatches.length >= MAX_MISMATCH_REPORT) return;
  }
}

test('Deterministic portrait fidelity baseline across 16 tier/sample cases + neutral control', async ({
  page,
}) => {
  const requestUrls: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('request', (request) => requestUrls.push(request.url()));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.route(`**${PHASE0_HARNESS_PATH}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><head><meta charset="utf-8"><title>Phase 0 Fidelity Harness</title></head><body></body></html>',
    }),
  );

  // 1. Programmatic Vite library build of the isolated browser harness entry (write: false).
  const harnessBuild = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      lib: {
        entry: path.resolve(REPO_ROOT, 'tests/fidelity/browserHarness.ts'),
        formats: ['iife'],
        name: 'NumoraFidelityHarness',
        fileName: () => 'phase0-fidelity-harness.js',
      },
    },
  });
  const harnessBundleCode = extractBundleCode(harnessBuild);
  expect(harnessBundleCode.length).toBeGreaterThan(1000);

  await page.goto(`http://127.0.0.1:4173${PHASE0_HARNESS_PATH}`);
  await page.addScriptTag({ content: harnessBundleCode });
  const harnessVersion = await page.evaluate(
    () =>
      (globalThis as unknown as { NumoraPhase0FidelityHarness?: { version?: string } })
        .NumoraPhase0FidelityHarness?.version ?? null,
  );
  expect(harnessVersion).toBe('phase0-fidelity-harness-v1');

  // 2. Decode all bundled WebP fixtures inside Chromium (native decoder), no app boot.
  const sampleFileInputs = PHASE0_SAMPLES.map((sample) => {
    const absolutePath = path.resolve(REPO_ROOT, sample.relativePath);
    const webpBytes = fs.readFileSync(absolutePath);
    return {
      id: sample.id,
      relativePath: sample.relativePath,
      webpBytes,
      webpBase64: webpBytes.toString('base64'),
      webpSha256: sha256(webpBytes),
    };
  });

  const decoded = await page.evaluate(async (inputs) => {
    const api = (globalThis as unknown as { NumoraPhase0FidelityHarness?: HarnessGlobalApi })
      .NumoraPhase0FidelityHarness;
    if (!api) throw new Error('Phase 0 browser harness is not installed.');
    const results: { id: string; width: number; height: number; rgbaBase64: string }[] = [];
    for (const input of inputs) {
      const res = await api.decodeWebpToRgbaBase64(input.webpBase64);
      results.push({ id: input.id, ...res });
    }
    return results;
  }, sampleFileInputs);

  const preparedSamples = new Map<Phase0SampleId, PreparedSample>();
  for (const sample of PHASE0_SAMPLES) {
    const fileInput = sampleFileInputs.find((input) => input.id === sample.id)!;
    const decodedSample = decoded.find((entry) => entry.id === sample.id)!;
    expect(decodedSample.width).toBe(768);
    expect(decodedSample.height).toBe(1024);
    const rgbaBytes = Buffer.from(decodedSample.rgbaBase64, 'base64');
    expect(rgbaBytes.length).toBe(decodedSample.width * decodedSample.height * 4);
    const rgbaPixels = new Uint8ClampedArray(rgbaBytes);
    preparedSamples.set(sample.id, {
      definition: sample,
      fileName: sample.fileName,
      webpSha256: fileInput.webpSha256,
      width: decodedSample.width,
      height: decodedSample.height,
      rgbaPixels,
      rgbaSha256: sha256(rgbaBytes),
    });
  }

  // 3. Run production main-thread typography preflight + glyph cell rasterization twice.
  const defaultCase = buildPhase0BaselineCases()[0]!;
  const defaultConfig = createPhase0CaseConfig(defaultCase);
  const harnessParams = {
    text: PHASE0_TEXT,
    fontFamily: defaultConfig.fontFamily,
    fontWeight: defaultConfig.fontWeight,
    cellSizesPx: PHASE0_CELL_SIZES_PX,
  };
  const preparedTypographyFirst = await page.evaluate(async (params) => {
    const api = (globalThis as unknown as { NumoraPhase0FidelityHarness?: HarnessGlobalApi })
      .NumoraPhase0FidelityHarness;
    if (!api) throw new Error('Phase 0 browser harness is not installed.');
    return api.prepareTypographyAndGlyphCells(params);
  }, harnessParams);
  const preparedTypographySecond = await page.evaluate(async (params) => {
    const api = (globalThis as unknown as { NumoraPhase0FidelityHarness?: HarnessGlobalApi })
      .NumoraPhase0FidelityHarness;
    if (!api) throw new Error('Phase 0 browser harness is not installed.');
    return api.prepareTypographyAndGlyphCells(params);
  }, harnessParams);

  expect(preparedTypographyFirst.fontCheck).toBe(true);
  expect(preparedTypographyFirst.loadedFontFaces.length).toBeGreaterThan(0);
  expect(preparedTypographyFirst.preflight.fontFamily).toBe(defaultConfig.fontFamily);
  expect(preparedTypographyFirst.preflight.fontWeight).toBe(defaultConfig.fontWeight);
  expect(preparedTypographyFirst.preflight.uniqueGraphemes).toEqual(Array.from(PHASE0_TEXT));
  expect(preparedTypographyFirst.preflight.visibleSequence).toEqual(Array.from(PHASE0_TEXT));
  expect(preparedTypographyFirst.preflight.unsupportedGraphemes).toEqual([]);
  expect(preparedTypographyFirst.preflight.measurementFontPx).toBe(DEFAULT_PREFLIGHT_FONT_PX);
  expect(preparedTypographyFirst.cellSizesPx).toEqual(PHASE0_CELL_SIZES_PX);

  const preflightFirstJson = JSON.stringify(preparedTypographyFirst.preflight);
  const preflightSecondJson = JSON.stringify(preparedTypographySecond.preflight);
  const preflightRepeatedEqual =
    preflightFirstJson === preflightSecondJson &&
    JSON.stringify(preparedTypographyFirst.loadedFontFaces) ===
      JSON.stringify(preparedTypographySecond.loadedFontFaces) &&
    preparedTypographyFirst.fontCheck === preparedTypographySecond.fontCheck;
  expect(preflightRepeatedEqual).toBe(true);

  const glyphAtlasFirst = buildGlyphAtlas(preparedTypographyFirst);
  const glyphAtlasSecond = buildGlyphAtlas(preparedTypographySecond);
  const glyphAtlasRepeatedEqual =
    JSON.stringify(glyphAtlasFirst.snapshotEntries) ===
      JSON.stringify(glyphAtlasSecond.snapshotEntries) &&
    JSON.stringify(preparedTypographyFirst.glyphCellsBySize) ===
      JSON.stringify(preparedTypographySecond.glyphCellsBySize);
  expect(glyphAtlasRepeatedEqual).toBe(true);

  const preflight = preparedTypographyFirst.preflight;
  const cases = buildPhase0BaselineCases();
  expect(cases).toHaveLength(17);
  expect(cases.filter((caseDef) => caseDef.kind === 'primary')).toHaveLength(16);
  expect(cases.filter((caseDef) => caseDef.kind === 'neutral-colour-control')).toHaveLength(1);
  expect(cases.map((caseDef) => caseDef.id)).toContain(REPRESENTATIVE_REPEAT_CASE_ID);

  // 4. Run every case through first pass + repeated deterministic pipeline pass.
  const caseSnapshots: CaseSnapshot[] = [];
  const timingRows: TimingProfileRow[] = [];
  let allCasesRepeatedPipelineEqual = true;
  let representativeFullDiagnosticRepeatEqual = false;
  let representativeRepeatHashes: BaselineSnapshot['determinism']['representativeRepeatHashes'] = {
    first: null,
    second: null,
  };

  for (const caseDef of cases) {
    const sample = preparedSamples.get(caseDef.sampleId)!;
    const config = createPhase0CaseConfig(caseDef);
    const tierProfile = QUALITY_TIER_PROFILES[caseDef.tier];
    const glyphMasks = glyphAtlasFirst.masksByCellSize.get(tierProfile.glyphCellSizePx);
    expect(glyphMasks, `glyph masks for cell size ${tierProfile.glyphCellSizePx}`).toBeDefined();
    if (!glyphMasks) throw new Error('Missing glyph masks.');
    const glyphAtlasSnapshot = glyphAtlasFirst.snapshotEntries.find(
      (entry) => entry.cellSizePx === tierProfile.glyphCellSizePx,
    )!;

    const tFirstStart = performance.now();
    const first = await runPipeline(caseDef, sample, preflight, config);
    const tDiagStart = performance.now();
    const diagnostics = evaluateCaseDiagnostics({
      caseDef,
      config,
      run: first,
      glyphMasks,
      maxGlyphAspectRatio: preflight.maxGlyphAspectRatio,
    });
    const tDiagEnd = performance.now();
    const tFirstEnd = performance.now();

    const tRepeatStart = performance.now();
    const repeat = await runPipeline(caseDef, sample, preflight, config);
    const tRepeatEnd = performance.now();

    const repeatEqual = JSON.stringify(first.hashes) === JSON.stringify(repeat.hashes);
    if (!repeatEqual) {
      allCasesRepeatedPipelineEqual = false;
    }

    if (caseDef.id === REPRESENTATIVE_REPEAT_CASE_ID) {
      const repeatDiagnostics = evaluateCaseDiagnostics({
        caseDef,
        config,
        run: repeat,
        glyphMasks: glyphAtlasFirst.masksByCellSize.get(tierProfile.glyphCellSizePx)!,
        maxGlyphAspectRatio: preflight.maxGlyphAspectRatio,
      });
      representativeFullDiagnosticRepeatEqual =
        JSON.stringify(repeatDiagnostics) === JSON.stringify(diagnostics);
      representativeRepeatHashes = { first: first.hashes, second: repeat.hashes };
    }

    caseSnapshots.push({
      id: caseDef.id,
      kind: caseDef.kind,
      sampleId: caseDef.sampleId,
      sampleLabel: caseDef.sampleLabel,
      sampleFileName: caseDef.sampleFileName,
      tier: caseDef.tier,
      description: caseDef.description,
      crop: caseDef.crop,
      text: caseDef.text,
      seed: caseDef.seed,
      config,
      configSha256: sha256(JSON.stringify(config)),
      fontFamily: config.fontFamily,
      fontWeight: config.fontWeight,
      glyphCellSizePx: tierProfile.glyphCellSizePx,
      glyphMaskSetSha256: glyphAtlasSnapshot.glyphMaskSetSha256,
      subjectBox: caseDef.subjectBox,
      pipelineHashes: first.hashes,
      generation: {
        requestedTargetCount: first.solved.stats.requestedTargetCount,
        actualTargetCount: first.solved.stats.actualTargetCount,
        rejectedCandidateCount: first.solved.stats.rejectedCandidateCount,
        budgetLimitedByCollision: first.solved.stats.budgetLimitedByCollision,
        passCounts: [...first.solved.stats.passCounts],
        collisionRejectionCount: first.solved.stats.collisionRejectionCount,
        boundaryRejectionCount: first.solved.stats.boundaryRejectionCount,
        candidateExhaustionCount: first.solved.stats.candidateExhaustionCount,
      },
      diagnostics,
      repeatPipelineEqual: repeatEqual,
    });

    timingRows.push({
      id: caseDef.id,
      tier: caseDef.tier,
      preprocessMs: roundMs(first.timings.preprocessMs),
      analysisMs: roundMs(first.timings.analysisMs),
      solveMs: roundMs(first.timings.solveMs),
      diagnosticsMs: roundMs(tDiagEnd - tDiagStart),
      repeatPipelineMs: roundMs(tRepeatEnd - tRepeatStart),
      totalFirstPassMs: roundMs(tFirstEnd - tFirstStart),
      targetCount: first.solved.targetCount,
    });
  }

  expect(allCasesRepeatedPipelineEqual).toBe(true);
  expect(caseSnapshots.every((entry) => entry.repeatPipelineEqual)).toBe(true);
  expect(representativeFullDiagnosticRepeatEqual).toBe(true);
  expect(representativeRepeatHashes.first).toEqual(representativeRepeatHashes.second);

  // 5. Network / console hygiene verification.
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  const allowedRequestPattern =
    /^http:\/\/127\.0\.0\.1:4173\/(?:__fidelity_harness__|fonts\/[A-Za-z0-9._-]+\.woff2)$/;
  const disallowedRequests = requestUrls.filter((url) => !allowedRequestPattern.test(url));
  expect(disallowedRequests).toEqual([]);
  expect(requestUrls.some((url) => url.includes('/fonts/'))).toBe(true);

  // 6. Assemble deterministic snapshot (no timestamps or generated IDs).
  const browserVersion = page.context().browser()?.version() ?? 'unknown';
  const browserUserAgent = await page.evaluate(() => navigator.userAgent);
  const snapshot: BaselineSnapshot = {
    schemaVersion:
      PHASE4B_UPDATE_MODE || (!PHASE1_UPDATE_MODE && !PHASE2_UPDATE_MODE && !PHASE3_UPDATE_MODE)
        ? PHASE4B_SCHEMA_VERSION
        : PHASE3_UPDATE_MODE
          ? PHASE3_SCHEMA_VERSION
          : PHASE2_UPDATE_MODE
            ? PHASE2_SCHEMA_VERSION
            : PHASE1_SCHEMA_VERSION,
    phase:
      PHASE4B_UPDATE_MODE || (!PHASE1_UPDATE_MODE && !PHASE2_UPDATE_MODE && !PHASE3_UPDATE_MODE)
        ? 'phase-4b-tone-aware-assignment'
        : PHASE3_UPDATE_MODE
          ? 'phase-3-ink-aware-placement'
          : PHASE2_UPDATE_MODE
            ? 'phase-2-portrait-fidelity-within-glyph'
            : 'phase-1-portrait-fidelity-colour-alpha',
    producer: 'tests/e2e/phase0FidelityBaseline.spec.ts',
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      browserVersion,
      browserUserAgent,
    },
    parameters: {
      sampleIds: PHASE0_SAMPLES.map((sample) => sample.id),
      tiers: [...PHASE0_TIERS],
      text: PHASE0_TEXT,
      seed: PHASE0_SEED,
      fontFamily: defaultConfig.fontFamily,
      fontWeight: defaultConfig.fontWeight,
      preflightFontPx: DEFAULT_PREFLIGHT_FONT_PX,
      diagnosticRasterLongEdgePx: DEFAULT_DIAGNOSTIC_RASTER_LONG_EDGE_PX,
      crop: { ...PHASE0_FULL_CROP },
      cellSizesPx: [...PHASE0_CELL_SIZES_PX],
      representativeRepeatCaseId: REPRESENTATIVE_REPEAT_CASE_ID,
      snapshotFloatTolerance: SNAPSHOT_FLOAT_TOLERANCE,
      note: 'Environment-pinned CPU diagnostic baseline: decoded WebP pixels, Canvas 2D raster glyph masks and font measurements can vary by browser/build/OS. Target generation and numeric diagnostics are deterministic for pinned inputs.',
    },
    samples: PHASE0_SAMPLES.map((sample) => {
      const prepared = preparedSamples.get(sample.id)!;
      return {
        id: sample.id,
        fileName: sample.fileName,
        relativePath: sample.relativePath,
        webpSha256: prepared.webpSha256,
        decodedWidth: prepared.width,
        decodedHeight: prepared.height,
        decodedRgbaSha256: prepared.rgbaSha256,
        subjectBox: sample.subjectBox,
        subjectBoxNote: sample.subjectBoxNote,
        crop: { ...PHASE0_FULL_CROP },
      };
    }),
    typographyPreflight: {
      fontCheck: preparedTypographyFirst.fontCheck,
      loadedFontFaces: [...preparedTypographyFirst.loadedFontFaces],
      sha256: sha256(preflightFirstJson),
      repeatedEqual: preflightRepeatedEqual,
      value: preflight,
    },
    glyphAtlas: {
      repeatedEqual: glyphAtlasRepeatedEqual,
      cellSizesPx: [...PHASE0_CELL_SIZES_PX],
      byCellSize: glyphAtlasFirst.snapshotEntries,
    },
    determinism: {
      allCasesRepeatedPipelineEqual,
      repeatedPipelineCaseCount: caseSnapshots.length,
      representativeCaseId: REPRESENTATIVE_REPEAT_CASE_ID,
      representativeFullDiagnosticRepeatEqual,
      representativeRepeatHashes,
    },
    cases: caseSnapshots,
  };

  const updateMode =
    PHASE4B_UPDATE_MODE ||
    process.env[PHASE3_UPDATE_ENV_VAR] === '1' ||
    PHASE2_UPDATE_MODE ||
    PHASE1_UPDATE_MODE;
  if (updateMode) {
    fs.mkdirSync(path.dirname(BASELINE_ABSOLUTE_PATH), { recursive: true });
    const formattedSnapshot = await formatWithPrettier(JSON.stringify(snapshot), {
      parser: 'json',
      filepath: BASELINE_ABSOLUTE_PATH,
    });
    fs.writeFileSync(BASELINE_ABSOLUTE_PATH, formattedSnapshot, 'utf8');
    expect(fs.existsSync(BASELINE_ABSOLUTE_PATH)).toBe(true);
  } else {
    expect(
      fs.existsSync(BASELINE_ABSOLUTE_PATH),
      PHASE4B_UPDATE_MODE
        ? `Missing baseline snapshot ${PHASE4B_BASELINE_PATH}; regenerate explicitly with ${PHASE4B_UPDATE_ENV_VAR}=1.`
        : PHASE3_UPDATE_MODE
          ? `Missing baseline snapshot ${PHASE3_BASELINE_PATH}; regenerate explicitly with ${PHASE3_UPDATE_ENV_VAR}=1.`
          : PHASE2_UPDATE_MODE
            ? `Missing baseline snapshot ${PHASE2_BASELINE_PATH}; regenerate explicitly with ${PHASE2_UPDATE_ENV_VAR}=1.`
            : `Missing baseline snapshot ${PHASE1_BASELINE_PATH}; regenerate explicitly with ${PHASE1_UPDATE_ENV_VAR}=1.`,
    ).toBe(true);
    const expected = JSON.parse(
      fs.readFileSync(BASELINE_ABSOLUTE_PATH, 'utf8'),
    ) as BaselineSnapshot;
    const mismatches: string[] = [];
    compareSnapshotValues(snapshot, expected, 'snapshot', mismatches);
    expect(
      mismatches,
      `Phase 0 fidelity baseline drift detected (${mismatches.length} mismatch(es)):\n${mismatches.join('\n')}`,
    ).toEqual([]);
  }

  // Timing output is intentionally excluded from the snapshot; report uses measured run values.
  console.log(
    `PHASE0_TIMING_PROFILE_JSON:${JSON.stringify({
      environment: snapshot.environment,
      rows: timingRows,
    })}`,
  );
});
