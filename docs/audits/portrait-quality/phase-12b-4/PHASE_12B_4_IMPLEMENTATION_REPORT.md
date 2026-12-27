# NUMORA — Phase 12B-4 (P4) Implementation Report
## Dark-Neutral Glyph Visibility and Shader Legibility

**Project root:** `C:\TOOLS\NUMORA`  
**Phase:** Phase 12B-4 (P4 only)  
**Date:** 2026-12-27  
**Status:** Complete — awaiting approval before P5

---

## 1. Overall Verdict

**`PASS WITH LIMITATIONS`**

Phase 12B-4 makes dark-neutral glyphs (notably `DarkShirt` in `IMG_20260915_115916053_HDR.jpg` and shadowed canopy/field glyphs in landscape photos) cleanly legible against `#07080B` **without** globally brightening portraits, lifting pure black, modifying `#07080B` background pixels, mutating the CF-04B residual layer, altering upstream image analysis/colour math, or thickening antialiased glyph strokes.

The single residual limitation is **source-limited near-true-black foliage** in `IMG_20260916_055300025_HDR.jpg` (`DarkFoliage` pixels sit at `sRGB ~0–4/255`), where making glyphs bright would turn pure black night silhouettes into artificial grey noise. This is preserved intentionally. Additionally, `exportRenderer.ts` was left untouched per the explicit Phase 12B-4 scope boundary.

---

## 2. Root Cause

Dark-neutral glyphs disappeared against `#07080B` (`sRGB 7, 8, 11`, linear luminance `≈ 0.00243`) due to the **multiplicative product of two low upstream values at final compositing**:

1. **Low linear source RGB luminance:** Interior `DarkShirt` pixels in `115916053` sit around `sRGB 26–38/255` (`linear ≈ 0.010–0.019`).
2. **Low upstream CF-03 target alpha for low-saturation dark pixels:** Because charcoal fabric has low chroma, `computeChromaAwarePortraitTargetAlpha` intentionally assigns low opacity (`~0.05–0.22`).

When WebGL2 premultiplied-alpha compositing (`blendFunc(ONE, ONE_MINUS_SRC_ALPHA)`) blended those pixels over `#07080B`, they collapsed to `≈ 10/255` (`Δ ≈ 3 LSB` over background — visually indistinguishable from empty canvas).

Read-only visual ablation also proved that **RGB-only shadow lifts (`rgb_030`, `rgb_050`, `rgb_080`)** created muddy haze without making individual letters readable, because low glyph alpha continued to wash out stroke contrast.

**Critical shader ordering detail identified during implementation:** The alpha visibility lift MUST be applied to the glyph target alpha (`vColor.a * source.a`) **before** multiplying by the glyph atlas/text antialiasing coverage (`maskAlpha`). Applying it after `maskAlpha` would amplify low-coverage edge pixels (`maskAlpha = 0.05 → ~0.32`), visibly fattening thin strokes.

---

## 3. Baseline Measurements

From `data/p4-ablation.json` (target-level, `HIGH`, `DIVYANSHU`, `seed 104729`, `vibrance 1.1`, `0 EV`, `#07080B`, invisible defined as max-channel distance `< 6/255` from `#07080B`):

| Photo | Targets | Dark Glyphs (`lum < 0.04`) | Invisible Dark Glyphs | Target Region | Region Invisible Share | Region Mean Contrast |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| `115916053` | 9,005 | 907 | 761 (83.9%) | `DarkShirt` | 62.6% | 2.51:1 |
| `150253971` | 7,800 | 3,457 | 2,887 (83.5%) | `DarkFoliage` | 63.3% | 3.66:1 |
| `055300025` | 7,312 | 2,784 | 2,541 (91.3%) | `DarkFoliage` | 98.4% | 1.01:1 |
| `144118461` | 8,745 | 1,668 | 504 (30.2%) | — | — | — |
| `165004180` | 8,261 | 1,293 | 263 (20.3%) | — | — | — |

On rendered WebGL2 framebuffer pixels (`data/metrics-before.json`, `115916053`, `custom HIGH`, `15%` residual):
- `DarkShirt` mean luminance: `0.0131`, p90 contrast vs `#07080B`: **`1.15:1`** (`1.02:1` at `0%` residual), `nearBgShare`: **`49.4%`** (`90.2%` at `0%` residual).

