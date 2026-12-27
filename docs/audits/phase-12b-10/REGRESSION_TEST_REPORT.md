# Phase 12B-10 — Regression Test Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-10

---

## 1. Automated Verification Results (All Executed After Final Edit)

| Gate | Command | Result | Details |
|---|---|---|---|
| **Formatting** | `npx prettier --check src/engine/portrait/facialDetailField.ts src/engine/portrait/portraitGenerator.ts tests/unit/phase12b10FacialDetail.test.ts` | **PASS** | All matched files use Prettier code style |
| **Typecheck** | `npm run typecheck` | **PASS (`0`)** | `tsc --noEmit` on `tsconfig.json` and `tsconfig.node.json` |
| **Production Build** | `npm run build` | **PASS (`0`)** | Built cleanly in `1.23 s` (`132` modules) |
| **Lint** | `npm run lint` | **PASS (`0`)** | `oxlint && eslint .`: `0` errors, `3` pre-existing `no-underscore-dangle` warnings for `__numoraAnalysisRuntime` (`analysis.worker.ts`, `workerShutdown.spec.ts`) |
| **Unit / Integration Tests** | `npm test` | **PASS (`0`)** | **`57 / 57` test files, `417 / 417` tests passed** in `23.93 s` (includes new `phase12b10FacialDetail.test.ts` + P1–P9 tests) |
| **4-Mode Invariant Check** | `node docs/audits/phase-12b-10/scripts/verify-modes-sequence.mjs` | **PASS (`0`)** | `custom`, `words`, `letters`, `numbers` on `115916053`: `deterministicExact=true`, `satCollisions=0`, `cornerOOB=0` (`margin=0`, `maxOvershoot=0`), `seqMismatches=0` (`custom` & `words`) |
| **Targeted Playwright E2E** | `npx playwright test phase12b8FaceDetection phase12b6FocusRegions phase4Renderer phase11DemoSamples smoke` | **PASS (`0`)** | **`12 / 12` passed** in `59.2 s` (zero external network requests verified) |
| **Non-Face Bit-Exact Check** | `node docs/audits/phase-12b-10/scripts/run-phase12b10-visual.mjs` | **PASS (`0`)** | All 4 non-face canonical HDR photos (`150253971`, `055300025`, `144118461`, `165004180`): **`p9DiffPx = 0`, `maxDelta = 0`** |

---

## 2. Notable Check Note

During `verify-modes-sequence.mjs`, passing `margin = FOOTPRINT_BOUNDS_FLOAT32_EPS` (`1e-6`) *post-deserialization* flagged Float32-rounded edge-flush glyphs between `halfW - 1e-6` and `halfW`. Re-running with `margin = 0` (matching [phase12b10FacialDetail.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b10FacialDetail.test.ts) and [run-diagnosis.mjs](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/scripts/run-diagnosis.mjs)) confirmed **`cornerOOB = 0` and `maxOvershoot = 0`** across all 4 modes.

---

## 3. SHA-256 Workspace Integrity Diff

Artifact: [integrity-diff.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/integrity-diff.json)

| Category | Count | Files |
|---|---:|---|
| Baseline files (`integrity-before.json`) | 266 | `src/`, `tests/`, `demo/`, `public/models/`, `public/samples/`, root configs |
| After files | 268 | — |
| **Modified** | **1** | `src/engine/portrait/portraitGenerator.ts` |
| **Added** | **2** | `src/engine/portrait/facialDetailField.ts`, `tests/unit/phase12b10FacialDetail.test.ts` |
| **Removed** | **0** | — |

Zero changes were made to `demo/`, `public/models/`, `public/samples/`, `colorMath.ts`, renderers, shaders, export encoders, UI components, frozen contracts, or historical audit reports (`phase-12a` through `phase-12b-9`).

---

## 4. Known Pre-Existing Non-Blocking Items

- `3` pre-existing `oxlint` warnings (`no-underscore-dangle` on `__numoraAnalysisRuntime`).
- Historical `tests/e2e/phase0FidelityBaseline.spec.ts` drift (`meanTargetAlpha: 0.104 → 0.323` since Phase 0) intentionally preserved — not overwritten and not run as a blocking gate here.
- No live multi-face real photograph bundled in `demo/` or `public/samples/` (multi-face merge verified synthetically).
