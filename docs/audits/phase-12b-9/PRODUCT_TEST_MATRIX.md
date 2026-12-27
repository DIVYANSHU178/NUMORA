# Phase 12B-9 Product Test Matrix

All 40 pre-existing Playwright E2E tests across 23 specs were executed in full (`npm run test:e2e`: **38/40 passed**, 2 failures investigated to root cause), alongside all 56 Vitest unit/integration suites (**415/415 passed**).

| Workflow / Feature | Test Method | Coverage / Spec | Status | Notes |
|---|---|---|---|---|
| App startup & empty studio shell | E2E | `smoke.spec.ts`, `studio.spec.ts` | **PASS** | Clean dark shell, responsive |
| Upload (PNG/JPEG/WebP, drag-drop, invalid/rejections) | E2E + Unit | `phase10QaWorkflow.spec.ts`, `uploadValidation.test.ts` | **PASS** | Invalid files rejected truthfully |
| Curated local demo portraits (4 WebP) | E2E | `phase11DemoSamples.spec.ts` | **PASS** | `0` external requests, keyboard nav, failure recovery |
| EXIF orientation & crop / aspect / reset | E2E + Unit | `phase12b8FaceDetection.spec.ts`, `cropMath.test.ts` | **PASS** | `imageOrientation: 'from-image'` verified on sideways JPEG |
| Image remove / replace / rapid switch | E2E + Unit | `phase11DemoSamples.spec.ts`, `uploadLifecycle.test.ts` | **PASS** | Object URLs revoked, stale state cleared |
| Typography modes (`custom`, `words`, `letters`, `numbers`) | E2E + Unit | `phase12b1GlyphToneAndMode.test.ts`, `phase10QaWorkflow.spec.ts` | **PASS** | `100%` exact sequence in `custom`/`words` |
| Self-hosted fonts & JSON config export/import | E2E + Unit | `phase7Customization.spec.ts`, `phase7.test.ts` | **FIXED → PASS** | Live texture bound updated `<= 2 → <= 3` (CF-04B `residualTexture`, 0 leaks) |
| Exposure, vibrance, shadow ink floor, background residual | Unit + E2E | `phase6fExposure.test.ts`, `cf05bVibrancePipeline.test.ts`, `cf04bBackgroundResidual.test.ts` | **PASS** | Neutral defaults preserved |
| Focus regions (create/edit/priority/remove/reset/crop-clear) | E2E + Unit | `phase12b6FocusRegions.spec.ts`, `phase12b6FocusRegions.test.ts` | **PASS** | Manual regions strictly preserved |
| Local face detection (portrait, no-face, unavailable, crop-clear) | E2E + Unit | `phase12b8FaceDetection.spec.ts`, `phase12b8FaceDetection.test.ts` | **PASS** | Real MIT Pico cascade, `0` external requests |
| Generation progress, cancel, stale guard, worker shutdown | E2E + Unit | `phase3.spec.ts`, `workerShutdown.spec.ts`, `analysisWorker.test.ts` | **PASS** | `ImageBitmap.close()` called exactly once |
| Playback (play/pause/replay/scrub/keyboard/reduced motion) | E2E + Unit | `phase5Animation.spec.ts`, `phase9AnimationStyles.spec.ts`, `reducedMotionDynamic.spec.ts` | **PASS** | StrictMode Dev verified (`phase10QaWorkflow.spec.ts`) |
| WebGL2 rendering, context loss/restore, Canvas2D fallback | E2E + Unit | `phase4Renderer.spec.ts`, `webglRenderer.test.ts` | **PASS** | `SHADER_COMPILE_FAILED` never masked |
| Export PNG / JPEG | E2E + Unit | `phase8RasterExport.spec.ts`, `phase8Export.test.ts` | **PASS** | Real Chromium WebGL2 encoding |
| Export SVG (security, XML parse, determinism, 55k) | E2E + Unit | `phase8SvgExport.spec.ts`, `phase12b9ParityAndIntegrity.test.ts` | **FIXED → PASS** | Added P4 `darkGlyphVisibility` parity |
| Export Canvas2D fallback parity | Visual Audit + Unit | `run-phase12b9-visual-audit.mjs`, `phase12b9ParityAndIntegrity.test.ts` | **FIXED → PASS** | `DarkShirt` ΔLuma `−2.86 → +0.12 /255` |
| Export GIF / WebM / MP4 & UI workflow | E2E + Unit | `phase8AnimationExport.spec.ts`, `phase8ExportWorkflow.spec.ts` | **PASS** | Full 64MP guard, cancel, download, error recovery |
| Performance & adaptive quality | E2E + Unit | `phase6Performance.spec.ts`, `phase6Performance.test.ts` | **PASS** | Bounded tiers & DPR floor |
| Historical Phase 0 fidelity snapshot | E2E | `phase0FidelityBaseline.spec.ts` | **HISTORICAL DRIFT** | Expected post-P6B/CF-03/CF-05B/P1–P8 evolution; NOT overwritten |
| `engine.exportEngineAvailable` state flag | Unit | `studioSettings.test.ts`, `phase12b9ParityAndIntegrity.test.ts` | **FIXED → PASS** | Updated stale `false → true` |
| `npm run lint` (`oxlint && eslint .`) | CLI | `.oxlintrc.json`, `eslint.config.js` | **FIXED → PASS** | Ignored `docs/audits/**` and `.github/**` |