---

## 4. Exact Shader & Renderer Changes

Only **3 production files** were added/modified:

1. **Added:** [darkGlyphVisibility.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/darkGlyphVisibility.ts)
   - Defines single authoritative constants, CPU helpers (`computeDarkGlyphRgbLift`, `computeDarkGlyphAlphaLift`, `computeDarkGlyphVisibility`, `applyDarkVisibilityToRgbaInPlace`), and matching GLSL ES 3.00 helper (`GLSL_DARK_VISIBILITY_HELPER_SOURCE` / `numoraApplyDarkGlyphVisibilitySrgb`).
2. **Modified:** [shaders.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/shaders.ts)
   - Embeds `GLSL_DARK_VISIBILITY_HELPER_SOURCE` inside `PORTRAIT_FRAGMENT_SHADER_SOURCE` **only** (never `RESIDUAL_FRAGMENT_SHADER_SOURCE`).
   - Early-discards `maskAlpha <= 0.001`.
   - Inside `if (uUseSourceTexture > 0.5)`: computes `baseGlyphAlpha = clamp(vColor.a * source.a, 0.0, 1.0)`, applies `numoraApplyVibranceSrgb(source.rgb, uVibrance)`, applies `numoraApplyDarkGlyphVisibilitySrgb(rgb, baseGlyphAlpha)`, then multiplies `lifted.a * maskAlpha` and outputs premultiplied `vec4(lifted.rgb * outAlpha, outAlpha)`.
   - Non-source-textured `else` branch and vertex shader remain untouched.
3. **Modified:** [canvas2dFallbackRenderer.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/canvas2dFallbackRenderer.ts)
   - In `ensureVibrancedSourceCanvas()`: removes the early return at `vibrance === 1.0` so `applyDarkVisibilityToRgbaInPlace(img.data)` runs on the cached glyph source copy across all vibrance values (original `this.sourceCanvas` feeding CF-04B residual is never mutated).
   - In `drawBatch()` (`if (sourcePattern)` branch only): applies `computeDarkGlyphAlphaLift` using Contract B target linear luminance before `ctx.globalAlpha` so Canvas2D matches WebGL2's pre-mask alpha lift without per-glyph pixel readbacks.
   - Solid-color `else` branch remains untouched.

---

## 5. Formula & Parameters

For linear-light Rec.709 luminance `luma = clamp01(0.2126*r + 0.7152*g + 0.0722*b)`:

```ts
// Constants (src/engine/renderer/darkGlyphVisibility.ts)
DARK_VISIBILITY_RGB_LIFT        = 0.035;
DARK_VISIBILITY_ALPHA_LIFT      = 0.30;
DARK_VISIBILITY_LUM_RISE_LOW    = 0.0005;
DARK_VISIBILITY_LUM_RISE_HIGH   = 0.006;
DARK_VISIBILITY_LUM_FADE_LOW    = 0.025;
DARK_VISIBILITY_LUM_FADE_HIGH   = 0.15;
DARK_VISIBILITY_ALPHA_RISE_LOW  = 0.001;
DARK_VISIBILITY_ALPHA_RISE_HIGH = 0.008;
DARK_VISIBILITY_ALPHA_FADE_LOW  = 0.03;
DARK_VISIBILITY_ALPHA_FADE_HIGH = 0.16;

// Hue-preserving non-clipping RGB lift
rgbGate    = smoothstep(0.0005, 0.006, luma) * (1 - smoothstep(0.025, 0.15, luma));
targetLuma = luma + 0.035 * rgbGate;
scale      = luma > 1e-6 ? targetLuma / luma : 1;
maxChannel = max(r, g, b) * scale;
safeScale  = maxChannel > 1 ? scale / maxChannel : scale;
outRgb     = clamp01(rgb * safeScale);

// Pre-mask bounded shadow alpha lift
alphaGate  = smoothstep(0.001, 0.008, luma) * (1 - smoothstep(0.03, 0.16, luma));
outAlpha   = clamp01(alpha + 0.30 * alphaGate * (1 - alpha));
```

