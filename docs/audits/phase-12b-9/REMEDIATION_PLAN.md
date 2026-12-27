# Phase 12B-9 Remediation Plan

## Completed Workstreams

1. **Export Parity (`DEF-01`, `DEF-02`)** — Restore P4 `darkGlyphVisibility` parity in `exportRenderer.ts` (Canvas2D fallback) and `svgEncoder.ts` (source-textured SVG), ensuring residual separation whenever `residualStrength > 0`.
2. **Tooling & Verification Health (`DEF-03`, `DEF-05`)** — Restore green `npm run lint` across the entire repo by ignoring `docs/audits/**` and `.github/**`, and align `phase7Customization.spec.ts` live texture count with CF-04B's verified 3-texture architecture.
3. **Contract Truthfulness (`DEF-04`)** — Flip stale `exportEngineAvailable: false → true` in `studioConfig.ts` and update unit test coverage.
4. **Regression Tests** — Add `tests/unit/phase12b9ParityAndIntegrity.test.ts` covering `exportEngineAvailable`, dark-neutral RGB/alpha lift parity, and self-contained escaped SVG output.
5. **Production WebGL2 Visual & Parity Verification** — Run real production WebGL2 renders across all 5 `demo/` HDR photos and before/after WebGL2-vs-Canvas2D parity measurements (`run-phase12b9-visual-audit.mjs`).

## Explicitly Deferred (Out of Safe Scope Without Redesign)

- Automatic per-face exposure lifting or ML landmark detection (requires multi-MB model assets or altering NUMORA's neutral-exposure / zero-dependency policy).
- Rebaselining historical Phase 0 snapshot (`phase0FidelityBaseline.spec.ts`).
- Deleting unused `LandingPage.tsx` (zero bundle impact).
- Removing `__numoraAnalysisRuntime` (actively required by `workerShutdown.spec.ts`).
- Changing SVG `<text font-size>` to em-box inflation (deferred to avoid perturbing existing vector contracts).
