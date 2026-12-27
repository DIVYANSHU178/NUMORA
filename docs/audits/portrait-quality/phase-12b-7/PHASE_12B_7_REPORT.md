# NUMORA — Phase 12B-7 Report: Portrait Fit and Coverage Optimization

**Project:** NUMORA — Generative Typography Portrait Studio  
**Root:** `C:\TOOLS\NUMORA`  
**Phase:** 12B-7 (Portrait Fit and Coverage Optimization)  
**Scope Boundary:** Phase 12B-7 only — **Phase 12B-8 has NOT been started.**  
**Final Verdict:** **PASS**

---

## 1. Executive Summary

Phase 12B-7 audited portrait fit, frame boundary containment, and spatial glyph coverage across the real production `solvePortraitTargets()` pipeline using the five canonical HDR demo photographs (`seed: 104729`, `0 EV`, `vibrance: 1.1`, background `#07080B`, `Inter 600`, `0%` background residual for pure ink/footprint measurement), across all four quality tiers (`LOW`, `MEDIUM`, `HIGH`, `ULTRA`), all four typography modes (`custom`, `words`, `letters`, `numbers`), and five crop aspect ratios (`original`, `1:1`, `4:5`, `3:4`, `16:9`).

Two concrete, reproducible fit/containment defects were identified and fixed with minimal, strictly scoped production changes:

1. **Rotated-footprint edge clipping (`145–259` clipped glyphs per render before fix):** Passes 1, 2, and 3 checked only glyph *centers* via `SpatialHashGrid.isWithinBounds(x, y)` rather than rotated bounding half-extents (`extX = |hw·cos θ| + |hh·sin θ|`, `extY = |hw·sin θ| + |hh·cos θ|`). Post-placement glyph expansion in tone-aware modes (`letters`/`numbers`) likewise checked `canPlaceFootprint()` without verifying rotated-corner containment.
2. **Contract B IEEE-754 Float32 edge overshoot (`17` center-OOB glyphs on `4:5` crop before fix):** A center placed flush on `halfW = 0.4` rounded up to `0.4000000059604645` (`+5.96e-9`) after Float32 serialization, exceeding `[-halfW, halfW]` and throwing `RangeError` during strict `SpatialHashGrid.insertFootprint()` verification.

Both defects were eliminated via a new pure helper module (`src/engine/portrait/portraitFitCoverage.ts`) and tight integration in `src/engine/portrait/portraitGenerator.ts`. After remediation:

- **`centerOutOfBounds`: `0`** across every photo, tier, mode, and crop (eliminating the `17` Float32 overshoots on `4:5`).
- **`cornerOutOfBounds`: `0`** across every photo (`157–194 → 0`), every tier (`145–206 → 0`), every mode (`custom 170 → 0`, `words 177 → 0`, `letters 259 → 0`, `numbers 227 → 0`), and every crop preset (`169–214 → 0`).
- **SAT collisions: `0`** across all runs.
- **Exact sequence fidelity:** `100%` in `custom` and `words` modes.
- **Tone-luminance correlation preserved:** `letters +0.9235 → +0.9239`, `numbers +0.8701 → +0.8704`.
- **Natural packing density preserved:** Geometric footprint coverage remained steady (`41.9–45.5%` in `custom`, `49.6%` in `letters`, `51.5%` in `numbers`), without globally shrinking glyphs, distorting proportions, or over-packing dark regions.
- **Verification gates:** `54/54` Vitest files (`404/404` tests), `4/4` Playwright E2E specs, `typecheck`, `vite build` (`1.06s`), `eslint` (`0` errors, `0` warnings), `oxlint` (`0` errors, `3` pre-existing `__numoraAnalysisRuntime` warnings), and `prettier --check` all passed.
- **SHA-256 integrity:** `247/248` baseline files unchanged, `1` modified (`portraitGenerator.ts`), `2` added (`portraitFitCoverage.ts`, `phase12b7FitCoverage.test.ts`), `0` missing.

---

## 2. Initial Investigation

Prior to editing any production file, we captured a 248-file SHA-256 baseline (`docs/audits/portrait-quality/phase-12b-7/data/integrity-before.json`), inspected the production geometry, analysis, and packing modules (`portraitGenerator.ts`, `occupancyGrid.ts`, `spatialHash.ts`, `imagePreprocess.ts`, `coordinates.ts`), and executed the baseline production audit (`scripts/run-phase12b7-audit.mjs --mode=before` → `data/audit-before.json`).

