# Phase 12B-9 Root-Cause Analysis

## DEF-01 & DEF-02 — P4 `darkGlyphVisibility` Export Parity Drift
- **Root Cause:** When Phase 12B-4 integrated `darkGlyphVisibility` into `PORTRAIT_FRAGMENT_SHADER_SOURCE` (`shaders.ts`) and `canvas2dFallbackRenderer.ts`, the offline Canvas2D export branch (`exportRenderer.ts`) and source-textured SVG branch (`svgEncoder.ts`) were not updated. In both files, the glyph source canvas copy was also gated on `Math.abs(colorVibrance - 1) >= 1e-6`, which would skip the dark-neutral RGB lift at neutral vibrance `1.0`.
- **Impact:** Canvas2D exports darkened shadow clothing (`DarkShirt`: `18.30` vs WebGL2 `21.16` at `15%` residual; `13.23` vs `15.26` at `0%` residual).
- **Correction:** Always create the cached glyph source copy in both exporters, apply `applyVibranceToRgbaInPlace` followed by `applyDarkVisibilityToRgbaInPlace` (leaving the residual canvas untouched), and apply `computeDarkGlyphAlphaLift(glyphLuma, alpha)` per glyph.

## DEF-03 — Broken `npm run lint` / `npm run verify`
- **Root Cause:** Historical standalone audit scripts under `docs/audits/**` and `.github/modernize/**` use ad-hoc browser/Node globals without ESLint/Oxlint ignore entries.
- **Impact:** `npm run lint` exited non-zero (`220` ESLint errors, `15` Oxlint errors) despite `src/` and `tests/` having `0` errors.
- **Correction:** Ignore `docs/audits/**` and `.github/**` in `eslint.config.js` and `.oxlintrc.json` without modifying any historical evidence.

## DEF-04 — Stale `exportEngineAvailable: false`
- **Root Cause:** Phase 2 initialized `exportEngineAvailable: false` before Phase 8 implemented PNG/JPEG/SVG/GIF/WebM/MP4 export; the flag was never flipped.
- **Correction:** Widen type to `boolean` and set `exportEngineAvailable: true` in `studioConfig.ts`, updating `studioSettings.test.ts` and adding a regression check in `phase12b9ParityAndIntegrity.test.ts`.

## DEF-05 — Outdated Live Texture Bound in `phase7Customization.spec.ts`
- **Root Cause:** Audited every `createTexture` / `deleteTexture` call in `webglPortraitRenderer.ts`: zero leaks exist. CF-04B intentionally added a 3rd active GPU texture (`residualTexture`) alongside `atlasTexture` and `sourceTexture`.
- **Correction:** Raise the assertion from `<= 2` to `<= 3` while retaining `created >= 4` and `deleted >= 3`.

## DEF-06 — `phase0FidelityBaseline.spec.ts` Snapshot Drift
- **Root Cause:** Phase 6B alpha reform, CF-03 chroma-aware alpha, CF-05B vibrance fix, and P1–P8 portrait optimizations intentionally moved the pipeline away from Phase 0 (`meanTargetAlpha: 0.104 → 0.323`).
- **Decision:** Keep historical snapshot untouched rather than faking or silently overwriting Phase 0 evidence.