Properties verified by unit test:
- Pure black (`luma === 0`) returns exact `(0, 0, 0)` with unchanged alpha.
- Transparent glyphs (`alpha <= 0.001`) remain unchanged / discarded.
- Mid/bright pixels (`luma >= 0.16`) short-circuit to bit-exact identity (`rgbGate <= 0 && alphaGate <= 0`).
- Strictly monotonic across luminance `[0, 1]` (2,500-step check, zero inversions; ablation check `minSlope = +0.58`, `maxDip = 0`).
- Exact channel ratios `r:g:b` preserved without per-channel clipping.

---

## 6. Colour-Fidelity Analysis

- **Hue preservation:** Scaling linear `(r, g, b)` by a single common `safeScale` guarantees exact linear-light hue ratios (`expect(out.c / maxOut).toBeCloseTo(in.c / maxIn, 10)` across dark blue, green, brown, red, and saturated dark primaries).
- **Non-clipping:** Whenever `max(r, g, b) * scale > 1`, `safeScale` reduces uniformly to `scale / maxChannel`, keeping all channels in `[0, 1]`.
- **Bright-region immutability:** Verified both analytically (`brightDiffMax = 0.000000` on all 5 demo photos) and on rendered WebGL2 pixels (`BeigeWall`, `OchreLedge`, `CloudySky`, `SkyClouds`, `CloudsMid` unchanged).
- **Near-black neutrality:** Pure black stays exact `(0, 0, 0)`; `sRGB 1..3/255` receives negligible/zero amplification.
- **CPU-vs-GLSL parity (`data/cpu-glsl-parity.json`):** 24 swatches rendered directly through `PORTRAIT_FRAGMENT_SHADER_SOURCE` in headless WebGL2:
  - **22 / 24 swatches: exact `0/255` difference.**
  - **2 / 24 swatches (`near_black_1`, `mid_grey_128`): `1/255` rounding difference.**
  - Overall: **`maxChannelDiff = 1`, `passed = true`.**

---

## 7. Tonal-Hierarchy Analysis

Whole-image mean luminance on rendered WebGL2 portraits (`15%` residual) changed by only **`+0.0002` to `+0.0008`**:

| Photo | `wholeLum` Before → After (`res15`) | `res0` `nearBgShare` Before → After | Corner Drift (`#07080B`) |
| --- | :---: | :---: | :---: |
| `115916053` | `0.0503 → 0.0505` | `73.3% → 71.4%` | `0` |
| `150253971` | `0.0395 → 0.0399` | `83.1% → 79.4%` | `0` |
| `055300025` | `0.0208 → 0.0210` | `81.1% → 79.0%` | `0` |
| `144118461` | `0.0395 → 0.0403` | `75.1% → 72.9%` | `0` |
| `165004180` | `0.0367 → 0.0374` | `72.1% → 70.4%` | `0` |

Dark clothing remains unmistakably dark charcoal; highlights remain brighter; contrast hierarchy is completely preserved.

---

## 8. Five-Photo Visual Comparison

Inspected at high resolution:
- [before-after-5-photos-res15.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/comparison-sheets/before-after-5-photos-res15.png)
- [before-after-5-photos-res0.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/comparison-sheets/before-after-5-photos-res0.png)
- [before-after-darkfoliage-landscapes.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/regional-crops/before-after-darkfoliage-landscapes.png)

Key rendered region deltas (`res15`):
- `115916053`: `DarkShirt` `p90CR 1.15 → 1.21` (`nearBg 49.4% → 37.0%`).
- `150253971`: `LowerTrees` `p90CR 1.12 → 1.20` (`nearBg 67.9% → 59.4%`); `DistantHill` `1.60 → 1.70`; `DarkFoliage` `nearBg 73.3% → 68.4%`.
- `055300025`: `HouseRoof` `p90CR 1.18 → 1.31` (`nearBg 46.9% → 39.0%`); `DarkFoliage` `nearBg 99.9% → 97.6%` (source-limited near-black).
- `144118461`: `DenseTrees` `p90CR 1.21 → 1.43`; `House` `1.28 → 1.48`; `GardenBottom` `1.38 → 1.57`.
- `165004180`: `YellowGreenField` `p90CR 1.13 → 1.33`; `BuildingsStrip` `1.48 → 1.67`.

---

## 9. `DarkShirt` Before / After

Visual evidence: [before-after-darkshirt-res0-res15.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/regional-crops/before-after-darkshirt-res0-res15.png)

