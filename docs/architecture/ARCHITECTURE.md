# NUMORA — Architecture Overview

This document describes the actual implemented architecture of NUMORA, derived strictly from current source code.

## 1. High-Level Pipeline

```
Image Upload / Local Sample
  → Magic-Byte Validation (imageValidation.ts)
  → EXIF-Safe Crop & Preprocess (imagePreprocess.ts)
  → Analysis Web Worker (analysis.worker.ts)
      • Multi-scale Luminance, Sobel Edges, Local Contrast & DoG (imageAnalysis.ts)
      • Optional Local Pico Face Detection (faceDetection.ts + public/models/facefinder)
      • Hybrid Facial Detail Field (facialDetailField.ts)
      • Deterministic Collision-Free Portrait Solver (portraitGenerator.ts)
      • Contract B Binary Buffer (40 B/target, Transferable)
  → Typography Preflight & Glyph Atlas (typographyPreflight.ts, glyphAtlas.ts, glyphRaster.worker.ts)
  → Live Particle Assembly & Rendering
      • WebGL2 Instanced Renderer (webglPortraitRenderer.ts, Contract C 96 B/instance)
      • Canvas2D Fallback Renderer (canvas2dFallbackRenderer.ts)
      • CF-04B Soft Blurred Background Residual (backgroundResidual.ts)
      • P4 Dark-Neutral Glyph Visibility Lift (darkGlyphVisibility.ts)
  → Local Browser Export (exportCoordinator.ts)
      • PNG · JPEG · SVG · GIF · WebM · MP4
```

## 2. UI & State Management

- **Entry & Shell:** `index.html` → `src/main.tsx` → `src/app/App.tsx` (wrapped in `ErrorBoundary`) → `src/pages/StudioPage.tsx` (lazy-loads `CropEditor` and `ExportPanel` inside compact error boundaries).
- **State:** `src/state/StudioContext.tsx` and `src/state/studioReducer.ts` manage image metadata, crop bounds, typography config, quality tier, seed, focus regions, face detection state, generation status, renderer telemetry, animation state, and export draft settings strictly in memory (`0` `localStorage`, `sessionStorage`, or `indexedDB` persistence).
- **Hooks:** `useStudioContext`, `useStudioSettings`, `useImageUpload`, `usePortraitRenderer`, and `useExportWorkflow` isolate async lifecycle, worker messaging, and resource disposal from presentational components.

## 3. Image Analysis & Portrait Engine

- **Validation & Preprocessing:** `src/utils/imageValidation.ts` enforces strict JPEG/PNG/WebP MIME, extension, magic-byte header signatures, and a 25 MiB cap. `src/engine/image/imagePreprocess.ts` decodes with `imageOrientation: 'from-image'`, applies normalized crop bounds, and applies exposure EV conversion in linear light.
- **Colour Math:** `src/engine/image/colorMath.ts` implements sRGB↔linear conversion, Rec.709 luminance-preserving vibrance (`[0.8, 1.5]`, default `1.1`), and chroma-aware alpha mapping so dark saturated colours remain perceptible over `#07080B`.
- **Face Detection & Hybrid Facial Detail Field:**
  - `src/engine/portrait/faceDetection.ts` runs the vendored MIT Pico cascade (`public/models/facefinder`) locally inside the worker — zero external requests, zero facial recognition/identification.
  - `src/engine/portrait/facialDetailField.ts` computes per-face `p90`-normalized structural detail energy (`0.45 * edgeMagnitude + 0.30 * localContrast + 0.25 * dog`) with 3×3 smoothing and `max` merge for multiple faces. Smooth facial planes stay fuller (`0.88×`) while crisp anatomical features tighten down to `0.72×`. Returns `null` when no active faces exist.
- **Solver (`portraitGenerator.ts`):**
  - Deterministic seeded PRNG (`src/utils/prng.ts`).
  - Pass 1: Structure-tensor-coherence-filtered structural anchors plus high-energy facial ridges.
  - Pass 2: Adaptive mid-tone placement with manual focus (`focusRegions.ts`) isolated from automatic facial detail.
  - Pass 3: Multi-round rotation-aware gap filling prioritizing unoccupied face sub-cells first.
  - Strict collision & boundary safety: `SpatialHashGrid` + SAT narrow-phase collision checking (`spatialHash.ts`) and rotated-footprint bounds containment (`portraitFitCoverage.ts`).
  - Exact reading-order preservation for `custom` and `words` modes; tone-aware ink-mass assignment (`toneAwareAssignment.ts`) for `letters` and `numbers`.

## 4. Typography & Workers

- **Self-Hosted Fonts:** `6` SIL OFL-1.1 WOFF2 font families under `public/fonts/` (`Inter`, `Lora`, `JetBrains Mono`, `Space Grotesk`, `Noto Sans Devanagari`, `Noto Sans Arabic`), weights `400`, `600`, `700`.
- **Glyph Rasterization:** `src/engine/typography/glyphRasterRuntime.ts` measures tight-box `inkMass`; cold ZWJ emoji and mixed Unicode glyphs offload to `src/workers/glyphRaster.worker.ts`.
- **Analysis Worker:** `src/workers/analysis.worker.ts` executes preprocessing, analysis, face detection, and portrait solving off the main thread with request IDs, cooperative yielding, cancellation, and exactly-once `ImageBitmap` closure.

## 5. Animation & Rendering

- **Particle Assembly (`src/engine/animation/`):** Canonical `6.5 s` timeline across `6` styles (default curved assembly, sequential, wave, spiral, digital rain, explosion convergence) with speed `0.5×–2×`, pause/resume, replay, scrubbing, keyboard seeking, and dynamic `prefers-reduced-motion` handling.
- **WebGL2 (`webglPortraitRenderer.ts`):** Instanced GPU rendering using Contract C (`96 B/instance`), source-texture sampling, CF-04B blurred highlight-damped background residual (`0–25%`, default `15%`), P4 dark-neutral glyph visibility lift, and automatic WebGL context-loss recovery.
- **Canvas2D Fallback (`canvas2dFallbackRenderer.ts`):** Activates when WebGL2 is unavailable, using `measureGlyphCanvasDrawMetrics` (`canvas2dGlyphMetrics.ts`) for tight-ink alignment parity and capping animated `fillText` calls at `≤ 2,500` while rendering `100%` at rest.

## 6. Export Architecture (`src/engine/export/`)

All 6 formats render off an isolated surface directly from the completed portrait composition:
- **Static:** `PNG` (lossless, optional transparency), `JPEG` (solid background, quality slider), `SVG` (deterministic `<text>` XML validated by `DOMParser`).
- **Animated (`6.5 s`):** `GIF` (`gifenc`, 256-color PNN quantization), `WebM` (`webm-muxer` + WebCodecs VP9/VP8 or MediaRecorder fallback), `MP4` (`mp4-muxer` + WebCodecs H.264/AVC requiring even dimensions).

## 7. Local-First Privacy Model

- Zero backend servers, zero analytics, zero telemetry, zero remote uploads, zero browser storage APIs.
- Every `fetch()` in `src/` targets either same-origin static assets (`/models/facefinder`, `/samples/*.webp`) or in-memory `blob:` URLs.
