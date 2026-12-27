# Phase 12B-11 — User Workflow Test Matrix

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-11  
**Primary Evidence:** Full 40-test Playwright E2E log ([e2e-full-log.txt](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/e2e-full-log.txt)), live `dist/` audit ([prod-e2e-audit.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/prod-e2e-audit.json)), unit suite (`57/57` files, `417/417` tests).

---

## B1. Application Startup

| Check | Evidence | Result |
|---|---|---|
| Dev server (`StrictMode`) startup | `phase10QaWorkflow.spec.ts` #2 (`8.0s`) | **PASS** |
| Production `dist/` startup | `prod-e2e-audit.json` (`initialLoadMs: 873 ms`) | **PASS** |
| Fonts loaded (`Numora Inter:600`) | `prod-e2e-audit.json` (`loadedFonts`) | **PASS** |
| Model `/models/facefinder` (`239,632 B`) | `prod-e2e-audit.json` (`status: 200`) | **PASS** |
| SPA deep-link fallback (`/studio/deep-link-check`) | `prod-e2e-audit.json` (`status: 200, hasRoot: true`) | **PASS** |
| Console errors / page errors / failed requests | `prod-e2e-audit.json` (`[] / [] / []`) | **PASS** |
| External network requests | `prod-e2e-audit.json` (`[]`) | **PASS** |

---

## B2. Image Upload & Validation

| Scenario | Coverage | Result |
|---|---|---|
| JPEG, PNG, WebP valid uploads + drag-and-drop | `phase10QaWorkflow.spec.ts` #3, `studio.spec.ts` #37 | **PASS** |
| AVIF / unsupported MIME / extension / spoofed magic bytes / empty file / >25 MB | `imageValidation.ts` strict whitelist (`JPEG`/`PNG`/`WEBP`, `25 MiB`) + `uploadValidation.test.ts` + `phase10QaWorkflow.spec.ts` #3 | **PASS** (AVIF intentionally rejected) |
| Very large & extreme aspect (`32768px` boundary) | `portraitEngine.test.ts`, `phase10QaHardening.test.ts` | **PASS** |
| Portrait, landscape, EXIF orientation | `imagePreprocess.ts` (`imageOrientation: 'from-image'`), `cropMath.test.ts` | **PASS** |
| Transparent / partially transparent PNG | `phase10QaHardening.test.ts`, `phase8RasterExport.spec.ts` | **PASS** |
| Repeated uploads, cancel/remove during decode, recovery after error | `remediation.spec.ts` #35, `workerShutdown.spec.ts` #40, `uploadLifecycle.test.ts` | **PASS** |

---

## B3. Crop & Composition

| Scenario | Coverage | Result |
|---|---|---|
| `Free`, `Square 1:1`, `Portrait 4:5`, `Landscape 16:9` presets | Visually verified in [prod-crop-dialog.png](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/screenshots/prod-crop-dialog.png) + `cropMath.test.ts` | **PASS** |
| `3:4` ratio note | Preserved naturally when source is 3:4 under `Free`; no standalone `3:4` button exists | **DOCUMENTED** |
| Keyboard Arrow move / Shift+Arrow resize + bounds clamp | `remediation.spec.ts` #34 (`2.1s`) | **PASS** |
| Clears stale focus regions & face detections on crop apply | `phase12b6FocusRegions.spec.ts` #6, `phase12b8FaceDetection.spec.ts` #7, CropEditor UI notice | **PASS** |
| Reset crop & repeated preset switching | `phase11DemoSamples.spec.ts` #5, `cropMath.test.ts` | **PASS** |

---

## B4. Character & Typography Controls

| Scenario | Coverage | Result |
|---|---|---|
| `Custom`, `Words`, `Letters A–Z`, `Numbers 0–9` | `phase12b1GlyphToneAndMode.test.ts` (15 tests), P10 `verify-modes-sequence.mjs` | **PASS** |
| Empty, single-char, repeated, spaces, long text, punctuation, Unicode/ZWJ emoji | `phase12b1`, `phase4Renderer.spec.ts` #16 (157-grapheme overflow) & #17 (ZWJ emoji) | **PASS** |
| Self-hosted fonts (`6` families), weights (`400/600/700`), multi-script (Devanagari/Arabic/Latin/Cyrillic/Greek) | `phase7Customization.spec.ts` #24 (`18.9s`) | **PASS** |

---

## B5. Portrait Customization

| Scenario | Coverage | Result |
|---|---|---|
| Quality tiers (`LOW`/`MEDIUM`/`HIGH`/`ULTRA`) | `phase3.spec.ts`, `phase6Performance.spec.ts` #23 | **PASS** |
| Exposure, Vibrance, Shadow Ink Floor, Background color, Background Residual | `ColorSettings.tsx`, `cf04b`/`cf05b`/`phase6f`/`phase12b4` unit + `phase4Renderer.spec.ts` | **PASS** |
| Face detection (`detected`, `no-faces`, `unavailable`, toggle on/off, clear) | `phase12b8FaceDetection.spec.ts` #7 & #8 + live `dist/` audit | **PASS** |
| Manual focus regions (create, edit, prioritize, remove, reset, coexist with face detection) | `phase12b6FocusRegions.spec.ts` #6 + `phase12b8FaceDetection.spec.ts` #7 | **PASS** |
| Seed lock, Live Auto-Update (debounced), JSON config export/import validation | `phase7Customization.spec.ts` #24, `phase10QaWorkflow.spec.ts` #3 | **PASS** |

---

## B6. Portrait Generation

| Scenario | Coverage | Result |
|---|---|---|
| First generation, regeneration, determinism, changed seed/crop/tier/source | `portraitEngine.test.ts`, `phase6Performance.spec.ts` #23, `prod-e2e-audit.json` (`2,419 ms`) | **PASS** |
| Rapid repeated requests, cancellation, worker failure/timeout/invalid output | `analysisWorker.test.ts`, `phase3.spec.ts` #10, `workerShutdown.spec.ts` #39/#40, `phase10QaHardening.test.ts` | **PASS** |