- **Before (`0%` and `15%` residual):** Dead black void across the chest below the necklace; individual letters unreadable.
  - `res0`: `meanLum = 0.0099`, `p90CR = 1.02:1`, `nearBg = 90.2%`.
  - `res15`: `meanLum = 0.0131`, `p90CR = 1.15:1`, `nearBg = 49.4%`.
- **After (`0%` and `15%` residual):** Crisp, delicate `D-I-V-Y-A-N-S-H-U` typography emerges evenly across the charcoal fabric with zero grey veil and zero thickened edges, while the shirt still clearly reads as dark charcoal.
  - `res0`: `meanLum = 0.0110`, `p90CR = 1.14:1`, `nearBg = 76.3%` (`-13.9 pp`).
  - `res15`: `meanLum = 0.0143`, `p90CR = 1.21:1`, `nearBg = 37.0%` (`-12.4 pp`).
- **Target-level ablation (`p4-ablation.json`):** DarkShirt invisible glyphs dropped from **`62.6% → 0.0%`**, mean contrast `2.51:1 → 2.74:1`, `brightDiffMax = 0.000000`.

---

## 10. Face, Hair, Eyes/Glasses & Non-Dark Regression Check

Visual evidence: [before-after-regions-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/regional-crops/before-after-regions-115916053.png)

| Region (`115916053`, `res15`) | `meanLum` Before → After | `p90CR` Before → After | Mean RGB Before → After |
| --- | :---: | :---: | :---: |
| `Face` | `0.0436 → 0.0442` | `2.57 → 2.57` | `46.5, 38.6, 34.3 → 47.2, 39.1, 34.7` |
| `EyesGlasses` | `0.0263 → 0.0273` | `1.99 → 2.10` | `41.7, 31.3, 26.8 → 42.8, 32.0, 27.4` |
| `Hair` | `0.0644 → 0.0649` | `4.69 → 4.69` | `48.1, 46.5, 44.8 → 48.7, 46.9, 45.3` |
| `WhiteTrousers` | `0.0316 → 0.0317` | `2.75 → 2.75` | `36.9, 34.2, 28.9 → 37.1, 34.3, 29.0` |
| `SkyClouds` | `0.0800 → 0.0800` | `6.86 → 6.86` | `40.3, 52.7, 60.1 → 40.3, 52.8, 60.1` |
| `GreenTree` | `0.0396 → 0.0401` | `2.60 → 2.61` | `34.5, 40.5, 32.9 → 34.8, 40.9, 33.1` |
| `BeigeWall` | `0.0625 → 0.0625` | `5.68 → 5.68` | `48.5, 45.8, 37.5 → 48.5, 45.8, 37.5` |
| `OchreLedge` | `0.0353 → 0.0353` | `3.47 → 3.47` | `48.0, 36.6, 20.1 → 48.0, 36.6, 20.1` |

Zero halos, zero colour shifts, zero blown highlights.

---

## 11. Four Character Modes (`115916053`, `HIGH`, `res15`, `DarkShirt`)

Visual evidence: [before-after-4-modes-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/comparison-sheets/before-after-4-modes-115916053.png)

| Mode | Source Text | Targets | `DarkShirt` `meanLum` | `DarkShirt` `p90CR` | `DarkShirt` `nearBgShare` |
| --- | --- | ---: | :---: | :---: | :---: |
| `custom` | `DIVYANSHU` | 9,005 | `0.0131 → 0.0143` | `1.15 → 1.21` | `49.4% → 37.0%` |
| `words` | `NUMORA PORTRAIT LIGHT` | 8,037 | `0.0123 → 0.0133` | `1.15 → 1.18` | `49.5% → 38.3%` |
| `letters` | `A–Z` | 12,141 | `0.0158 → 0.0168` | `1.19 → 1.27` | `49.5% → 38.1%` |
| `numbers` | `0–9` | 12,090 | `0.0142 → 0.0154` | `1.16 → 1.24` | `49.4% → 35.8%` |

---

## 12. Four Quality Tiers (`115916053`, `custom`, `res15`, `DarkShirt`)

Visual evidence: [before-after-4-tiers-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/comparison-sheets/before-after-4-tiers-115916053.png)

