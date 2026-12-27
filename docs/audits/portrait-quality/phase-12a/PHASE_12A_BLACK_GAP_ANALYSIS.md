# NUMORA — Phase 12A: Black-Gap & Visual Density Analysis

## 1. Core Distinction: Four Different Coverage Metrics

A central Phase 12A finding is that **geometric glyph occupancy, rasterized glyph ink, and visible composited coverage diverge dramatically**, and treating background residual as a substitute for typography masks the real gap problem:

| Metric (`115916053 @ HIGH`) | Full Canvas | Portrait Interior (excl. `11.64%` border)* | Meaning |
|---|---:|---:|---|
| **Geometric BBox Union** | **50.6%** | ~57.2% | Union of rotated glyph bounding boxes |
| **Rasterized Glyph Ink (`alpha > 0.05`)** | **33.7%** | ~38.1% | Pure white glyphs ignoring source colour/alpha |
| **Rasterized Ink Mean Alpha** | **18.8%** | ~21.3% | Average effective glyph-mask opacity across image |
| **Visible Composited (`0%` residual, `Δlum > 0.02`)** | **26.3%** | ~29.8% | Pixels actually distinguishable from `#07080B` |
| **Visible Composited (`15%` residual, `Δlum > 0.02`)** | **34.4%** | ~38.9% | With CF-04B residual (not typography!) |
| **Gap Fraction (`0%` residual, maxRGB Δ `<= 0.03`)** | **55.4%** | ~49.5% | Visually indistinguishable from `#07080B` |
| **Genuinely Dark Original (`origLum < 0.025`)** | **9.2%** | ~10.4% | Dark in source photograph |
| **Lost-Image Gap (`gap0` & `origLum >= 0.025`)** | **47.2%** | ~40.2% | **Image information lost in black gaps** |

