# NUMORA — Phase 12A: Subject vs. Background Allocation Analysis

## 1. The Surprising Allocation Split: Target Count vs. Structural Priority vs. Visible Ink

A naive reading of `targetShare / areaFrac` (`allocRatio`) looks deceptively balanced (`0.85×–1.26×`) because `OccupancyGrid` + `StratifiedProposalSampler` spread Pass 2 proposals evenly across the canvas. **True visual priority is determined by Pass 1 structural anchors, glyph size, and effective visibility (`alpha × sourceRGB`)** — and that is wildly skewed toward background foliage and bright sky!

### Portrait Photo (`IMG_20260915_115916053_HDR.jpg @ HIGH`, `10,172` targets)

| Region | Area | Pass 1 Anchors | **Share of ALL Pass 1 Anchors** | Pass 2 | Pass 3 | `subW` | `vis0` | `gap0` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`GreenTree` (background)** | 24.0% | **1,437** | **54.8%** | 1,298 | 42 | **0.507** | 30.3% | 66.9% |
| **`SkyClouds` (background)** | 22.5% | **440** | **16.8%** | 1,796 | 53 | 0.326 | 28.9% | 69.5% |
| `DarkShirt` (subject) | 11.4% | 254 | 9.7% | 872 | 32 | **0.177** | **9.5%** | **89.0%** |
| `OchreLedge` (background) | 14.9% | 131 | 5.0% | 1,145 | 44 | 0.080 | 33.9% | 64.0% |
| **`Face` (subject)** | **1.9%** | **105** | **4.0%** | 98 | 2 | 0.417 | 33.0% | 64.0% |
| `BeigeWall` (background) | 10.4% | 75 | 2.9% | 841 | 43 | 0.220 | 31.3% | 67.1% |
| `WhiteTrousers` (subject) | 3.9% | 57 | 2.2% | 294 | 12 | 0.279 | 26.3% | 71.7% |
| `Hair` (subject) | 0.7% | 42 | 1.6% | 29 | 1 | 0.446 | 30.8% | 66.6% |
| **`EyesGlasses` (subject)** | **0.5%** | **17** | **0.65%** | 26 | 1 | 0.372 | 33.8% | 62.1% |

**79.5% of Pass 1 structural anchors** go to the **background** (`GreenTree` + `SkyClouds` + `OchreLedge` + `BeigeWall`), while **`Face` + `EyesGlasses` + `Hair`** receive only **`6.3%`** combined (and `EyesGlasses` gets **0.65%**)!

---

## 2. Why Sky & Bright Regions Beat Dark Subjects by `8.5×–13.3×`

Three distinct code mechanisms stack in favour of bright sky and textured background:

1. **Luminance term in `saliency` ([imageAnalysis.ts](file:///C:/TOOLS/NUMORA/src/engine/image/imageAnalysis.ts#L593-L597)):**
   ```ts
   const base = 0.42 * edgeMagnitude + 0.28 * dog + 0.2 * localContrast + 0.1 * luminanceSmooth;
   ```
   A flat bright white cloud (`lum = 0.90`) gets `+0.09` free saliency even with zero edges!
2. **Inverted Pass 2 acceptance probability ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L518-L524)):**
   ```ts
   const baseAcceptProb =
     lum >= 0.035 || sal >= 0.14
       ? clamp(0.18 + 0.55 * sal + 0.42 * lum, 0.12, 1.0)
       : validated.backgroundFillBias; // default 0.06
   ```
   **Measured Pass 2 acceptance probabilities across all 5 demo photos (`HIGH`):**

| Photo | Dark Pixels (`lum < 0.035`) | Bright Pixels (`lum > 0.50`) | Mean Accept (Dark) | Mean Accept (Bright) | **Bright / Dark Ratio** |
|---|---:|---:|---:|---:|---:|
| `115916053` | 9.7% | 32.2% | 0.044 | **0.439** | **9.9×** |
| `150253971` | 45.8% | 31.4% | 0.042 | **0.395** | **9.4×** |
| `055300025` | 38.9% | 5.6% | 0.055 | **0.466** | **8.5×** |
| `144118461` | 14.8% | 25.5% | 0.053 | **0.464** | **8.7×** |
| `165004180` | 14.1% | 15.2% | 0.044 | **0.581** | **13.3×** |

3. **Pass 3 repeats the exact same `shadowCutoff` rejection** ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L624-L634)), rejecting `~94%` of dark-interior gap proposals (`backgroundFillBias = 0.06`).
4. **High-frequency background texture dominates `SubjectWeightMap`:** On `150253971` and `165004180`, cloud rims and leaf clusters glow red (`0.7–1.0`) while coherent foreground bodies remain dim (`0.05–0.18`). On `055300025`, `subConf` drops to **`0.371`** (`HIGH`) / **`0.32`** (`ULTRA`) because smooth dawn gradients have weak edges.

---

## 3. All 4 Non-Portrait Landscape Photos Confirm the Same Bias (`HIGH`)

- **`150253971`:** `SkyClouds` (`33.9%` area) takes `37.0%` targets (`1.09×`), **`34.2%` visible**, while `DarkFoliage` (`42.8%` area) drops to **`6.9%` visible (`92.4%` gap)**!
- **`055300025`:** `SmoothSky` (`40.0%` area) achieves **`33.6%` visible**, `OrangeHorizon` gets `1.17×` (`258/455 = 56.7%` of ALL Pass 1 anchors!), while `DarkFoliage` (`28.0%` area) is **`0.0%` visible (`99.9%` gap)**!
- **`144118461`:** `CloudySky` (`40.0%` area) captures `839/2249` Pass 1 anchors (`37.3%`, `29.5%` visible), while `DenseTrees` stays at **`17.8%` visible (`77.2%` gap)**!
- **`165004180`:** `CloudsMid` (`42.1%` area) captures **`1,336/1,824 = 73.2%` of ALL Pass 1 anchors** (`33.6%` visible), while `YellowGreenField` (`21.0%` area) receives **0 Pass 1 anchors** and only **`14.5%` visible (`80.1%` gap)**!

## 4. `subjectFocusBias` Probe Result
Disabling the centre prior (`subjectFocusBias: 0.25 → 0.0`) on `115916053` **slightly increased** placed targets (`10,172 → 10,745`, `Pass 1: 2,622 → 3,572`, `Face: 205 → 216`, `EyesGlasses: 44 → 54`) because the person stands **off-centre on the left (`x ≈ 0.13–0.42`)**, so the centre focus prior was actually **penalising the human subject** in favour of the centre tree/sky edge!
