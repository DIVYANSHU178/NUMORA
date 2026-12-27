# Phase 12B-8 Regression & Verification Results

## Summary of Executed Checks

| Command | Result | Details |
|---|---|---|
| `npm test` | **PASS** | **55/55 test files, 412/412 tests passed** (`19.13s`) |
| `npx playwright test tests/e2e/phase12b8FaceDetection.spec.ts` | **PASS** | **2/2 passed** (`9.8s`): real local Pico face detection (`1 Face`), manual focus coexistence, toggle off/on, crop invalidation, real landscape `No Faces`, `0` external requests, distinct `Unavailable` state (`{ exact: true }`) |
| `npx playwright test tests/e2e/phase12b6FocusRegions.spec.ts` | **PASS** | **1/1 passed** (`4.8s`) |
| `npx playwright test tests/e2e/phase3.spec.ts` | **PASS** | **1/1 passed** (`3.6s`) |
| `npx playwright test tests/e2e/phase4bToneAssignment.spec.ts` | **PASS** | **1/1 passed** (`12.9s`) |
| `npx playwright test tests/e2e/smoke.spec.ts` | **PASS** | **1/1 passed** (`387ms`) |
| `npm run typecheck` | **PASS** | `0` errors (`tsconfig.json` + `tsconfig.node.json`) |
| `npm run build` | **PASS** | `vite build` (`1.15s`); `dist/models/facefinder` (`239,632 B`) & `LICENSE-PICO-MIT.txt` (`1,072 B`) present |
| `npx eslint src tests` | **PASS** | `0` errors, `0` warnings |
| `npx oxlint src tests` | **PASS** | `0` errors (`3` pre-existing `__numoraAnalysisRuntime` underscore-dangle warnings in `src/workers/analysis.worker.ts` & `tests/e2e/workerShutdown.spec.ts`) |
| `npx prettier --check src tests` | **PASS** | `All matched files use Prettier code style!` |
| `node docs/audits/portrait-quality/phase-12b-8/scripts/run-phase12b8-benchmark.mjs` | **PASS** | `0` SAT collisions, `0` center OOB, `0` corner OOB, `off == raw: true`, `detOn: true` across all 5 demo photos and all 4 modes |

## Not Executed / Environment Scope

- Full `npm run test:e2e` across every historical E2E spec outside the 5 selected specs above was **not** executed in this phase (only `phase12b8FaceDetection`, `phase12b6FocusRegions`, `phase3`, `phase4bToneAssignment`, and `smoke` were executed).
- Real-world multi-face, steep-profile, heavily occluded, and extreme-dark-lighting photographs were **not** present in the 5-photo `demo/` corpus; multi-face ordering, clamping, fairness, and solver integration were verified synthetically via unit/integration tests (`tests/unit/phase12b8FaceDetection.test.ts`).
- `window.FaceDetector` (native Shape Detection API) is unavailable in Headless Chromium 159 (`hasFaceDetector: false`); its provider wrapper (`createNativeShapeDetectionProvider`) was verified structurally and via mock provider state tests (`unavailable` / `failed` / malformed output), not live OS-native inference.
- Live WebM/MP4 muxed video playback was not re-tested here (export modules and codecs are SHA-256 unchanged).

## Prior Phase (P1–P7) Unit Regression Status

All passed inside the `55/55` (`412/412`) Vitest run:

- **P1 (`phase12b1GlyphToneAndMode.test.ts`):** `15/15` passed
- **P2 (`phase12b2AcceptanceAndSaliency.test.ts`):** `6/6` passed
- **P3 (`phase12b3MultiRoundPass3.test.ts`):** `11/11` passed
- **P4 (`phase12b4DarkGlyphVisibility.test.ts`):** `8/8` passed
- **P5 (`phase12b5Pass1Anchors.test.ts`):** `5/5` passed
- **P6 (`phase12b6FocusRegions.test.ts` + E2E):** `6/6` unit + `1/1` E2E passed
- **P7 (`phase12b7FitCoverage.test.ts`):** `5/5` passed
- **P8 (`phase12b8FaceDetection.test.ts` + E2E):** `8/8` unit + `2/2` E2E passed
