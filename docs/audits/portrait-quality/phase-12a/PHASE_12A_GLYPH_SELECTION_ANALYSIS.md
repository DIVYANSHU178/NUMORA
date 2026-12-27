# NUMORA — Phase 12A: Glyph Selection & Ink-Mass Analysis

## 1. Confirmed Defect: `inkMass` Formula Mismatch (`contracts.ts` vs `glyphRasterRuntime.ts`)

[contracts.ts](file:///C:/TOOLS/NUMORA/src/types/contracts.ts#L141) defines `inkMass` as:
> *"Actual rasterized ink-area estimate normalized by the tight glyph box."*

However, [glyphRasterRuntime.ts](file:///C:/TOOLS/NUMORA/src/engine/typography/glyphRasterRuntime.ts#L358-L359) actually computes:
```ts
const inkMass =
  boxSize > 0 ? Math.min(1, Math.max(0, ink.inkPixelCount / (boxSize * boxSize))) : undefined;
```
Dividing by the square measurement canvas **`boxSize² = 128²`** instead of the tight glyph bbox `visualWidthPx × visualHeightPx` completely inverts the ranking of narrow vs. wide glyphs!

### Measured Preflight Table (`DIVYANSHU`, `Inter 600`, `64 px`)

| Char | Width (px) | Height (px) | Aspect (`w/h`) | Current `inkMass` (`/ 128²`) | True `tightFill` (`/ (w×h)`) | Rank Change |
|---|---:|---:|---:|---:|---:|---|
| **`I`** | 9 | 45 | **0.200** | **0.0247 (LOWEST)** | **1.000 (HIGHEST!)** | Inverted (#9 → #1) |
| **`Y`** | 38 | 45 | 0.844 | 0.0398 | 0.381 | #8 → #9 |
| **`S`** | 30 | 47 | 0.638 | 0.0471 | 0.548 | #7 → #5 |
| **`V`** | 41 | 45 | 0.911 | 0.0481 | 0.427 | #6 → #8 |
| **`A`** | 43 | 45 | 0.956 | 0.0533 | 0.452 | #5 → #7 |
| **`U`** | 37 | 46 | 0.804 | 0.0549 | 0.528 | #4 → #6 |
| **`H`** | 37 | 45 | 0.822 | 0.0580 | 0.571 | #3 → #3 |
| **`D`** | 39 | 45 | 0.867 | 0.0618 | 0.577 | #2 → #2 |
| **`N`** | 39 | 45 | 0.867 | **0.0696 (HIGHEST)** | **0.650** | #1 → #1 (Wait: #2 behind `I`) |

*(For portrait reconstruction on a dark background, dividing by `boxSize²` accidentally favours **more total ink pixels** for dark tones — **WAIT**, that's actually backwards for a **dark** background! On `#07080B`, **bright** pixels need **high ink mass** to preserve brightness, and **dark** pixels need **low ink mass**! See §2 below!)*

---

## 2. Inverted Dark-Background Tone Mapping & Letter Monotony

Look at [toneAwareAssignment.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/toneAwareAssignment.ts#L76-L80):
```ts
const desiredMass =
  pool.weighted[pool.weighted.length - 1]!.inkMass +
  (pool.weighted[0]!.inkMass - pool.weighted[pool.weighted.length - 1]!.inkMass) * lum;
```
- **`lum = 0` (black)** → picks **highest `inkMass`** (`N`, `D`, `H` — wide, thick letters!).
- **`lum = 1` (white)** → picks **lowest `inkMass`** (`I`, `Y`, `S`, `V` — skinny, sparse letters!).

### Resulting Glyph Distribution (`115916053 @ HIGH`, `10,172` placed)

| Char | Count | Share | Mean Source Lum | Mean Target Alpha | Visual Location |
|---|---:|---:|---:|---:|---|
| **`S`** | 1,990 | **19.6%** | 0.569 | 0.992 | Bright sky, clouds, white lanyard |
| **`H`** | 1,567 | **15.4%** | 0.243 | 0.752 | Ochre ledge, tree shadows, lower face |
| **`D`** | 1,561 | **15.3%** | 0.122 | 0.474 | **Face, glasses, dark shadows** |
| **`Y`** | 1,163 | **11.4%** | 0.687 | 0.996 | Bright clouds & highlights |
| **`U`** | 1,126 | **11.1%** | 0.301 | 0.825 | Midtones & wall |
| **`N`** | 807 | 7.9% | **0.044** | **0.248** | **Darkest shirt, hair, deep shadows** |
| **`V`** | 762 | 7.5% | 0.476 | 0.977 | Sky & bright leaves |
| **`A`** | 622 | 6.1% | 0.380 | 0.901 | Mid-bright transitions |
| **`I`** | 574 | **5.6%** | **0.834** | **0.997** | Pure white clouds & highlights |

**Consequences clearly visible in [phase12a-115916053-face-and-dark-crops.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/regional-crops/phase12a-115916053-face-and-dark-crops.png):**
1. **Inverted contrast on `#07080B`:** High-brightness white clouds get skinny **`I` / `Y` / `S`**, leaving huge dark gaps right where bright photographic areas belong (`SkyClouds`: `ink05 = 29.6%`, `gap0 = 69.5%`!), while pitch-dark shadows get wide heavy **`N` / `D` / `H`** at near-zero alpha (`DarkShirt`: `ink05 = 39.6%`, `vis0 = 9.5%`)! **Flipping tone mapping on dark backgrounds** (more ink on mid/bright regions, less on true shadows) directly increases visible sky/face density and reduces perceived black gaps!
2. **Contract contradiction (`characterSourceMode` ignored):** [contracts.ts](file:///C:/TOOLS/NUMORA/src/types/contracts.ts#L127) documents: *"tone assignment is disabled for custom/words modes."* Yet [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L814-L840) calls `selectToneAwareGlyph()` unconditionally — making the user's custom name **`DIVYANSHU` completely unreadable** and creating monotonous patches of `D/H/N` on faces and `S/Y/V` in skies.

---

## 3. Character-Pool Probe Comparison (`115916053 @ HIGH`)

| Character Pool | Placed | Pass `[1, 2, 3]` | BBox Union | Ink `>0.05` | Ink Mean α | Vis0 `>0.02` | Vis15 `>0.02` | Gap0 | LostGap |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| **`DIVYANSHU`** (baseline) | 10,172 | `[2622, 7279, 271]` | 50.6% | 33.7% | 18.8% | 26.3% | 34.4% | 55.4% | 47.2% |
| `ABCDEFGHIJKLMNOPQRSTUVWXYZ` | 9,152 | `[2459, 6461, 232]` | 50.5% | 34.1% | 19.1% | 28.0% | 36.1% | 54.6% | 46.4% |
| `0123456789` | 11,592 | `[3049, 8186, 357]` | 49.6% | 34.2% | 19.0% | 26.7% | 35.6% | 54.0% | 45.9% |
| **`M`** (single wide solid glyph) | 7,773 | `[2049, 5561, 163]` | **53.8%** | **41.8%** | **23.8%** | **34.4%** | **42.8%** | **47.6%** | **39.5%** |
| **`I`** (single narrow glyph) | **24,973** | `[7933, 15467, 1573]` | 36.7% | **42.9%** | 21.1% | 31.1% | 41.2% | **46.6%** | **38.7%** |

**Insight:** `pool_M` drops `gap0` by **`-7.8 pp`** (`55.4% → 47.6%`) and boosts `vis0` by **`+8.1 pp`** (`26.3% → 34.4%`) *with 24% fewer glyphs*! That proves **intra-glyph ink fill & dark-background polarity** are massive levers alongside packing density.
