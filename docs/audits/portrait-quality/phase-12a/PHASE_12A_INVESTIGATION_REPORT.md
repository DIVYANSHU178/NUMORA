# NUMORA — Phase 12A: Portrait Recognisability, Subject Definition & Visual Density Investigation

**Date:** 2026-12-26  
**Workspace:** `C:\TOOLS\NUMORA`  
**Phase Type:** Strictly READ-ONLY Investigation  
**Production Changes:** **ZERO** (verified via SHA-256 diff against [integrity-before.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/data/integrity-before.json))  
**External Network Requests:** `0` | **Console Errors:** `0` | **Page Errors:** `0`

---

## 1. Executive Verdict

**Overall Verdict: `CONFIRMED STRUCTURAL & ALLOCATION DEFECTS — PHASE 12B TARGETED REMEDIATION RECOMMENDED`**

NUMORA's colour pipeline (`CF-01`–`CF-07`) renders source colours accurately within placed glyphs, yet the **portrait-generation solver, subject weighting, glyph-selection override, and dark-region rendering path** interact to produce sparse, gap-heavy portraits where foliage and bright clouds out-compete human faces and dark clothing vanishes into `#07080B`.

Importantly, **simple slider tuning cannot fix this**: raising `shadowInkFloor` to its maximum (`0.25`) and `backgroundFillBias` to its maximum (`0.25`) simultaneously only moves `gap0` on the human portrait from **`55.4%` → `54.7%`** (`-0.7 pp`).

### Evidence & Corpus Notes
1. **Two newly supplied production outputs:** Not present in the workspace root, `demo/`, or current task context. All visual and numerical findings below were reproduced directly against the **five canonical HDR photographs in `demo/`** using the live production TypeScript pipeline inside headless Chromium (WebGL2 via SwiftShader, embedded local `Inter:600` font).
2. **Historical `docs/audits/colour-fidelity/` directory:** Not currently present on disk (verified before Phase 12A started; `integrity-before.json` tracks 237 files across `src/`, `tests/`, `demo/`, and root configs).
3. **Human portrait availability:** Only **1 of the 5** demo images (`IMG_20260915_115916053_HDR.jpg`, `3072×4096` upright) contains a human face/person. The other 4 are outdoor sky/foliage/landscape/dawn scenes.
4. **Demo photo integrity:** All 5 original HDR photographs matched historical SHA-256 hashes byte-for-byte before and after investigation:

| Filename | Size (bytes) | Upright Size | SHA-256 | Contains Face/Person |
|---|---:|---|---|---|
| `IMG_20260915_115916053_HDR.jpg` | 3,268,798 | `3072×4096` | `dfa5efa36f613d5d2a40fb1a88c71d785671ab3453ce7e58d91dd418630051aa` | **Yes** (1 full standing subject) |
| `IMG_20260915_150253971_HDR.jpg` | 2,446,777 | `3072×4096` | `c5c28d38246b504ebf067642b27af0a78e42347b406d3f5549290aaf444c8195` | No (sky, clouds, dark tree) |
| `IMG_20260916_055300025_HDR.jpg` | 2,521,640 | `3072×4096` | `4c8787739e30bc81c37a72365a4533a9c7d9b010a2160b1b72b442593138a82a` | No (dawn fog, silhouette foliage) |
| `IMG_20260916_144118461_HDR.jpg` | 5,419,104 | `4096×3072` | `807efe80aacc6e1ffb2fa50abc6fcc5fe3f5726e8d6cfbe119397bda004a4c3c` | No (clouds, house, trees, garden) |
| `IMG_20260917_165004180_HDR.jpg` | 2,670,458 | `3072×4096` | `ee345b9ccf4e2afbfbb7ade7ba2e5d8576215a85d229059025180901f673d2d6` | No (blue sky, clouds, field, buildings) |

---

## 2. Exact Root Causes (Ranked by Impact)

