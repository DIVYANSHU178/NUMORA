# Phase 12B-9 Rendering & Export Report

## 1. WebGL2 vs Canvas2D Export Parity (`DEF-01` Fixed)

Measured on `IMG_20260915_115916053_HDR.jpg` (`HIGH`, `custom`, `seed: 104729`, `Numora Inter 600`) via [`scripts/run-phase12b9-visual-audit.mjs`](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-9/scripts/run-phase12b9-visual-audit.mjs):

| Comparison | Region | Before Fix (`ΔLuma /255`, MAE) | After Fix (`ΔLuma /255`, MAE) | Improvement |
|---|---|---|---|---|
| Default `15%` residual | **`DarkShirt`** | **`−2.86`**, `5.37` | **`+0.12`**, **`3.89`** | **95.8% bias eliminated, −27.6% MAE** |
| Zero `0%` residual | **`DarkShirt`** | **`−2.02`**, `5.02` | **`+1.13`**, **`3.92`** | **−21.9% MAE; matches live Canvas2D** |
| Default `15%` residual | Whole Frame | `+2.60`, `11.71` | `+3.15`, **`11.48`** | Lower MAE |
| Zero `0%` residual | Whole Frame | `+3.54`, `12.81` | `+4.12`, **`12.63`** | Lower MAE |
| Zero `0%` residual | `Face` | `+3.30`, `11.35` | `+4.10`, **`11.24`** | Lower MAE |

WebGL2 output stayed bit-exact identical across all 5 photos before and after the fix (`res15 luma = 0.1868`, `vis6 = 94.8%` on `115916053`).

## 2. SVG Export Parity (`DEF-02` Fixed)

`src/engine/export/svgEncoder.ts` now separates the exposure-only residual image whenever `residualStrength > 0` (regardless of vibrance) and applies `applyDarkVisibilityToRgbaInPlace` + `computeDarkGlyphAlphaLift` strictly to the glyph source layer. Self-contained XML safety (`<script>` rejection, proper escaping, zero external URLs) verified by `phase12b9ParityAndIntegrity.test.ts` and `phase8SvgExport.spec.ts`.

## 3. All 6 Export Formats Verified in Real Chromium 159

| Format | Verification Test | Observed Real Output | Status |
|---|---|---|---|
| **PNG** | `phase8RasterExport.spec.ts` | `2048×2048` in `259 ms` (`220,232 B`); `4096×4096` in `562 ms` (`706,777 B`); solid & transparent | **PASS** |
| **JPEG** | `phase8RasterExport.spec.ts` | `1024×1024` in `184 ms` (`20,350 B`), composited quality-controlled | **PASS** |
| **SVG** | `phase8SvgExport.spec.ts` | `64g`: `7.6 KB`; `6,084g`: `220 ms` (`732 KB`); `15,129g`: `430 ms` (`1.90 MB`); `55,225g`: `1,666 ms` (`6.78 MB`); valid DOMParser XML | **PASS** |
| **GIF** | `phase8AnimationExport.spec.ts` | `GIF89a`, `320×320`, `656,208 B` (`1,721.5 ms`), byte-identical, transparent `97,145 B`, `640px` `3.24 s` | **PASS** |
| **WebM (VP9)** | `phase8AnimationExport.spec.ts` | `validEbml: true`, `readyState: 4`, `320×320`, `6.5 s`, `368,172 B` (`860.3 ms`), `15/24/60 fps`, `MediaRecorder` fallback verified, `1024px` `3.23 s` | **PASS** |
| **MP4 (H.264)** | `phase8AnimationExport.spec.ts` | **`supported: true`, `validBoxes: true`, `readyState: 4`, `320×320`, `6.5 s`, `452,925 B` (`1,445.5 ms` @ 640px, `3,055 ms` @ 1024px)** | **PASS** |
| **UI / Cancel / Recovery** | `phase8ExportWorkflow.spec.ts` | Preview, all formats, download, 64MP guard, cancellation (`CANCELLED`), error recovery, responsive layouts (`43.2 s`) | **PASS** |

*Notable update vs older CF-06B/CF-07 reports:* Chromium 159 **does** support WebCodecs VP9 and H.264 video encoding, muxing, decoding, and playback (`readyState: 4`, non-zero mid/end frames verified).

## 4. Remaining Parity Note
- SVG `<text>` continues to use CSS em-box `font-size` rather than tight-ink metric inflation (deferred intentionally to avoid breaking existing vector layout assertions).