Baseline inspection confirmed:

- Canonical portrait coordinates span `[-halfW, halfW] × [-halfH, halfH]` preserving exact source/crop aspect ratio (`widthNorm = aspect >= 1 ? 1 : aspect`, `heightNorm = aspect >= 1 ? 1 / aspect : 1`).
- `SpatialHashGrid.isWithinBounds(x, y)` verifies only that the candidate center lies inside `[-halfW, halfW] × [-halfH, halfH]`.
- `OccupancyGrid` and `SpatialHashGrid` use SAT rotated-rectangle collision detection (`spacingFactor = 1.0`).
- Contract B packs `targetX` and `targetY` as IEEE-754 Float32 values.
- On the baseline run, `4:5` (`aspect = 0.8`) crashed strict post-serialization `SpatialHashGrid.insertFootprint()` verification due to Float32 rounding (`0.4 → 0.4000000059604645`). (The baseline script clamped verifier input solely to finish capturing `--mode=before` comparison metrics.)

---

## 3. Existing Coverage Limitations

Before Phase 12B-7 remediation, three distinct limitations governed fit and coverage:

1. **Boundary clipping on all four portrait edges:** Between `145` (`LOW`) and `259` (`letters HIGH`) glyphs per portrait extended past the canonical frame corners while passing center-only bounds checks.
2. **Float32 serialization boundary overshoot on non-binary fractions:** Crops such as `4:5` (`halfW = 0.4`) cannot be represented exactly in binary Float32; `17` centers placed at `±0.4` rounded outside the frame after Contract B packing.
3. **Natural 2D rotated-rectangle packing ceiling:** Under strict non-overlap SAT (`spacingFactor = 1.0`), `sequenceMaxAspect` reservation in sequence-preserving modes (`custom`/`words`), and existing glyph-size bounds (`TIER_RECOMMENDED_GLYPH_BOUNDS`), total footprint coverage saturates at ~`41–46%` (`custom`), ~`37%` (`words`), ~`50%` (`letters`), and ~`52%` (`numbers`). Pushing beyond this plateau would require overlapping glyphs, shrinking font sizes globally, or weakening P1–P6 invariants—none of which are visually desirable.

---

## 4. Metric Definitions

All metrics reported below are computed deterministically by `src/engine/portrait/portraitFitCoverage.ts` and `docs/audits/portrait-quality/phase-12b-7/scripts/run-phase12b7-audit.mjs`:

- **`analyticFootprintCoverage`:** `sum(4 · halfWidth · halfHeight) / (widthNorm · heightNorm)`, clamped to `[0, 1]`.
- **`rasterizedFootprintCoverage` (`geom`):** Fraction of a 480-px-long-edge binary mask covered by placed rotated glyph rectangles (counting overlaps once).
- **`visibleInkShare6` / `visibleInkShare12` (`ink6` / `ink12`):** Fraction of rendered portrait pixels (at `0%` background residual) exceeding luminance threshold `6/255` or `12/255` over `#07080B`.
- **`borderFootprintCoverage` (`border`):** Rasterized footprint coverage inside the outer `5%` perimeter band (`u < 0.05 || u > 0.95 || v < 0.05 || v > 0.95`).
- **`innerFootprintCoverage` (`inner`):** Rasterized footprint coverage inside the central `90% × 90%` interior.
- **`borderGlyphShare` (`bShare`):** Fraction of placed glyph centers located in the outer `5%` perimeter band.
- **`maxEmptyComponentShare` (`maxEmp`):** Largest 4-connected uncovered fraction in the rasterized footprint mask.
- **`densityCv` (`cv`):** Coefficient of variation (`stddev / mean`) across a spatial 4×4 count grid (lower = more uniform).
- **`centerOutOfBounds` (`cOOB`):** Placed targets whose decoded Float32 center falls outside `[-halfW, halfW] × [-halfH, halfH]`.
- **`cornerOutOfBounds` (`cornerOOB`):** Placed targets with any rotated footprint corner falling outside `[-halfW, halfW] × [-halfH, halfH]` (`margin = 0`).
- **`satCollisions` (`sat`):** Pairwise rotated-rectangle SAT overlaps via strict `SpatialHashGrid` verification.
- **`seqPct`:** Fraction of `custom`/`words` targets matching the exact reading-order sequence (`1` = `100.0%`).
- **`toneCorr`:** Pearson correlation between source luminance and assigned glyph `inkMass` in `letters`/`numbers` modes.