| # | Root Cause | Source Location | Measured Evidence |
|---|---|---|---|
| **RC-1** | **Hard placement-density ceiling (~48–55% bbox union) & severe budget under-delivery** | [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L482-L680), [spatialHash.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/spatialHash.ts#L285-L345) | `HIGH` (`30,000` requested) places only **`7,562–10,172` (`25.2–33.9%`)**. `ULTRA` (`55,000`) places only **`10,251–14,071` (`18.6–25.6%`)**. Pass 3 adds only **`271–594`** glyphs total. Bbox union caps at `48.2–55.4%`. |
| **RC-2** | **Generic edge/contrast signals hijack structural budget for foliage & clouds, starving faces** | [subjectAnalysis.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/subjectAnalysis.ts#L27-L44), [imageAnalysis.ts](file:///C:/TOOLS/NUMORA/src/engine/image/imageAnalysis.ts#L593-L597) | On `115916053`, `GreenTree` consumes **`1,437/2,622` (`54.8%`)** of Pass 1 anchors (`subW = 0.507`). `Face` gets `105` (`4.0%`), `EyesGlasses` gets **`17` (`0.65%`, `allocRatio = 0.88x`)**. Both eyes/lenses render with ~6–10 giant `D`/`H`/`N` glyphs. |
| **RC-3** | **Dark-region visibility collapse (`source.rgb × low targetAlpha`, bypassed shadow toe-lift)** | [shaders.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/shaders.ts#L118-L136), [colorMath.ts](file:///C:/TOOLS/NUMORA/src/engine/image/colorMath.ts#L262-L328) | `DarkShirt` actually receives **`1,158` targets (`allocRatio = 1.00x`, `39.6%` ink mask)**, yet shows **`89.0%` black gap (`vis0 = 9.5%`)** because `meanAlpha = 0.230` (much lower inside neutral charcoal fabric) and WebGL2 `uUseSourceTexture` bypasses Contract B's shadow toe-lift. |
| **RC-4** | **Inverted Pass 2 luminance gate favors bright smooth sky `8.5×–13.3×` over dark pixels** | [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L518-L524) | Mean Pass 2 accept prob: bright (`lum > 0.5`) = **`0.395–0.581`** vs dark (`lum < 0.035`) = **`0.042–0.055`** (`8.5×–13.3×`). Flat sky easily captures targets before subtle facial or shadow regions. |
| **RC-5** | **Unconditional `toneAwareAssignment` breaks custom text & produces letter monotony** | [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L814-L840), [glyphRasterRuntime.ts](file:///C:/TOOLS/NUMORA/src/engine/typography/glyphRasterRuntime.ts#L358-L359) | `contracts.ts:127` states tone assignment is disabled for `custom`/`words` modes, yet `portraitGenerator.ts` never checks `characterSourceMode`. `inkMass` also divides by `boxSize²` instead of tight bbox area. Result: faces become walls of `D`/`H`/`N`, sky becomes `S`/`Y`/`V`/`I`. |
| **RC-6** | **Higher quality tiers shrink glyphs without filling space, *lowering* ink coverage** | [studioConfig.ts](file:///C:/TOOLS/NUMORA/src/state/studioConfig.ts#L194-L202) | On `115916053`, `rasterInkCoverage_a05` *falls* monotonically: `LOW 37.2% → MEDIUM 35.8% → HIGH 33.7% → ULTRA 32.8%`. Visual improvement from `MEDIUM → HIGH → ULTRA` on the face is negligible. |
| **RC-7** | **Viewport fit margin reserves `11.6%` pure `#07080B` border around every render** | [coordinates.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/coordinates.ts#L10) | `DEFAULT_PORTRAIT_FIT_COVERAGE = 0.94` leaves an unused ~3% margin per edge (`1 - 0.94² = 11.64%` of total canvas area). |

---

## 3. Master 5-Photo × 4-Tier Results

Reproduced at `exposureEV: 0`, `colorVibrance: 1.1`, `backgroundResidualStrength: 0.15` (and `0.00` for typography-only metrics), `shadowInkFloor: 0.08`, `backgroundFillBias: 0.06`, `subjectFocusBias: 0.25`, `characterSource: 'DIVYANSHU'`, `Inter 600`, `seed: 104729`, `renderSize` long edge = `960 px`.

| Photo | Tier | Req | Placed | Fill | Pass `[1,2,3]` | BBox | Ink `>0.05` | Vis0 `>0.02` | Vis15 `>0.02` | Gap0 | OrigDark | LostGap | Solve ms |
|---|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `115916053` | LOW | 6,000 | 4,382 | 73.0% | `[1308, 2684, 390]` | 49.7% | 37.2% | 24.8% | 31.4% | 59.6% | 9.2% | 51.4% | 426 |
| `115916053` | MEDIUM | 15,000 | 7,289 | 48.6% | `[2003, 4954, 332]` | 50.7% | 35.8% | 25.9% | 33.3% | 56.9% | 9.2% | 48.8% | 685 |
| `115916053` | HIGH | 30,000 | 10,172 | 33.9% | `[2622, 7279, 271]` | 50.6% | 33.7% | 26.3% | 34.4% | 55.4% | 9.2% | 47.2% | 1,004 |
| `115916053` | ULTRA | 55,000 | 14,071 | 25.6% | `[3708, 9909, 454]` | 48.5% | 32.8% | 25.0% | 34.1% | 54.5% | 9.2% | 46.3% | 1,200 |
| `150253971` | LOW | 6,000 | 4,023 | 67.1% | `[854, 2495, 674]` | 49.2% | 37.5% | 15.1% | 18.4% | 76.4% | 45.6% | 32.8% | 325 |
| `150253971` | MEDIUM | 15,000 | 6,287 | 41.9% | `[1197, 4570, 520]` | 49.8% | 35.9% | 15.8% | 19.3% | 75.2% | 45.6% | 31.8% | 489 |
| `150253971` | HIGH | 30,000 | 9,133 | 30.4% | `[1484, 7293, 356]` | 50.4% | 34.9% | 16.6% | 20.3% | 74.0% | 45.6% | 30.7% | 1,292 |
| `150253971` | ULTRA | 55,000 | 12,013 | 21.8% | `[2064, 9355, 594]` | 48.5% | 34.0% | 16.1% | 20.3% | 73.6% | 45.6% | 30.4% | 1,567 |
| `055300025` | LOW | 6,000 | 3,371 | 56.2% | `[216, 2570, 585]` | 54.7% | 40.4% | 14.3% | 19.8% | 72.7% | 38.5% | 34.5% | 608 |
| `055300025` | MEDIUM | 15,000 | 5,424 | 36.2% | `[349, 4599, 476]` | 54.9% | 39.5% | 13.7% | 20.0% | 71.4% | 38.5% | 33.3% | 613 |
| `055300025` | HIGH | 30,000 | 7,562 | 25.2% | `[455, 6750, 357]` | 55.4% | 38.4% | 14.1% | 20.4% | 70.1% | 38.5% | 32.0% | 796 |
| `055300025` | ULTRA | 55,000 | 10,251 | 18.6% | `[658, 9058, 535]` | 54.3% | 38.0% | 13.6% | 20.1% | 69.9% | 38.5% | 31.8% | 1,128 |
| `144118461` | LOW | 6,000 | 4,134 | 68.9% | `[1060, 2674, 400]` | 50.8% | 38.5% | 18.7% | 23.9% | 62.3% | 14.2% | 51.7% | 572 |
| `144118461` | MEDIUM | 15,000 | 6,820 | 45.5% | `[1651, 4849, 320]` | 50.2% | 36.0% | 18.9% | 24.4% | 60.9% | 14.2% | 50.2% | 785 |
| `144118461` | HIGH | 30,000 | 9,507 | 31.7% | `[2249, 6944, 314]` | 50.0% | 34.0% | 19.3% | 25.1% | 60.0% | 14.2% | 49.3% | 1,404 |
| `144118461` | ULTRA | 55,000 | 13,486 | 24.5% | `[3280, 9700, 506]` | 48.2% | 33.3% | 18.5% | 25.0% | 59.2% | 14.2% | 48.4% | 1,475 |
| `165004180` | LOW | 6,000 | 4,008 | 66.8% | `[966, 2530, 512]` | 52.9% | 39.3% | 22.0% | 27.9% | 58.6% | 10.1% | 49.9% | 494 |
| `165004180` | MEDIUM | 15,000 | 6,420 | 42.8% | `[1420, 4613, 387]` | 53.0% | 37.8% | 22.5% | 29.0% | 56.8% | 10.1% | 48.1% | 1,015 |
| `165004180` | HIGH | 30,000 | 8,966 | 29.9% | `[1824, 6838, 304]` | 53.2% | 36.1% | 22.9% | 29.8% | 55.3% | 10.1% | 46.6% | 1,288 |
| `165004180` | ULTRA | 55,000 | 12,553 | 22.8% | `[2416, 9587, 550]` | 51.7% | 35.5% | 22.2% | 29.7% | 54.6% | 10.1% | 45.8% | 1,143 |

> **Note:** `Gap0`, `BBox`, `Ink`, and `Vis` are measured over the full `canvas` rectangle, which includes the `11.64%` border margin from `DEFAULT_PORTRAIT_FIT_COVERAGE = 0.94`. See [PHASE_12A_BLACK_GAP_ANALYSIS.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_BLACK_GAP_ANALYSIS.md) for portrait-interior adjusted values.

---

## 4. Visual Evidence Index

- [phase12a-5-photos-overview.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/comparison-sheets/phase12a-5-photos-overview.png) — All 5 photos (`Original`, `HIGH 0%`, `HIGH 15%`, `Target Density`, `Ink Coverage`, `SubjectWeight`).
- [phase12a-115916053-signals.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/comparison-sheets/phase12a-115916053-signals.png) — Portrait signal maps (`Original + Regions`, `Saliency`, `SubjectWeightMap`, `Pass 2 Accept Prob`, `Target Density`, `0%`, `15%`, `Ink Mask`).
- [phase12a-4-tiers-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/comparison-sheets/phase12a-4-tiers-115916053.png) — `LOW` / `MEDIUM` / `HIGH` / `ULTRA` full & face crop comparison.
- [phase12a-115916053-face-and-dark-crops.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/regional-crops/phase12a-115916053-face-and-dark-crops.png) — Tight crops of `Face`, `EyesGlasses`, `DarkShirt`, `SkyClouds`, `GreenTree`.
- [phase12a-probes-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/comparison-sheets/phase12a-probes-115916053.png) — Controlled config, character-pool, and face-crop probes.
- [PHASE_12A_METRICS_SUMMARY.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_METRICS_SUMMARY.json) — Complete raw telemetry for all 20 runs + 7 probes.

---

## 5. Linked Phase 12A Specialist Reports

1. [PHASE_12A_BLACK_GAP_ANALYSIS.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_BLACK_GAP_ANALYSIS.md)
2. [PHASE_12A_FACIAL_RECOGNISABILITY_ANALYSIS.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_FACIAL_RECOGNISABILITY_ANALYSIS.md)
3. [PHASE_12A_SUBJECT_ALLOCATION_ANALYSIS.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_SUBJECT_ALLOCATION_ANALYSIS.md)
4. [PHASE_12A_GLYPH_SELECTION_ANALYSIS.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_GLYPH_SELECTION_ANALYSIS.md)
5. [PHASE_12A_QUALITY_TIER_ANALYSIS.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_QUALITY_TIER_ANALYSIS.md)
6. [PHASE_12A_IMPLEMENTATION_RECOMMENDATIONS.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_IMPLEMENTATION_RECOMMENDATIONS.md)
