# Phase 12B-9 Regression Test Report

## Full Commands & Exact Results

| Check | Result | Exact Count / Details |
|---|---|---|
| `npm test` (Vitest) | **PASS** | **56/56 files, 415/415 tests passed** (`18.77 s`) |
| `npm run test:e2e` (pre-remediation baseline, all 23 specs) | **38/40** | 2 failures: `phase7Customization.spec.ts:167` (**FIXED** → PASS) and `phase0FidelityBaseline.spec.ts:534` (**historical drift, preserved**) |
| Post-remediation Playwright E2E sweep (9 specs) | **PASS** | **15/15 passed** (`2.5 m`): `phase12b6FocusRegions` (1), `phase12b8FaceDetection` (2), `phase4Renderer` (6), `phase7Customization` (1), `phase8AnimationExport` (1), `phase8ExportWorkflow` (1), `phase8RasterExport` (1), `phase8SvgExport` (1), `smoke` (1) |
| `npm run typecheck` | **PASS** | `0` errors (`tsconfig.json` + `tsconfig.node.json`) |
| `npm run build` | **PASS** | `vite build` (`1.15 s`) |
| `npm run lint` (`oxlint && eslint .`) | **PASS** | `0` errors (`3` pre-existing `__numoraAnalysisRuntime` Oxlint warnings) |
| `npx prettier --check src tests eslint.config.js .oxlintrc.json` | **PASS** | `All matched files use Prettier code style!` |
| `npm audit --omit=dev` & `npm audit` | **PASS** | `0` prod vulnerabilities, `0` dev vulnerabilities |

## Tests Not Re-Run Post-Edit
- Specs outside the 9-spec post-remediation sweep (`phase0FidelityBaseline`, `phase2WithinGlyph`, `phase3`, `phase4bToneAssignment`, `phase5Animation`, `phase6Performance`, `phase9AnimationStyles`, `phase10QaWorkflow`, `phase11DemoSamples`, `reducedMotionDynamic`, `remediation`, `studio`, `workerShutdown`) were **already executed and passed** during the full 40-test baseline run (`phase0FidelityBaseline` excluded as expected historical drift) and touch no files modified by `DEF-01`..`DEF-05`.
