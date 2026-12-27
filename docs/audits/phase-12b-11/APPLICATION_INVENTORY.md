# Phase 12B-11 — Complete Application Inventory

**Project:** NUMORA — Generative Typography Portrait Studio  
**Root:** `C:\TOOLS\NUMORA`  
**Version:** `0.1.0` (`private: true`, `"type": "module"`)  
**Snapshot:** [integrity-before.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/integrity-before.json) (`335` files) → [integrity-diff.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/integrity-diff.json) (`336` files)

---

## 1. Runtime Architecture Overview

| Layer | Directory / Entry Point | Count / Notes | Status |
|---|---|---|---|
| Entry | `index.html`, `src/main.tsx`, `src/app/App.tsx`, `src/app/app.css`, `src/app/fonts.css` | Single-page React 19.3.1 studio wrapped in `ErrorBoundary` | Active |
| Pages | `src/pages/StudioPage.tsx` (active), `src/pages/LandingPage.tsx` (retained Phase 1 placeholder, unreachable) | Lazy-loads `CropEditor` & `ExportPanel` inside compact `ErrorBoundary` | Active / Note (`DEF-11-04`) |
| State & Context | `src/state/StudioContext.tsx`, `studioReducer.ts`, `studioConfig.ts`, `phase7Config.ts`, `samplePortraits.ts`, `uploadCoordinator.ts` | Pure client-side React Context + Reducer; zero browser storage | Active |
| Hooks | `useStudioContext.ts`, `useStudioSettings.ts`, `useImageUpload.ts`, `usePortraitRenderer.ts`, `useExportWorkflow.ts` | Mediates UI, workers, WebGL2/Canvas2D renderer, animation, and export | Active |
| UI Components | `src/components/{canvas,export,layout,playback,settings,typography,ui,upload}/` | `40` components including new `ui/ErrorBoundary.tsx` | Active |
| Image Engine | `src/engine/image/{colorMath,imageAnalysis,imagePreprocess}.ts` | Decoding, exposure EV, sRGB↔linear, vibrance, chroma-aware alpha, Sobel/DoG | Active |
| Portrait Engine | `src/engine/portrait/` (`16` modules incl. `faceDetection.ts`, `facialDetailField.ts`, `focusRegions.ts`, `portraitGenerator.ts`, `spatialHash.ts`, `occupancyGrid.ts`, `portraitFitCoverage.ts`, `toneAwareAssignment.ts`, `contractB.ts`, `diagnostics.ts`) | Deterministic P1–P10 portrait solver + local Pico cascade | Active |
| Typography Engine | `src/engine/typography/{fontLoader,fontPresets,glyphAtlas,glyphRasterClient,glyphRasterRuntime,typographyPreflight}.ts` | `6` self-hosted OFL fonts, tight-box `inkMass`, off-thread ZWJ/Unicode worker | Active |
| Renderer Engine | `src/engine/renderer/{webglPortraitRenderer,canvas2dFallbackRenderer,canvas2dGlyphMetrics,backgroundResidual,darkGlyphVisibility,contractC,coordinates,gpuInstanceBuffer,shaders,sourceTextureResource,rendererTypes}.ts` | WebGL2 instanced renderer + Canvas2D fallback + CF-04B residual + P4 visibility | Active |
| Animation Engine | `src/engine/animation/` + `styles/` (`6` strategies: sequential, wave, spiral, rain, explosion, default curved assembly) | 6.5 s canonical timeline, Bézier trajectories, speed `0.5×–2×`, scrub/skip | Active |
| Export Engine | `src/engine/export/` (`19` modules: PNG, JPEG, SVG, GIF, WebM, MP4 + memory estimator, capabilities, validator, coordinator, download) | Local-only encoding via `gifenc`, `webm-muxer`, `mp4-muxer`, `OffscreenCanvas`, WebCodecs/MediaRecorder | Active |
| Performance Engine | `src/engine/performance/{adaptiveQuality,framePerformanceMonitor,hardwareProbe}.ts` | Adaptive DPR floor & frame timing telemetry | Active |
| Web Workers | `src/workers/analysis.worker.ts`, `src/workers/glyphRaster.worker.ts` | ES-module Vite workers with cancellation & Transferable ownership | Active |
| Utilities & Types | `src/utils/{cropMath,imageValidation,prng}.ts`, `src/types/{contracts,worker-messages,gifenc.d,index}.ts` | Magic-byte validation, seeded PRNG, Contracts B & C | Active |