\* `DEFAULT_PORTRAIT_FIT_COVERAGE = 0.94` in [coordinates.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/coordinates.ts#L10) leaves an empty `#07080B` frame covering `1 - 0.94² = 11.64%` of the canvas (`~3%` per side).

---

## 2. Why `DarkShirt` Looks Empty Despite 1,158 Placed Glyphs

**Crucial discovery (prevented a false root-cause diagnosis):**

On `IMG_20260915_115916053_HDR.jpg @ HIGH`, the `DarkShirt` region (`11.4%` of canvas) actually receives:
- **`1,158` placed targets** (`11.4%` share, **`allocRatio = 1.00x`** — exact area parity!)
- **`39.6%` rasterized ink coverage (`alpha > 0.05`)** — *higher* than `SkyClouds` (`29.6%`) and `GreenTree` (`34.9%`)!

Yet visually ([phase12a-115916053-face-and-dark-crops.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/regional-crops/phase12a-115916053-face-and-dark-crops.png), row 3), the shirt interior is **nearly solid pitch black**, with **`89.0%` black gap** and only **`9.5%` visible coverage**!

**Three interacting causes explain this:**
1. **Low `targetAlpha` on dark neutrals:** Mean `targetAlpha` across `DarkShirt` is **`0.230`** (skewed upward by the bright white lanyard; inside the charcoal fabric itself `origLum ≈ 0.008–0.025`, giving `targetAlpha ≈ 0.03–0.12`). CF-03 intentionally suppresses chroma-lift on low-saturation charcoal fabric.
2. **Dark `source.rgb` × low `targetAlpha` collapses into `#07080B`:** In [shaders.ts](file:///C:/TOOLS/NUMORA/src/engine/renderer/shaders.ts#L127-L133), `fragColor = vec4(rgb * outAlpha, outAlpha)`. A charcoal pixel (`sRGB ~28/255`) at `outAlpha = 0.10` blended over `#07080B` (`7,8,11`) yields `~9/255` — **invisible**.
3. **Contract B's shadow toe-lift is bypassed:** [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L793-L804) computes a shadow RGB toe-lift into Contract B (`rSrgb/gSrgb/bSrgb`), but WebGL2 `uUseSourceTexture > 0.5` samples raw `source.rgb` and **completely ignores Contract B RGB**.

Same pattern across the dark foliage regions of the other demo photos:
- `150253971` `DarkFoliage`: `3,837` targets (`0.98x`), `35.7%` ink mask → **`6.9%` visible, `92.4%` gap**!
- `055300025` `DarkFoliage`: `2,106` targets (`0.99x`), `37.0%` ink mask → **`0.0%` visible, `99.9%` gap**!
- `165004180` `YellowGreenField`: `1,596` targets (`0.85x`), `35.8%` ink mask → **`14.5%` visible, `80.1%` gap**!

---

## 3. Connected-Component Gap Statistics (`HIGH`, `0%` residual, half-res analysis grid)

| Photo | Gap0 % | OrigDark % | LostGap % | Components | Largest CC % | Mean CC px | p50 CC px | p90 CC px | p99 CC px | Glyph/Bg Contrast |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `115916053` | 55.4% | 9.2% | **47.2%** | 4,380 | **31.2%** | 21.8 | 2 | 19 | 137 | 2.93:1 |
| `150253971` | 74.0% | 45.6% | **30.7%** | 1,896 | **63.3%** | 67.5 | 2 | 15 | 130 | 3.52:1 |
| `055300025` | 70.1% | 38.5% | **32.0%** | 2,122 | **52.4%** | 57.1 | 3 | 21 | 198 | 2.37:1 |
| `144118461` | 60.0% | 14.2% | **49.3%** | 3,441 | **41.5%** | 30.1 | 2 | 14 | 127 | 2.95:1 |
| `165004180` | 55.3% | 10.1% | **46.6%** | 3,900 | **29.9%** | 24.5 | 2 | 18 | 146 | 2.59:1 |

Full per-component stats for all 20 runs are stored verbatim in [PHASE_12A_METRICS_SUMMARY.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/PHASE_12A_METRICS_SUMMARY.json).  
**Key takeaway:** Rather than isolated tiny inter-glyph gaps, **one massive connected black region covers 30–63% of every single image**, uniting the outer margin, dark clothing/foliage, and empty inter-glyph channels into a dominant dark field.

---

## 4. Placement Rejection & Collision Funnel (`HIGH`, `30,000` requested)

| Photo | Placed | Pass `[1, 2, 3]` | Collision Rejections | Exhausted Candidates | Budget-Limited? |
|---|---:|---|---:|---:|---|
| `115916053` | **10,172** (33.9%) | `[2622, 7279, 271]` | **321,070** | **67,578** | **Yes** |
| `150253971` | **9,133** (30.4%) | `[1484, 7293, 356]` | 171,167 | 34,482 | Yes |
| `055300025` | **7,562** (25.2%) | `[455, 6750, 357]` | 128,060 | 24,150 | Yes |
| `144118461` | **9,507** (31.7%) | `[2249, 6944, 314]` | 280,970 | 58,144 | Yes |
| `165004180` | **8,966** (29.9%) | `[1824, 6838, 304]` | 242,472 | 50,005 | Yes |

### Why BBox Union Stops at ~50% (Strict Non-Overlap Geometry Limit)
1. **Strict rectangular OBB non-overlap (`spacingFactor >= 1.0`)**: Even optimal random sequential adsorption (RSA) of rotated rectangles plateaus near **50–55% packing fraction**. Once Pass 1 + Pass 2 sprinkle ~9,000 glyphs across the canvas, remaining voids are narrower than `sMin = 0.005` (`4.8 px` at `960 px` height) wide × `aspect` rectangles.
2. **Pass 3 adds only `271–357` targets** (`2.7–4.7%` of final count!) despite `16,000` gap queries, because `freeWindowThreshold: 0.85` + `sMin` floor + `rotation: 0` cannot fit into the remaining triangular/irregular gaps left by Pass 1–2 rotated glyphs.
3. **Config slider probe proves sliders cannot break the wall:**

| Probe (`115916053 @ HIGH`) | Placed | BBox | Ink `>0.05` | Vis0 `>0.02` | Gap0 | LostGap | DarkShirt Gap0 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline (`floor=0.08, bias=0.06`) | 10,172 | 50.6% | 33.7% | 26.3% | 55.4% | 47.2% | 89.0% |
| `floor=0.25, fillBias=0.25` | 10,086 | 50.8% | 33.8% | 28.0% | **54.7%** | **46.7%** | **87.1%** |
| `subjectFocusBias=0.0` | 10,745 | 49.8% | 33.2% | 26.2% | 55.4% | 47.2% | 88.9% |
| `Pool: M` (wide solid glyph) | 7,773 | **53.8%** | **41.8%** | **34.4%** | **47.6%** | **39.5%** | 87.1% |
| `Pool: I` (narrow glyph) | **24,973** | 36.7% | **42.9%** | 31.1% | **46.6%** | **38.7%** | 86.4% |

*(Note: `pool_I`'s `ink05 = 42.9% > bbox = 36.7%` reflects 1px bilinear/AA fringe expansion across `24,973` thin vertical stems + 128px atlas raster aspect vs 64px preflight; its `inkMean = 21.1%` is still lower than `pool_M`'s `23.8%`.)*