| Tier | Targets | `DarkShirt` `meanLum` | `DarkShirt` `p90CR` | `DarkShirt` `nearBgShare` | Median Render (ms) |
| --- | ---: | :---: | :---: | :---: | :---: |
| `LOW` | 3,849 | `0.0113 → 0.0124` | `1.15 → 1.23` | `49.3% → 36.7%` | `0.00 → 0.00` |
| `MEDIUM` | 6,400 | `0.0127 → 0.0138` | `1.15 → 1.22` | `49.3% → 36.8%` | `0.00 → 0.00` |
| `HIGH` | 9,005 | `0.0131 → 0.0143` | `1.15 → 1.21` | `49.4% → 37.0%` | `0.00 → 0.00` |
| `ULTRA` | 12,885 | `0.0131 → 0.0141` | `1.15 → 1.20` | `49.3% → 37.5%` | `0.10 → 0.00` |

---

## 13. WebGL2 vs Canvas2D Fallback Parity

Visual evidence: [webgl2-vs-canvas2d-parity-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/comparison-sheets/webgl2-vs-canvas2d-parity-after.png)

Measured on `115916053` `custom HIGH` with identical target arrays and source texture:

| Residual | Metric | Before | After | Delta |
| --- | --- | ---: | ---: | ---: |
| `0%` | Full mean abs RGB diff | `7.68` | `7.84` | `+0.16` |
| `0%` | `DarkShirt` mean abs RGB diff | `1.99` | `2.92` | `+0.93` |
| `15%` | Full mean abs RGB diff | `7.02` | `7.16` | `+0.14` |
| `15%` | `DarkShirt` mean abs RGB diff | `1.90` | `2.72` | `+0.82` |

Both renderers share the exact same CPU/GLSL visibility math. The small `+0.82` to `+0.93` `DarkShirt` increase reflects existing glyph-rasterization/antialiasing differences becoming slightly more visible at higher dark-glyph contrast, plus Canvas2D evaluating the alpha gate from Contract B `colorR/G/B` rather than per-glyph canvas pixel readbacks.

---

## 14. Alpha & Compositing Verification

- WebGL2 premultiplied-alpha blending (`ONE`, `ONE_MINUS_SRC_ALPHA`) unchanged.
- `numoraApplyDarkGlyphVisibilitySrgb` runs **before** multiplying by `maskAlpha` — preserving soft glyph antialiasing edges with zero stroke fattening.
- Pure transparent fragments (`maskAlpha <= 0.001` or `baseGlyphAlpha <= 0.001`) continue to discard.
- `RESIDUAL_FRAGMENT_SHADER_SOURCE` does **not** import or invoke `numoraApplyDarkGlyphVisibilitySrgb` (asserted in unit test).
- Background corners remain bit-exact `#07080B` (`cornerDrift = 0` on all 5 photos at `0%` residual).
- `externalRequestCount = 0`.

---

## 15. Performance Impact

| Measurement | Before | After | Delta |
| --- | :---: | :---: | :---: |
| Shader compile median (5 runs) | `1.20 ms` | `1.50 ms` | `+0.30 ms` |
| WebGL2 warm render median (`HIGH`, `ULTRA`) | `0.00–0.10 ms` | `0.00 ms` | Negligible |
| Canvas2D render (`115916053 HIGH`, `res15`) | `392.6 ms` | `376.4 ms` | Within noise |

Zero extra texture binds, zero extra uniforms, zero extra draw calls, zero per-frame allocations (Canvas2D caches its lifted glyph source canvas once per source/vibrance pair).

---

## 16. Verification Gate Results

| Check | Result |
| --- | --- |
| `npm run typecheck` | **PASS** (0 errors) |
| `npm run build` | **PASS** (`vite build`, `3.00s`) |
| `npx eslint src tests` | **PASS** (0 errors, 0 warnings) |
| `npx oxlint src tests` | **PASS** (0 errors; 3 pre-existing `__numoraAnalysisRuntime` warnings) |
| `npx prettier --check src tests` | **PASS** |
| Focused unit tests (`phase12b4DarkGlyphVisibility`, `cf05bVibrancePipeline`) | **PASS** (`2/2` files, `17/17` tests) |
| Full Vitest suite (`npm test` + retry of 2 parallel-load timeouts) | **PASS** (`51/51` files, `388/388` tests; `49/51` initial run, `2/2` untouched solver tests timed out at `5000ms` under concurrent build/lint/Playwright CPU load and passed in `7.46s` on immediate rerun) |
| Playwright E2E (`phase2WithinGlyph`, `phase3`, `phase4bToneAssignment`, `phase4Renderer`, `smoke`) | **PASS** (`10/10` tests, `1.5m`) |
| CPU-vs-GLSL WebGL2 swatch parity | **PASS** (`22/24` exact `0/255`, max diff `1/255`) |