---

## 5. Root-Cause Analysis

1. **Center-only bounds validation in Passes 1, 2, and 3:**
   `portraitGenerator.ts` clamped candidate positions directly to `[-halfW, halfW] × [-halfH, halfH]` and called `spatialHash.isWithinBounds(altCx, altCy)` before inserting rotated footprints. A glyph of half-extents `(extX, extY)` centered near a frame edge always had one or two corners protruding outside the frame.
2. **Center-only bounds validation during post-placement glyph expansion:**
   In `portraitGenerator.ts`, after Passes 1–3, tone-aware assignment (`letters`/`numbers`) can swap a narrow placed glyph for a wider glyph matching local luminance. The guard at lines 1041–1048 checked `spatialHash.canPlaceFootprint(...)` (center bounds + SAT) without checking rotated-corner bounds, leaving `18` (`letters`) and `20` (`numbers`) border-clipped glyphs even after Passes 1–3 were fixed. The symmetric `!toneAssignmentEnabled` branch carried the same latent pattern.
3. **Zero margin against IEEE-754 Float32 rounding:**
   When `halfW = 0.4` (`4:5` crop), `Math.fround(0.4) = 0.4000000059604645 > 0.4`. Clamping with `margin = 0` lets `Float32Array` serialization in Contract B push edge-flush centers slightly outside the canonical frame.

---

## 6. Architecture / Strategy

To fix all three causes cleanly without touching frozen contracts, `SpatialHashGrid`, `OccupancyGrid`, renderers, or P1–P6 scoring logic:

- Create a pure, zero-dependency helper module `src/engine/portrait/portraitFitCoverage.ts` exposing:
  - `FOOTPRINT_BOUNDS_FLOAT32_EPS = 1e-6` (exceeds worst-case single-precision ULP at `0.5`, which is `~2.98e-8`, by >30× while remaining visually sub-micropixel).
  - `computeRotatedFootprintExtents(footprint)` — exact rotated rectangle AABB half-extents.
  - `isFootprintWithinBounds(cx, cy, footprint, halfWidth, halfHeight, margin?)` — strict rotated-corner containment test.
  - `clampCenterForFootprint(cx, cy, footprint, halfWidth, halfHeight, margin?)` — pulls border candidates flush into the safe interior (returning `null` if the footprint exceeds the frame).
  - `computeGeometricCoverageSummary(targets, widthNorm, heightNorm)` — analytic coverage, bounds, and 4×4 uniformity summary.
- In `portraitGenerator.ts`:
  - Passes 1, 2, and 3 call `clampCenterForFootprint(altCx, altCy, footprint, halfW, halfH)` before `spatialHash.canPlaceFootprint(...)`.
  - Both post-placement expansion branches (`toneAssignmentEnabled` and `!toneAssignmentEnabled`) guard `preferredAspect > cand.glyphAspect` with `isFootprintWithinBounds(cand.cx, cand.cy, candidateFootprint, halfW, halfH) && spatialHash.canPlaceFootprint(...)`.

This preserves every glyph's size, proportion, rotation, SAT clearance, and P1–P6 placement decision; border glyphs simply sit cleanly flush inside the portrait frame instead of clipping past it.

---

## 7. Production Changes

- **New:** [`src/engine/portrait/portraitFitCoverage.ts`](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitFitCoverage.ts)
  - Exports `FOOTPRINT_BOUNDS_FLOAT32_EPS`, `computeRotatedFootprintExtents`, `isFootprintWithinBounds`, `clampCenterForFootprint`, `computeGeometricCoverageSummary`.
  - Validates finite/non-negative inputs and rejects oversized footprints cleanly.
