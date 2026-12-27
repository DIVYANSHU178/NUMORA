# Phase 12B-9 Initial System Audit

**Project:** NUMORA — Generative Typography Portrait Studio  
**Root:** `C:\TOOLS\NUMORA`  
**Git Status:** Not a Git repository (`Test-Path .git === False`). Integrity tracked via deterministic SHA-256 snapshot ([`data/integrity-before.json`](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-9/data/integrity-before.json), **260 files**).

## 1. Repository Scope Inspected

- `src/app/`, `src/pages/`, `src/components/` (layout, canvas, upload, typography, settings, playback, export, UI primitives).
- `src/engine/image/` (`colorMath.ts`, `imageAnalysis.ts`, `imagePreprocess.ts`).
- `src/engine/portrait/` (`portraitGenerator.ts`, `focusRegions.ts`, `faceDetection.ts`, `pass1AnchorAllocation.ts`, `portraitFitCoverage.ts`, `subjectAnalysis.ts`, `spatialHash.ts`, `occupancyGrid.ts`, `toneAwareAssignment.ts`, `contractB.ts`, `analysisRunner.ts`, `generationCoordinator.ts`).
- `src/engine/renderer/` (`webglPortraitRenderer.ts`, `canvas2dFallbackRenderer.ts`, `canvas2dGlyphMetrics.ts`, `darkGlyphVisibility.ts`, `backgroundResidual.ts`, `shaders.ts`, `contractC.ts`, `coordinates.ts`, `sourceTextureResource.ts`).
- `src/engine/export/` (all 19 modules: PNG, JPEG, SVG, GIF, WebM, MP4, coordinator, memory, validation, resources, capabilities, renderer).
- `src/state/`, `src/hooks/`, `src/utils/`, `src/workers/`, `src/types/`.
- `public/fonts/` (6 OFL-1.1 self-hosted families), `public/models/` (MIT Pico `facefinder`), `public/samples/` (4 curated local WebP samples), `demo/` (5 canonical HDR photographs).
- `tests/unit/` (55 pre-existing files), `tests/e2e/` (23 specs / 40 tests).
- Root configs: `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.node.json`, `vite.config.ts`, `eslint.config.js`, `.oxlintrc.json`, `playwright.config.ts`, `index.html`.

## 2. Code Hygiene & Static Findings

- **`TODO`/`FIXME`/`HACK`/`XXX`/`@ts-ignore`/`@ts-expect-error`/`eslint-disable`/`console.log` in `src/`:** **0** occurrences.
- **`dangerouslySetInnerHTML`/`innerHTML`/`eval`/`new Function` in `src/`:** **0** occurrences.
- **External runtime URLs in `src/`:** **0** (only SVG XML namespace constant `http://www.w3.org/2000/svg` and URL rejection guard in `fontLoader.ts`).
- **Unreferenced source files:**
  - `src/pages/LandingPage.tsx` (unused Phase 1 landing shell; zero bundle impact because Vite only bundles from `App.tsx → StudioPage.tsx`).
  - `src/types/gifenc.d.ts` (TypeScript ambient declaration — intentionally not runtime-imported).
- **Stale flag discovered:** `src/state/studioConfig.ts` hardcoded `exportEngineAvailable: false` even though all 6 Phase 8 export formats are implemented and active.
- **Lint config drift discovered:** Neither `eslint.config.js` nor `.oxlintrc.json` ignored `docs/audits/**` or `.github/**`, causing `npm run lint` (and therefore `npm run verify`) to fail on historical audit scripts (`220` ESLint errors, `15` Oxlint errors).
- **Architecture parity drift discovered:** `exportRenderer.ts` (Canvas2D export branch) and `svgEncoder.ts` (source-textured SVG export branch) omitted Phase 12B-4 `darkGlyphVisibility`, causing dark clothing/shadow glyphs to export darker than live WebGL2/Canvas2D.