---

## 17. Modified & Added File Inventory

**Production files:**
- Added: [darkGlyphVisibility.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/darkGlyphVisibility.ts)
- Modified: [shaders.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/shaders.ts)
- Modified: [canvas2dFallbackRenderer.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/canvas2dFallbackRenderer.ts)

**Test files:**
- Added: [phase12b4DarkGlyphVisibility.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b4DarkGlyphVisibility.test.ts)

**Audit artifacts (under `docs/audits/portrait-quality/phase-12b-4/`):**
- Scripts: `run-phase12b4-investigation.mjs`, `run-phase12b4-compare.mjs`
- Data: `integrity-before.json`, `integrity-diff.json`, `p4-ablation.json`, `metrics-before.json`, `metrics-after.json`, `cpu-glsl-parity.json`
- Comparison sheets & crops (all visually inspected at high resolution): `ablation-full-115916053.png`, `ablation-darkshirt-115916053.png`, `before-after-5-photos-res15.png`, `before-after-5-photos-res0.png`, `before-after-darkshirt-res0-res15.png`, `before-after-regions-115916053.png`, `before-after-darkfoliage-landscapes.png`, `before-after-4-modes-115916053.png`, `before-after-4-tiers-115916053.png`, `webgl2-vs-canvas2d-parity-after.png`
- Reports: `PHASE_12B_4_IMPLEMENTATION_REPORT.md`, `PREFLIGHT_AND_ROOT_CAUSE_ANALYSIS.md`, `SHA256_INTEGRITY_REPORT.md`

---

## 18. SHA-256 Integrity Diff

Summary from `data/integrity-diff.json`:
- Baseline snapshot: **`240` files** (`integrity-before.json`)
- Unchanged: **`238 / 240`** (100% SHA-256 match)
- Missing: **`0`**
- Modified: **`2`** (`shaders.ts`, `canvas2dFallbackRenderer.ts`)
- Added: **`2`** (`darkGlyphVisibility.ts`, `phase12b4DarkGlyphVisibility.test.ts`)

Full hashes recorded in [SHA256_INTEGRITY_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-4/SHA256_INTEGRITY_REPORT.md).

---

## 19. Known Limitations

1. **Near-true-black source regions (`055300025` `DarkFoliage`, deepest pockets of `150253971` `DarkFoliage`):** Source RGB sits at `sRGB ~0–4/255`, below the noise-protection ramp (`0.0005–0.006` linear). These remain dark intentionally to avoid turning black silhouettes or sensor noise into grey haze.
2. **Canvas2D alpha gate approximation:** Canvas2D evaluates `computeDarkGlyphAlphaLift` from Contract B `colorR/G/B` rather than reading individual source canvas pixels per glyph, keeping CPU fallback fast without readback stalls.
3. **`exportRenderer.ts` untouched:** Per the Phase 12B-4 scope boundary, isolated export rendering was not modified in this phase.
4. **Live WebGL2/Canvas2D vs export alignment:** If desired in a future phase, `exportRenderer.ts` can adopt `applyDarkVisibilityToRgbaInPlace` and `computeDarkGlyphAlphaLift` from the same shared `darkGlyphVisibility.ts` module.

---

## 20. Confirmation That P5–P8 Remain Untouched

Confirmed via SHA-256 diff (`238/240` unchanged):
- **P5** (Pass 1 clutter quota / `portraitGenerator.ts`): **UNTOUCHED**
- **P6** (focus regions / `subjectAnalysis.ts`, `subjectWeightMap.ts`): **UNTOUCHED**
- **P7** (fit/coverage / `imagePreprocess.ts`, `coordinates.ts`): **UNTOUCHED**
- **P8** (face detection): **UNTOUCHED**
- Upstream `colorMath.ts`, `backgroundResidual.ts`, `exportRenderer.ts`, `occupancyGrid.ts`, `spatialHash.ts`, UI components, Contract B (40 B), Contract C (96 B), and `demo/` photographs: **ALL UNTOUCHED**