- **Modified:** [`src/engine/portrait/portraitGenerator.ts`](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts)
  - Imports `clampCenterForFootprint` and `isFootprintWithinBounds`.
  - Pass 1, Pass 2, and Pass 3 clamp candidate centers via `clampCenterForFootprint(...)` and increment `boundaryRejectionCount` if a footprint cannot fit inside the frame.
  - Post-placement glyph expansion checks (`preferredAspect > cand.glyphAspect`) in both `toneAssignmentEnabled` and `!toneAssignmentEnabled` branches verify `isFootprintWithinBounds(...)` prior to `spatialHash.updateFootprint(...)`.
- **New Test:** [`tests/unit/phase12b7FitCoverage.test.ts`](file:///C:/TOOLS/NUMORA/tests/unit/phase12b7FitCoverage.test.ts)
  - 5 unit/integration tests covering rotated extents, boundary rejection/clamping, empty/invalid/oversized/NaN guards, coverage summary calculation, `4:5` crop zero-clipping + determinism + 0 SAT + 100% `custom` sequence + P6 focus compatibility, and mixed-width (`I`/`M`/`W`) tone-aware border-swap zero-clipping.

---

## 8. Files Changed

Verified by SHA-256 diff ([`integrity-diff.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-7/data/integrity-diff.json)) against the 248-file baseline ([`integrity-before.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-7/data/integrity-before.json)):

| Status | Path | SHA-256 (before → after) |
|---|---|---|
| Modified | [`src/engine/portrait/portraitGenerator.ts`](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts) | `bd68fa9e9c73…` → `e002eeb714aa…` |
| Added | [`src/engine/portrait/portraitFitCoverage.ts`](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitFitCoverage.ts) | `a8bdc2c3eba9…` |
| Added | [`tests/unit/phase12b7FitCoverage.test.ts`](file:///C:/TOOLS/NUMORA/tests/unit/phase12b7FitCoverage.test.ts) | `14460021922e…` |

All other `247` files (including all P1–P6 modules, shaders, renderers, exports, UI, Contract B/C definitions, `demo/` HDR photographs, and package manifests/configs) are **byte-for-byte unchanged**.

---

## 9. Before / After 5-Photo Benchmark

Configuration: `custom` mode (`DIVYANSHU`), `HIGH` tier, `seed: 104729`, `0 EV`, `vibrance: 1.1`, `0%` background residual, `Inter 600`. Source: [`audit-before.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-7/data/audit-before.json) → [`audit-after.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-7/data/audit-after.json).

| Photo | `n` | `P1/P2/P3` | `geom` | `ink6` | `border` | `inner` | `maxEmp` | `cv` | `cOOB` | `cornerOOB` | `sat` | `ms` |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `115916053` | 8,709 → 8,642 | 1470/6645/594 → 1460/6584/598 | 42.2% → 42.8% | 29.3% → 29.2% | 44.7% → 44.4% | 41.7% → 42.5% | 57.5% → 57.0% | 0.078 → 0.075 | 0 → 0 | **170 → 0** | 0 → 0 | 818 → 899 |
| `150253971` | 7,673 → 7,547 | 846/6181/646 → 841/6110/596 | 41.6% → 41.9% | 20.8% → 20.7% | 42.7% → 43.8% | 41.4% → 41.5% | 58.3% → 58.0% | 0.099 → 0.094 | 0 → 0 | **157 → 0** | 0 → 0 | 629 → 653 |
| `055300025` | 7,291 → 7,341 | 324/6313/654 → 323/6344/674 | 45.8% → 45.5% | 21.7% → 21.5% | 45.7% → 44.7% | 45.8% → 45.7% | 54.1% → 54.4% | 0.084 → 0.090 | 0 → 0 | **159 → 0** | 0 → 0 | 668 → 717 |
| `144118461` | 8,425 → 8,448 | 1374/6507/544 → 1370/6575/503 | 42.2% → 42.2% | 28.1% → 27.9% | 43.4% → 42.9% | 41.9% → 42.0% | 57.6% → 57.6% | 0.070 → 0.082 | 0 → 0 | **194 → 0** | 0 → 0 | 819 → 847 |
| `165004180` | 8,231 → 8,143 | 1054/6573/604 → 1058/6483/602 | 43.9% → 43.6% | 30.0% → 29.5% | 43.2% → 43.2% | 44.1% → 43.7% | 55.9% → 56.3% | 0.089 → 0.099 | 0 → 0 | **186 → 0** | 0 → 0 | 749 → 788 |

Key observations: `866` total clipped border glyphs were eliminated across the five `HIGH` portraits while preserving total glyph count within `±1.6%`, `geom` within `±0.6 pp`, `ink6` within `±0.5 pp`, and `0` SAT collisions.

---

## 10. Regional Coverage Analysis

Verified regions for `IMG_20260915_115916053_HDR.jpg` (`custom HIGH`, `seed: 104729`):

| Region | `geom` (before → after) | `ink6` (before → after) |
|---|---|---|
| `Face` | 38.9% → **42.1%** | 31.6% → **32.9%** |
| `EyesGlasses` | 44.9% → 41.4% | 33.1% → 32.2% |
| `Hair` | 38.3% → **39.9%** | 33.4% → **33.7%** |
| `DarkShirt` | 38.3% → **38.7%** | 23.5% → **23.6%** |
| `WhiteTrousers` | 43.3% → 41.0% | 27.1% → 25.2% |
| `SkyClouds` | 42.1% → **43.4%** | 30.5% → **30.6%** |
| `GreenTree` | 39.8% → **40.7%** | 29.8% → 29.8% |
| `BeigeWall` | 45.5% → 45.5% | 29.9% → 29.2% |
| `OchreLedge` | 45.4% → 45.1% | 30.6% → 30.2% |

Local fluctuations (`±1–3.5 pp`) stem from deterministic PRNG branch shifts once edge glyphs are clamped flush inside the frame; `Face`, `Hair`, `DarkShirt`, `SkyClouds`, and `GreenTree` all stayed strong or increased slightly.

---

## 11. Quality-Tier Comparison

`IMG_20260915_115916053_HDR.jpg`, `custom` mode (`DIVYANSHU`), `seed: 104729`:

| Tier | Req | `n` | `P1/P2/P3` | `geom` | `ink6` | `border` | `cv` | `cOOB` | `cornerOOB` | `sat` | `ms` |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `LOW` | 6,000 | 3,828 → 3,814 | 979/2413/436 → 977/2445/392 | 42.6% → 42.8% | 33.8% → 33.5% | 45.6% → 45.5% | 0.083 → 0.088 | 0 → 0 | **145 → 0** | 0 → 0 | 244 → 317 |
| `MEDIUM` | 15,000 | 6,305 → 6,173 | 1289/4563/453 → 1256/4433/484 | 42.5% → 42.3% | 31.3% → 30.7% | 45.3% → 44.8% | 0.084 → 0.104 | 0 → 0 | **173 → 0** | 0 → 0 | 473 → 541 |
| `HIGH` | 30,000 | 8,709 → 8,642 | 1470/6645/594 → 1460/6584/598 | 42.2% → 42.8% | 29.3% → 29.2% | 44.7% → 44.4% | 0.078 → 0.075 | 0 → 0 | **170 → 0** | 0 → 0 | 682 → 730 |
| `ULTRA` | 55,000 | 12,255 → 12,358 | 2071/9120/1064 → 2065/9166/1127 | 41.1% → 41.1% | 29.2% → 29.0% | 44.3% → 43.9% | 0.098 → 0.099 | 0 → 0 | **206 → 0** | 0 → 0 | 868 → 1,000 |

Every tier preserves clean density scaling (`3,814 → 6,173 → 8,642 → 12,358` targets) with **0** center/corner OOB and **0** SAT collisions.

---

## 12. Typography-Mode Comparison

`IMG_20260915_115916053_HDR.jpg`, `HIGH` tier, `seed: 104729`:

| Mode | `n` | `P1/P2/P3` | `geom` | `border` | `cv` | `cornerOOB` | `seqPct` | `toneCorr` | `sat` | `ms` |
|---|---|---|---|---|---|---|---|---|---|---|
| `custom` | 8,709 → 8,642 | 1470/6645/594 → 1460/6584/598 | 42.2% → 42.8% | 44.7% → 44.4% | 0.078 → 0.075 | **170 → 0** | **100.0%** | — | 0 → 0 | 755 → 708 |
| `words` | 7,618 → 7,621 | 1317/5846/455 → 1299/5872/450 | 36.8% → 36.9% | 39.0% → 39.1% | 0.078 → 0.083 | **177 → 0** | **100.0%** | — | 0 → 0 | 691 → 694 |
| `letters` | 11,823 → 11,786 | 1892/8794/1137 → 1908/8529/1349 | 49.2% → 49.6% | 51.1% → 51.6% | 0.188 → 0.186 | **259 → 0** | — | **0.9235 → 0.9239** | 0 → 0 | 873 → 924 |
| `numbers` | 11,682 → 11,662 | 1967/8434/1281 → 1986/8291/1385 | 51.2% → 51.5% | 54.0% → 53.5% | 0.098 → 0.098 | **227 → 0** | — | **0.8701 → 0.8704** | 0 → 0 | 779 → 807 |

**Important verification catch:** An initial post-fix run guarded only Passes 1–3, which reduced `letters`/`numbers` `cornerOOB` from `259 → 18` and `227 → 20` because the post-placement tone-aware swap expanded narrow border glyphs to wider ones. Adding `isFootprintWithinBounds(...)` to both post-placement expansion checks in `portraitGenerator.ts` (lines 1041–1071) reduced every single mode to **`cornerOOB = 0`** with zero loss in `toneCorr` (both improved by `+0.0003–0.0004`).

---

## 13. Focus-Region Compatibility

Focus-region prioritization (`src/engine/portrait/focusRegions.ts`) was untouched (`SHA-256` identical) and verified post-Phase-12B-7 through three suites (without mutating Phase 12B-6's historical evidence under `docs/audits/portrait-quality/phase-12b-6/`):

- [`tests/unit/phase12b7FitCoverage.test.ts`](file:///C:/TOOLS/NUMORA/tests/unit/phase12b7FitCoverage.test.ts): Verified active `focusRegions` alters placement deterministically while maintaining non-empty, collision-free output.
- [`tests/unit/phase12b6FocusRegions.test.ts`](file:///C:/TOOLS/NUMORA/tests/unit/phase12b6FocusRegions.test.ts) (`6/6` passed): Verified bit-exact baseline when `focusRegions` is empty, focused-region boost when active, `0` SAT collisions, and `100%` `custom`/`words` sequence fidelity.
- [`tests/e2e/phase12b6FocusRegions.spec.ts`](file:///C:/TOOLS/NUMORA/tests/e2e/phase12b6FocusRegions.spec.ts) (`passed`, `4.8s`): Verified full interactive create/edit/prioritize/remove/reset/clear-on-crop UI flow.

---

## 14. Crop & Aspect-Ratio Results

`IMG_20260915_115916053_HDR.jpg`, `custom` mode (`DIVYANSHU`), `HIGH` tier, `seed: 104729`:

| Preset | Aspect | `n` | `geom` | `border` | `inner` | `cOOB` | `cornerOOB` | `cv` | `sat` | `ms` |
|---|---|---|---|---|---|---|---|---|---|---|
| `original` | 0.7500 | 8,709 → 8,642 | 42.2% → 42.8% | 44.7% → 44.4% | 41.7% → 42.5% | 0 → 0 | **170 → 0** | 0.078 → 0.075 | 0 → 0 | 691 → 798 |
| `1:1` | 1.0000 | 10,771 → 10,814 | 40.7% → 40.8% | 43.2% → 43.2% | 40.1% → 40.3% | 0 → 0 | **169 → 0** | 0.073 → 0.076 | 0 → 0 | 751 → 830 |
| `4:5` | 0.8000 | 9,068 → 9,049 | 42.1% → 42.3% | 44.7% → 44.6% | 41.5% → 41.7% | **17 → 0** | **196 → 0** | 0.070 → 0.078 | 0 → 0 | 716 → 733 |
| `3:4` | 0.7500 | 8,709 → 8,642 | 42.2% → 42.8% | 44.7% → 44.4% | 41.7% → 42.5% | 0 → 0 | **170 → 0** | 0.078 → 0.075 | 0 → 0 | 757 → 731 |
| `16:9` | 1.7778 | 7,170 → 7,193 | 42.8% → 42.1% | 44.7% → 44.5% | 42.4% → 41.5% | 0 → 0 | **214 → 0** | 0.072 → 0.082 | 0 → 0 | 701 → 757 |

Note: `4:5` (`halfW = 0.4`) resolved all **`17` Float32 center-OOB** overshoots in addition to all **`196` corner-OOB** glyphs.

---

## 15. Visual Inspection Findings

Visual inspection at high resolution was performed on:

- [`comparison-sheets/coverage-baseline-5-photos.png`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-7/comparison-sheets/coverage-baseline-5-photos.png)
- [`comparison-sheets/before-after-5-photos-footprint.png`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-7/comparison-sheets/before-after-5-photos-footprint.png)
- [`comparison-sheets/before-after-115916053-portrait.png`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-7/comparison-sheets/before-after-115916053-portrait.png)

*(The final `portraitGenerator.ts` edit affects only post-placement widening in `letters`/`numbers`; `115916053` `custom` remains byte-identical with hash `5d6e7b4bb208838dfbe4a50706f5acdebd84f7e5dcba1f87de449983367230d6`, so the `custom` comparison sheets match the final code byte-for-byte.)*

Findings:
- Outer portrait edges across all five photographs are crisp, flush, and unclipped with no protruding corner rectangles.
- Facial features, hair boundary, dark shirt, green foliage, sky clouds, and ochre ledge show zero visual regression.
- No artificial border band, density spike, or dark halo was introduced around the frame edge.

---

## 16. Determinism Evidence

- `audit-after.json` confirms `deterministic: true` on `IMG_20260915_115916053_HDR.jpg` (`HIGH custom`, `seed: 104729`, SHA-256 `5d6e7b4bb208838dfbe4a50706f5acdebd84f7e5dcba1f87de449983367230d6`).
- `3:4` matches `original` byte-for-byte (`5d6e7b4bb208…`).
- Final output hashes across all suites:
  - Demo photos: `115916053: 5d6e7b4bb208`, `150253971: b0df2db8dea7`, `055300025: 97669eb2fbaa`, `144118461: 38d0649e3952`, `165004180: ff0c4946e104`.
  - Tiers: `LOW: 32848e47f297`, `MEDIUM: c35a2e5013fe`, `HIGH: 5d6e7b4bb208`, `ULTRA: f4c21985212c`.
  - Modes: `custom: 5d6e7b4bb208`, `words: 53dd44f325e8`, `letters: 1b0a3d5945ea`, `numbers: fa5037ca18e1`.
  - Crops: `original: 5d6e7b4bb208`, `1:1: f610e3c59096`, `4:5: 75e5f2e9dee8`, `3:4: 5d6e7b4bb208`, `16:9: 25406e4505c8`.
- `phase12b7FitCoverage.test.ts` asserts byte-identical Contract B buffers across repeat runs.

---

## 17. Runtime / Memory Impact

- **Solve time:** Minor increase of `+24–81 ms` across the 5 `HIGH` photos (`653–899 ms` total), `+48–73 ms` on `LOW`/`MEDIUM`/`HIGH` tiers, and `+132 ms` on `ULTRA` (`868 → 1,000 ms`). On `custom` mode warm-cache re-runs, solve time remained `~708–730 ms`. This delta comes from computing `clampCenterForFootprint` (two trig calls already reused via footprint math) and testing SAT on clamped border candidates instead of exiting/overflowing.
- **Memory:** Zero new persistent buffers or allocations inside `portraitGenerator.ts`. `computeRotatedFootprintExtents` and `clampCenterForFootprint` return tiny ephemeral value objects only.

---

## 18. Automated Test Results

All checks executed after the final production edit:

- **`npm test` (Vitest):** **54/54 test files passed, 404/404 tests passed** (`19.21s`), including new [`phase12b7FitCoverage.test.ts`](file:///C:/TOOLS/NUMORA/tests/unit/phase12b7FitCoverage.test.ts) (`5/5`, `1249ms`).
- **Playwright E2E:** **4/4 passed** (`25.6s`):
  - `tests/e2e/phase12b6FocusRegions.spec.ts` (`4.8s`)
  - `tests/e2e/phase3.spec.ts` (`3.7s`)
  - `tests/e2e/phase4bToneAssignment.spec.ts` (`12.8s`)
  - `tests/e2e/smoke.spec.ts` (`394ms`)
- **`npm run typecheck`:** PASS (`0` errors, `tsconfig.json` + `tsconfig.node.json`).
- **`npm run build`:** PASS (`vite build`, `1.06s`).
- **`npx eslint src tests`:** PASS (`0` errors, `0` warnings).
- **`npx oxlint src tests`:** PASS (`0` errors; `3` pre-existing `__numoraAnalysisRuntime` underscore-dangle warnings in `src/workers/analysis.worker.ts` and `tests/e2e/workerShutdown.spec.ts`).
- **`npx prettier --check src tests`:** PASS (`All matched files use Prettier code style!`).

---

## 19. P1–P6 Regression Results

All prior phase unit suites passed inside the full Vitest run (`54/54`, `404/404`):

- **P1 (`phase12b1GlyphToneAndMode.test.ts`):** `15/15` passed (tight-box `inkMass`, tone polarity, exact `custom`/`words` sequence).
- **P2 (`phase12b2AcceptanceAndSaliency.test.ts`):** `6/6` passed (luminance-debiased saliency, Pass 2 acceptance).
- **P3 (`phase12b3MultiRoundPass3.test.ts`):** `11/11` passed (multi-round rotation-aware Pass 3, exhaustion skipping, `toneCorr`).
- **P4 (`phase12b4DarkGlyphVisibility.test.ts`):** `8/8` passed (dark-neutral visibility; shader/fallback untouched).
- **P5 (`phase12b5Pass1Anchors.test.ts`):** `5/5` passed (structure-tensor Pass 1 allocation; module untouched).
- **P6 (`phase12b6FocusRegions.test.ts` + E2E):** `6/6` unit + `1/1` E2E passed (focus-region UI & solver untouched).

---

## 20. Known Limitations

1. **Natural 2D rotated-rectangle packing ceiling (~41–46% `custom`, ~37% `words`, ~50–52% `letters`/`numbers`):** Raising footprint coverage further under strict non-overlap SAT would require smaller glyphs, relaxed spacing, or dropping `sequenceMaxAspect` reservation, each of which degrades readability or violates P1 invariants.
2. **Dark-scene visible ink share (`ink6 ~20.7–21.5%` on `150253971`/`055300025` at `0%` background residual):** Expected at `0%` residual because large areas are genuinely dark foliage/night shadows; CF-04B's default `15%` background residual and P4's dark-glyph visibility lift address live perception separately.
3. **Modest solve-time increase (`+24–132 ms`):** Clamping border candidates triggers slightly more SAT evaluations on `HIGH`/`ULTRA`; total generation remains `~0.73s` (`HIGH`) and `~1.00s` (`ULTRA`) inside the Web Worker.
4. **Pre-existing `oxlint` warnings:** `3` unchanged `__numoraAnalysisRuntime` underscore-dangle warnings in `src/workers/analysis.worker.ts` and `tests/e2e/workerShutdown.spec.ts`.
5. **No automatic face/eye/landmark detection:** Intentionally deferred outside Phase 12B-7 scope (reserved for Phase 12B-8 only if explicitly authorized).

---

## 21. Scope-Integrity Report

- **Phase boundary strictly observed:** Only portrait fit, rotated-footprint boundary containment, Float32 serialization safety, and analytic coverage helpers were added/modified.
- **No Phase 12B-8 work performed:** No face detection, eye/landmark detection, segmentation, or external models/assets were added.
- **No protected files touched:** `imageAnalysis.ts`, `pass1AnchorAllocation.ts`, `focusRegions.ts`, `toneAwareAssignment.ts`, `glyphRasterRuntime.ts`, `occupancyGrid.ts`, `spatialHash.ts`, `darkGlyphVisibility.ts`, `shaders.ts`, `canvas2dFallbackRenderer.ts`, `exportRenderer.ts`, `colorMath.ts`, UI components, Contract B/C definitions, historical audit folders (`phase-12b-1` through `phase-12b-6`), all 5 `demo/` photographs, and `package.json`/configs are SHA-256 unchanged.
- **No external network requests, no dependency changes, no Git mutations** (workspace is not a Git repository).

---

## 22. Final Verdict

**PASS**

Phase 12B-7 eliminated both verified portrait-fit defects across the entire real production pipeline (`centerOutOfBounds = 0`, `cornerOutOfBounds = 0`, `satCollisions = 0` across all 5 demo photographs, 4 quality tiers, 4 typography modes, and 5 crop aspect ratios), preserved natural density, regional quality, determinism, and every P1–P6 invariant, and passed every automated test, E2E, typecheck, build, lint, and format gate.

**Stopped cleanly after Phase 12B-7. Awaiting explicit authorization before any further phase (including Phase 12B-8).**
