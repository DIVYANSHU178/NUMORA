# Phase 12B-9 Historical Limitations Audit

| Historical Limitation | Current Finding | Severity | Action Taken in 12B-9 | Status |
|---|---|---|---|---|
| Canvas2D export omitted P4 `darkGlyphVisibility` | Confirmed (`DarkShirt` ΔLuma `−2.86 /255`) | **High** | Fixed in `exportRenderer.ts` | **RESOLVED** |
| SVG source-textured export omitted P4 `darkGlyphVisibility` | Confirmed | **High** | Fixed in `svgEncoder.ts` | **RESOLVED** |
| `npm run lint` broken on historical audit scripts | Confirmed (`220` ESLint, `15` Oxlint errors) | **Medium** | Ignored `docs/audits/**` & `.github/**` | **RESOLVED** |
| Stale `exportEngineAvailable: false` state flag | Confirmed | **Medium** | Updated to `true` + unit test | **RESOLVED** |
| `phase7Customization.spec.ts` live texture count `<= 2` | Confirmed (`3` textures = atlas + source + residual, 0 leak) | **Medium** | Updated assertion to `<= 3` | **RESOLVED** |
| `phase0FidelityBaseline.spec.ts` snapshot drift | Confirmed (`meanTargetAlpha: 0.104 → 0.323`) | Medium (Historical) | Intentionally preserved; NOT rebaselined | **DEFERRED (EXPECTED)** |
| Modest eye/glasses detail under box-based face detection (`custom Eyes 55 → 47`) | Confirmed on backlit `115916053` | Medium | Documented honestly; no fabricated landmarks or auto-exposure added | **REMAINING** |
| Frontal-only Pico cascade (profile/occluded/small faces) | Confirmed architectural property of MIT 234 KB cascade | Medium | Preserved local-first zero-dep engine; documented limits | **REMAINING** |
| No real multi-face photo in canonical `demo/` corpus | Confirmed (`1` portrait + `4` landscapes) | Low | Verified synthetically via unit/integration tests | **REMAINING** |
| `window.FaceDetector` unavailable in headless Chromium | Confirmed (`hasFaceDetector: false`) | Low | Secondary provider kept optional & tested via mocks | **REMAINING** |
| SVG `<text>` uses CSS em-box `font-size` rather than tight-ink metrics | Confirmed | Low/Medium | Left unchanged to avoid breaking historical SVG layout contracts; documented | **REMAINING** |
| Strict SAT packing ceiling (~42–46% `custom`, ~51–53% `letters`/`numbers`) | Confirmed natural 2D rotated-rect saturation | Low | Preserved zero-collision guarantee | **REMAINING** |
| Low pure-ink share on dark landscapes (`22–23%` at `0%` residual) | Confirmed; default `15%` residual lifts visibility to `62–66%` | Low | Preserved photographic dark character | **REMAINING** |
| `LandingPage.tsx` unused | Confirmed (0 bundle impact) | Low | Documented without deleting | **DEFERRED** |
| `3` pre-existing `oxlint` `__numoraAnalysisRuntime` warnings | Confirmed (needed by `workerShutdown.spec.ts`) | Low | Preserved intentionally | **DEFERRED** |
| Headless Chromium WebM/MP4 `VideoEncoder` playback check | Muxer/encoder tests pass; hardware codec unavailable in headless env | Medium | Documented honestly (inherited from CF-06B/CF-07) | **REMAINING** |
