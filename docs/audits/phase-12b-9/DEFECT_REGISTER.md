# Phase 12B-9 Defect Register

| ID | Severity | Area | File(s) | Observed Defect | Status |
|---|---|---|---|---|---|
| **DEF-01** | **High** | Export / Parity | `src/engine/export/exportRenderer.ts` | Canvas2D export branch skipped P4 `applyDarkVisibilityToRgbaInPlace` and `computeDarkGlyphAlphaLift`, rendering `DarkShirt` `−2.86` luma/255 darker than WebGL2 | **FIXED & VERIFIED** |
| **DEF-02** | **High** | Export / Parity | `src/engine/export/svgEncoder.ts` | Source-textured SVG export skipped P4 `darkGlyphVisibility` and coupled residual separation to `vibrance !== 1` | **FIXED & VERIFIED** |
| **DEF-03** | **Medium** | Tooling / CI | `eslint.config.js`, `.oxlintrc.json` | `npm run lint` (and `npm run verify`) failed on `docs/audits/**` and `.github/**` | **FIXED & VERIFIED** |
| **DEF-04** | **Medium** | State Contract | `src/state/studioConfig.ts`, `tests/unit/studioSettings.test.ts` | `engine.exportEngineAvailable` hardcoded `false` despite live 6-format export engine | **FIXED & VERIFIED** |
| **DEF-05** | **Medium** | E2E Test | `tests/e2e/phase7Customization.spec.ts` | Asserted `live <= 2` textures after CF-04B legitimately introduced `residualTexture` (3rd live texture; zero leak) | **FIXED & VERIFIED** |
| **DEF-06** | **Medium** | Historical Test | `tests/e2e/phase0FidelityBaseline.spec.ts` | Fails historical Phase 0 snapshot diff due to legitimate Phase 6B–12B-8 evolution | **DEFERRED (PRESERVED)** |
| **DEF-07** | **Low** | Dead Code | `src/pages/LandingPage.tsx` | Unreferenced Phase 1 landing page shell (not imported, zero bundle cost) | **DEFERRED** |
| **DEF-08** | **Low** | Lint Warning | `src/workers/analysis.worker.ts`, `tests/e2e/workerShutdown.spec.ts` | `3` `oxlint` `no-underscore-dangle` warnings for `__numoraAnalysisRuntime` audit hook | **DEFERRED** |
| **DEF-09** | **Low** | Legacy Notice | `src/state/studioReducer.ts:1251` | Fallback `REQUEST_GENERATION` notice still mentions "Phase 3/Phase 4" (only hit when coordinator absent; asserted by `studioSettings.test.ts:102`) | **DEFERRED** |

**Totals:** `0` Critical, `2` High (`2` fixed), `4` Medium (`3` fixed, `1` historical preserved), `3` Low (`3` deferred).
