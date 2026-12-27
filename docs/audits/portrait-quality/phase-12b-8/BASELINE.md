# Phase 12B-8 Baseline Record

**Project:** NUMORA — Generative Typography Portrait Studio  
**Root:** `C:\TOOLS\NUMORA`  
**Captured Before Editing:** `2026-12-27` (post-Phase-12B-7 approval)

## Pre-Phase-12B-8 State

- **Snapshot:** [`data/integrity-before.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/data/integrity-before.json) (**250 files**, SHA-256 hashed across `src/`, `tests/`, `demo/`, `package.json`, `tsconfig.json`, `tsconfig.node.json`, `vite.config.ts`).
- **Existing Dependencies (`package.json`):** `gifenc`, `mp4-muxer`, `react`, `react-dom`, `webm-muxer` — zero ML/vision packages installed.
- **Browser Capability Probe (Headless Chromium 159.0.8154.6):**
  - `window.FaceDetector`: **`false`** (unavailable).
  - `OffscreenCanvas`: `true`.
  - `WebAssembly`: `true`.
- **Existing Pre-Phase-12B-8 Verification Baseline (end of Phase 12B-7):**
  - `npm test`: **54/54 files, 404/404 tests passed**.
  - `npm run typecheck`: **0 errors**.
  - `npm run build`: **PASS (`vite build`, 1.06s)**.
  - `npx eslint src tests`: **0 errors, 0 warnings**.
  - `npx oxlint src tests`: **0 errors** (`3` pre-existing `__numoraAnalysisRuntime` underscore-dangle warnings).
  - `npx prettier --check src tests`: **PASS**.
- **Existing Portrait Solver Limitations:**
  - `solvePortraitTargets()` used generic edge/contrast/DoG/saliency maps and optional manual elliptical `focusRegions` (Phase 12B-6).
  - No dedicated face-localization stage existed.
  - `subjectAnalysis.ts` explicitly documented itself as non-semantic structural weighting.
- **Canonical 5-Photo Demo Corpus (`demo/`, unchanged SHA-256):**
  - `IMG_20260915_115916053_HDR.jpg` — 1 human portrait (EXIF-rotated upright `3072×4096`; ground-truth `Face` box in `verified-regions.json`: `x=0.22, y=0.36, w=0.14, h=0.13`).
  - `IMG_20260915_150253971_HDR.jpg` — Landscape (no face).
  - `IMG_20260916_055300025_HDR.jpg` — Sunset / roof / foliage (no face).
  - `IMG_20260916_144118461_HDR.jpg` — Cloudy sky / house / trees (no face).
  - `IMG_20260917_165004180_HDR.jpg` — Blue sky / clouds / buildings / field (no face).