---

## 2. Bundled Assets (`public/` → `dist/`)

- **Self-hosted fonts (`public/fonts/`):** `6` SIL OFL-1.1 families (`Inter`, `Lora`, `JetBrains Mono`, `Space Grotesk`, `Noto Sans Devanagari`, `Noto Sans Arabic`), weights `400/600/700`, WOFF2 subsets + all `6` license texts + `LICENSES.md`.
- **Local face-detection model (`public/models/`):** `facefinder` (`239,632 B`, MIT Pico cascade) + `LICENSE-PICO-MIT.txt`.
- **Curated local sample portraits (`public/samples/`):** `artistic-colour.webp` (`79,378 B`), `classic-studio.webp` (`76,010 B`), `dramatic-lighting.webp` (`61,854 B`), `natural-portrait.webp` (`108,698 B`).
- **Trivial artifact:** `public/.gitkeep` copied to `dist/.gitkeep` (`0 B`).

---

## 3. User-Facing Feature Matrix

| Feature | Entry Point | Verification Method | Status |
|---|---|---|---|
| Image upload (JPEG/PNG/WebP ≤25 MB) | `ImageUploader.tsx` / `useImageUpload.ts` | Unit + `phase10QaWorkflow`, `studio`, `remediation` E2E | **PASS** |
| Curated demo sample picker (`4` local WebP) | `SamplePortraitPicker.tsx` | `phase11DemoSamples` E2E + live `dist/` audit | **PASS** |
| Crop & aspect editor (`Free`, `1:1`, `4:5`, `16:9`) | `CropEditor.tsx` (lazy modal) | `cropMath` unit + `remediation` + live screenshot | **PASS** |
| Character source (`Numbers`, `Letters`, `Words`, `Custom`) | `CharacterSourceSelector.tsx` | `phase12b1` unit + `verify-modes-sequence` + E2E | **PASS** |
| Self-hosted fonts & weights (`400/600/700`) | `FontSelector.tsx` | `fontLoader` unit + `phase7Customization` E2E | **PASS** |
| Quality tiers (`LOW`, `MEDIUM`, `HIGH`, `ULTRA`) | `QualitySelector.tsx` | `phase6Performance` + `phase3` E2E | **PASS** |
| Color/Exposure/Vibrance/Shadow Floor/Residual | `ColorSettings.tsx` | `cf04b`/`cf05b`/`phase6f`/`phase12b4` unit + E2E | **PASS** |
| Deterministic seed, Live Auto-Update, JSON Config | `Phase7Controls.tsx` | `phase7Customization` + `phase10QaWorkflow` E2E | **PASS** |
| Local Pico face detection & toggle | `FaceDetectionPanel.tsx` | `phase12b8` unit + E2E + live `dist/` audit | **PASS** |
| Manual focus regions (up to 8, interactive overlay) | `FocusRegionPanel.tsx` | `phase12b6FocusRegions` unit + E2E | **PASS** |
| Live WebGL2 rendering + Canvas2D fallback | `PortraitCanvas.tsx` / `usePortraitRenderer.ts` | `phase4Renderer` + `phase6Performance` E2E | **PASS** |
| 6.5 s glyph assembly animation + 6 styles | `PlaybackControls.tsx`, `TimelineTrack.tsx`, `AnimationStyleSelector.tsx` | `phase5Animation` + `phase9AnimationStyles` E2E + live screenshots | **PASS** |
| 6-format local export (`PNG`, `JPEG`, `SVG`, `GIF`, `WebM`, `MP4`) | `ExportPanel.tsx` (lazy modal) | `phase8*` E2E + `verify-all-6-exports.mjs` | **PASS** |

---

## 4. Unused / Stale / Hygiene Observations

- `src/pages/LandingPage.tsx` — retained Phase 1 foundation placeholder, unreachable from `App.tsx` (intentionally kept, not deleted).
- `debug.log` (`7,440 B`) in repo root — old Chromium ANGLE/DNS runtime log (documented for cleanup).
- Internal milestone copy visible in UI (`"Phase 3 Target Layout Ready"`, `"via Phase 8 encoders"`) — kept to avoid breaking `7` existing E2E assertions; logged as Low (`DEF-11-03`).
- `ErrorBoundary` was missing around `<StudioPage />` and lazy modals — **remediated in Phase 12B-11 (`DEF-11-02`)**.
- Internal session IDs were present in `README.md` — **remediated in Phase 12B-11 (`DEF-11-01`)**.
