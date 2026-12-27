# NUMORA — Phase 12B-5 (P5) Implementation Report
## Pass 1 Structural Anchor and Foliage/Clutter Allocation

**Project root:** `C:\TOOLS\NUMORA`  
**Phase:** Phase 12B-5 (P5 only)  
**Date:** 2026-12-27  
**Status:** Complete — ready for review and approval before P6

---

## 1. Overall Verdict

**`PASS WITH LIMITATIONS`**

Phase 12B-5 removes isotropic repetitive texture clutter (dense leaf canopy interiors) from Pass 1 Priority-0 structural anchors using a generalizable, O(N), rotation-invariant structure-tensor orientation-coherence filter (`coh >= 0.62 || edge >= 0.80`) with coherence-weighted deterministic ordering. It cuts repetitive foliage P0 anchors roughly in half while keeping coherent human, garment, architectural, horizon, and tree-silhouette contours crisp — improving visual clarity and actually increasing `Face` / `Hair` / `DarkShirt` share of P0 anchors, with `0` SAT collisions, `100.0%` exact `custom`/`words` sequence fidelity, and byte-identical determinism.

Minor documented trade-offs: total glyph counts decrease slightly (`-0.3%` to `-3.7%` in `custom HIGH`) because Pass 2 places slightly larger, cleaner mid-tone glyphs inside foliage interiors instead of crushed `sMin` Pass 1 micro-confetti; `EyesGlasses` remains bounded by its tiny `0.5%` spatial area and `HIGH` glyph size floor (future P6/P8 scope).

---

## 2. Actual Pass 1 Architecture

In [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts) (pre-P5):
1. `pass1Cap = Math.floor(0.3 * requestedTargetCount)` (`9,000` on `HIGH`).
2. `tauHigh = clamp(computePercentile(grids.saliency, 0.8), min(0.25, maxSaliency * 0.55), 0.65)`.
3. Collects all opaque pixels (`alphaMask >= 0.1`) with `saliency >= tauHigh` into `ridgeIndices`.
4. Sorts strictly by raw descending `grids.saliency` (then scanline index).
5. Attempts up to 4 candidate offsets/sizes per ridge pixel via `SpatialHashGrid` + `SAT`, registering accepted Priority-0 targets into `OccupancyGrid`.
6. Pass 1 did **not** distinguish coherent directional boundaries from isotropic texture noise and did **not** consult `subjectMap`.

---

## 3. Root Cause of Allocation Imbalance

Read-only baseline inspection (`data/metrics-before.json`) established:
- **`pass1Cap = 9,000` was NEVER reached** on any of the 20 `HIGH` runs (`432` to `2,957` placed).
- However, because `grids.saliency` aggregates raw `edgeMagnitude`, `dog`, and `localContrast`, **chaotic high-frequency foliage texture flooded `ridgeIndices`** — packing crushed `sMin` Priority-0 anchors shoulder-to-shoulder across tree interiors and locking up `OccupancyGrid`/`SpatialHashGrid` before Pass 2 could place cleaner, larger mid-tone typography.
- Local structure-tensor orientation coherence (`p0Coh`) cleanly separated genuine boundaries from repetitive clutter:
  - `115916053`: `BeigeWall` **`0.95`**, `OchreLedge` **`0.95`**, `Hair` **`0.93`**, `WhiteTrousers` **`0.90`**, `Face` **`0.87`**, `DarkShirt` **`0.86`**, `EyesGlasses` **`0.78`** vs **`GreenTree` `0.53`**.
  - `150253971`: `DistantHill` **`0.81`** vs **`DarkFoliage` `0.51`**.
  - `144118461`: `MidField` **`0.83`** vs **`DenseTrees` `0.51`**.

---

## 4. Confirmed vs Suspected Causes

- **Confirmed defect:** Pass 1 treats isotropic repetitive leaf/texture edges identically to coherent structural contours (`60.6%` of `ridgeIndices` and `57.2%` of P0 anchors in `115916053` `GreenTree`; `61.4%` / `59.9%` in `150253971` `DarkFoliage`).
- **Disproved hypothesis:** Global `pass1Cap` budget exhaustion does **not** starve `Face`/`EyesGlasses`/`Hair` (`P1 = 2,228 / 9,000` on `115916053 custom HIGH`).
- **Non-defect / scene geometry:** `EyesGlasses` occupies only `0.5%` of image area (`15` P0 anchors = `1.32×` area share in `custom HIGH`), limited primarily by glyph size bounds and lack of semantic face detection (P6/P8 scope).

---

## 5. Baseline Metrics (`HIGH`, `seed 104729`, `0 EV`, `vibrance 1.1`)

| Photo (`custom`) | Targets | P1 / Cap | `ridgeTotal` | Primary Foliage / Clutter P0 (Share) | `Face` / `Eyes` / `Hair` P0 | `sat` | `det` |
| --- | ---: | :---: | ---: | --- | :---: | ---: | :---: |
| `115916053` | 9,005 | `2,228 / 9,000` | 33,732 | `GreenTree`: 1,274 (57.2%, `p0Coh 0.53`) | `83 / 15 / 34` | 0 | `true` |
| `150253971` | 7,800 | `1,185 / 9,000` | 18,884 | `DarkFoliage`: 710 (59.9%, `p0Coh 0.51`) | — | 0 | — |
| `055300025` | 7,312 | `432 / 9,000` | 6,686 | `DarkFoliage`: 3 (0.7%) / `OrangeHorizon`: 234 | — | 0 | — |
| `144118461` | 8,745 | `1,927 / 9,000` | 25,861 | `DenseTrees`: 167 (8.7%, `p0Coh 0.51`) | — | 0 | — |
| `165004180` | 8,261 | `1,272 / 9,000` | 19,400 | `CloudsMid`: 843 (`p0Coh 0.75`) | — | 0 | — |

---

## 6. Exact Production Changes

Only **2 production files** were added/modified:

1. **Added:** [pass1AnchorAllocation.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/pass1AnchorAllocation.ts)
   - Pure O(N) structure-tensor coherence using single-pass `Float64Array` integral images (skips `cos`/`sin` when `edgeMagnitude <= 1e-4`), adaptive window radius, eligibility gate, and coherence-weighted priority score.
2. **Modified:** [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts)
   - Inside Pass 1 only: computes `pass1Coherence`, filters ridge candidates via `isPass1AnchorEligible(coh, eMag)`, and sorts via `computePass1AnchorScore(s, coh)` with scanline tie-break.
   - Pass 2, Pass 3, Pass 4, `OccupancyGrid`, `SpatialHashGrid`, tone-aware assignment, and sequence-preserving reservation remain 100% unchanged.

---

## 7. Allocation Correction Formula & Parameters

```ts
PASS1_COHERENCE_MIN         = 0.62;
PASS1_STRONG_EDGE_BYPASS    = 0.80;
PASS1_COHERENCE_WEIGHT_BASE = 0.40;

radius   = clamp(round(min(width, height) / 128), 2, 4);
jxx      = sum((cos(theta) * mag)^2) over (2r+1)x(2r+1);
jyy      = sum((sin(theta) * mag)^2) over (2r+1)x(2r+1);
jxy      = sum(cos(theta) * sin(theta) * mag^2) over (2r+1)x(2r+1);
coh      = (jxx + jyy > 1e-6) ? sqrt((jxx - jyy)^2 + 4 * jxy^2) / (jxx + jyy) : 0;
eligible = (coh >= 0.62) || (edgeMagnitude >= 0.80);
score    = saliency * (0.4 + 0.6 * coh);
```

Rotation-invariant, contrast-invariant, scene-general, zero hardcoded regions/photos/dimensions, zero randomness, zero cell-quota artifacts.

---

## 8. Five-Photo Before/After Comparison (`custom HIGH`)

Visual evidence: [before-after-5-photos.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-5/comparison-sheets/before-after-5-photos.png), [before-after-pass1-anchors.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-5/comparison-sheets/before-after-pass1-anchors.png)

| Photo | Total `n` | P1 (`P0`) | P2 | P3 | Key Structural Region P0 (`Before → After`) |
| --- | :---: | :---: | :---: | :---: | --- |
| `115916053` | `9,005 → 8,709` (`-3.3%`) | `2,228 → 1,470` | `6,275 → 6,645` | `502 → 594` | `GreenTree 1,274 (57.2%) → 612 (41.6%)`, `Face 83 → 88`, `Hair 34 → 38` |
| `150253971` | `7,800 → 7,673` (`-1.6%`) | `1,185 → 846` | `5,958 → 6,181` | `657 → 646` | `DarkFoliage 710 (59.9%) → 427 (50.5%)`, `DistantHill 81 → 74` |
| `055300025` | `7,312 → 7,291` (`-0.3%`) | `432 → 324` | `6,304 → 6,313` | `576 → 654` | `DarkFoliage 3 → 0`, `OrangeHorizon 234 → 208`, `HouseRoof 21 → 13` |
| `144118461` | `8,745 → 8,425` (`-3.7%`) | `1,927 → 1,374` | `6,296 → 6,507` | `522 → 544` | `DenseTrees 167 (8.7%) → 68 (4.9%)`, `MidField 429 → 399` |
| `165004180` | `8,261 → 8,231` (`-0.4%`) | `1,272 → 1,054` | `6,306 → 6,573` | `683 → 604` | `CloudsMid 843 → 689`, `BuildingsStrip 332 → 274`, `UpperBlueSky 92 → 88` |

---

## 9. Four-Mode Comparison (`115916053 HIGH`)

| Mode | Total `n` | P1 (`P0`) | `GreenTree` P0 (Share) | `GreenTree` Total | `Face / Eyes / Hair` P0 | Seq |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `custom` | `9,005 → 8,709` | `2,228 → 1,470` | `1,274 (57.2%) → 612 (41.6%)` | `2,554 → 2,247` | `83/15/34 → 88/14/38` | `100.0%` |
| `words` | `8,037 → 7,618` | `1,994 → 1,317` | `1,147 (57.5%) → 553 (42.0%)` | `2,224 → 1,969` | `77/11/31 → 70/12/31` | `100.0%` |
| `letters` | `12,141 → 11,823` | `2,761 → 1,892` | `1,548 (56.1%) → 767 (40.5%)` | `3,098 → 2,704` | `110/18/46 → 104/14/43` | tone-aware |
| `numbers` | `12,090 → 11,682` | `2,957 → 1,967` | `1,640 (55.5%) → 787 (40.0%)` | `3,233 → 2,883` | `129/19/57 → 121/15/59` | tone-aware |

---

## 10. Four-Tier Comparison (`115916053 custom`)

Visual evidence: [before-after-4-tiers-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-5/comparison-sheets/before-after-4-tiers-115916053.png)

| Tier | Total `n` | P1 (`P0`) | `Face / Eyes / Hair` P0 | `GreenTree` P0 (Share) | `GreenTree` Total | Solve (ms) |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `LOW` | `3,849 → 3,828` | `1,090 → 979` | `49/6/23 → 47/5/23` | `534 (49.0%) → 441 (45.0%)` | `1,025 → 1,003` | `293 → 308` |
| `MEDIUM` | `6,400 → 6,305` | `1,677 → 1,289` | `71/12/28 → 74/11/30` | `906 (54.0%) → 552 (42.8%)` | `1,750 → 1,644` | `590 → 636` |
| `HIGH` | `9,005 → 8,709` | `2,228 → 1,470` | `83/15/34 → 88/14/38` | `1,274 (57.2%) → 612 (41.6%)` | `2,554 → 2,247` | `925 → 906` |
| `ULTRA` | `12,885 → 12,255` | `3,201 → 2,071` | `110/16/46 → 106/17/45` | `1,923 (60.1%) → 924 (44.6%)` | `3,747 → 3,272` | `1,203 → 1,056` |

---

## 11. Face & Eyes/Glasses Representation (`115916053 custom HIGH`)

Visual evidence: [before-after-regions-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-5/regional-crops/before-after-regions-115916053.png)
- **`Face`:** P0 **`83 → 88`** (`3.7% → 6.0%` share, `p0Coh 0.87 → 0.90`), total **`177 → 188`**. Facial outline stays crisp with cleaner interior spacing.
- **`EyesGlasses`:** P0 `15 → 14` (`0.7% → 1.0%` share, `p0Coh 0.78 → 0.85`), total **`43 → 44`**. Frame/brow structure preserved.

---

## 12. Hair Representation (`115916053 custom HIGH`)

- **`Hair`:** P0 **`34 → 38`** (`1.5% → 2.6%` share, `p0Coh 0.93 → 0.93`), total **`63 → 72`** (`+14.3%`). Head silhouette remains razor-sharp with no clustering.

---

## 13. Foliage Representation

- `115916053` `GreenTree`: P0 **`1,274 → 612` (`-52.0%`)**, share **`57.2% → 41.6%`**, `p0Coh 0.53 → 0.68`, total **`2,554 → 2,247`**. In visual inspection, the outer tree silhouette and sky pockets remain clearly outlined while the crushed interior leaf confetti is replaced by cleaner, larger, far more legible green typography.
- `150253971` `DarkFoliage`: P0 `710 → 427` (`-39.9%`), `p0Coh 0.51 → 0.63`, tree-vs-sky boundary intact.
- `144118461` `DenseTrees`: P0 `167 → 68` (`-59.3%`), `p0Coh 0.51 → 0.69`, horizon & house edges intact.

---

## 14. Total Placement & Coverage Changes

Total glyph count drops slightly (`-0.3%` to `-3.7%` across the 5 `custom HIGH` runs) because fewer `sMin` micro-anchors pack the foliage canopy in Pass 1, allowing Pass 2 to place slightly larger, better-spaced mid-tone glyphs with higher individual legibility and zero visual holes.

---

## 15. Determinism Results

Byte-identical SHA-256 Contract B buffer verified on `115916053 custom HIGH` (`det = true` in both baseline and after runs) and covered by unit test (`tests/unit/phase12b5Pass1Anchors.test.ts`).

---

## 16. SAT Collision Results

**`satCollisions = 0`** across **24 / 24** benchmark runs (`20` five-photo × four-mode runs + `4` tier runs), independently re-verified via `SpatialHashGrid` + `computeGlyphFootprint`.

---

## 17. Performance Impact

| Benchmark (`115916053 custom`) | Before | After | Delta |
| --- | ---: | ---: | ---: |
| `LOW` solve | `293 ms` | `308 ms` | `+15 ms` |
| `MEDIUM` solve | `590 ms` | `636 ms` | `+46 ms` |
| `HIGH` solve (tier run) | `925 ms` | `906 ms` | **`-19 ms`** |
| `ULTRA` solve | `1,203 ms` | `1,056 ms` | **`-147 ms` (`-12.2%`)** |
| `150253971 custom HIGH` | `956 ms` | `668 ms` | **`-288 ms` (`-30.1%`)** |

O(N) coherence computation is more than offset on dense `HIGH`/`ULTRA` scenes by eliminating thousands of colliding foliage Pass 1 SAT probes.

---

## 18. Full Verification Results

| Command / Check | Exit | Result |
| --- | :---: | --- |
| `npm run typecheck` | 0 | **PASS** (`0` errors) |
| `npm run build` | 0 | **PASS** (`vite build`, `1.46s`) |
| `npx eslint src tests` | 0 | **PASS** (`0` errors, `0` warnings) |
| `npx oxlint src tests` | 0 | **PASS** (`0` errors; `3` pre-existing `__numoraAnalysisRuntime` warnings) |
| `npx prettier --check src tests` | 0 | **PASS** |
| `npm test` (full standalone Vitest suite) | 0 | **PASS** (`52/52` files, `393/393` tests, `26.45s`) |
| P1–P5 focused Vitest suite (post-lint cleanup) | 0 | **PASS** (`5/5` files, `45/45` tests, `7.80s`) |
| `npx playwright test tests/e2e/phase3.spec.ts tests/e2e/phase4bToneAssignment.spec.ts tests/e2e/smoke.spec.ts` | 0 | **PASS** (`3/3` tests, `28.7s`) |

---

## 19. Modified & Added File Inventory

**Production files:**
- Added: [pass1AnchorAllocation.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/pass1AnchorAllocation.ts)
- Modified: [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts)

**Test files:**
- Added: [phase12b5Pass1Anchors.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b5Pass1Anchors.test.ts)

**Audit artifacts (`docs/audits/portrait-quality/phase-12b-5/`):**
- Scripts: `run-phase12b5-baseline.mjs`, `run-phase12b5-ablation.mjs`
- Data: `integrity-before.json`, `integrity-diff.json`, `p5-ablation.json`, `metrics-before.json`, `metrics-after.json`
- Visuals: `ablation-pass1-anchors-115916053.png`, `before-after-pass1-anchors.png`, `before-after-5-photos.png`, `before-after-regions-115916053.png`, `before-after-4-tiers-115916053.png`
- Reports: `PHASE_12B_5_IMPLEMENTATION_REPORT.md`, `PREFLIGHT_AND_ROOT_CAUSE_ANALYSIS.md`, `SHA256_INTEGRITY_REPORT.md`

---

## 20. SHA-256 Integrity Results

From `data/integrity-diff.json` (vs `242`-file baseline snapshot):
- Unchanged: **`241 / 242`** (100% SHA-256 match)
- Modified: **`1`** (`src/engine/portrait/portraitGenerator.ts`)
- Missing: **`0`**
- Added: **`2`** (`src/engine/portrait/pass1AnchorAllocation.ts`, `tests/unit/phase12b5Pass1Anchors.test.ts`)

---

## 21. Known Limitations

1. **Tiny facial features (`EyesGlasses`):** Coherence filtering keeps existing eye/glasses contours (`15 → 14` P0, `43 → 44` total), but cannot invent sub-glyph-size detail without region-priority sizing or semantic face detection (P6/P8).
2. **`055300025` `OrangeHorizon`:** Backlit horizon foliage silhouettes still receive `208` P0 anchors because their high-contrast jagged boundaries remain fairly dense (`p0Coh 0.50` on the mixed edge).
3. **`144118461` `House`:** Drops `255 → 153` P0 anchors because the bounding box includes surrounding low-coherence shrubbery alongside clean roof/wall edges.
4. **Slightly lower total glyph count (`-0.3%` to `-3.7%`):** Expected trade-off when trading crushed `sMin` foliage micro-confetti for cleaner Pass 2 mid-tone glyphs.

---

## 22. Confirmation That P1–P4 and P6–P8 Remain Untouched

Confirmed via SHA-256 diff (`241/242` unchanged):
- **P1** (`glyphRasterRuntime.ts`, `toneAwareAssignment.ts`, custom/words sequence logic): **UNTOUCHED**
- **P2** (`imageAnalysis.ts`, `computePass2BaseAcceptProb`): **UNTOUCHED**
- **P3** (`occupancyGrid.ts`, `spatialHash.ts`, Pass 3 multi-round logic, SAT): **UNTOUCHED**
- **P4** (`darkGlyphVisibility.ts`, `shaders.ts`, `canvas2dFallbackRenderer.ts`, `exportRenderer.ts`): **UNTOUCHED**
- **P6–P8** (focus regions, fit/coverage, face detection), UI, Contract B/C, dependencies, and `demo/` photographs: **ALL UNTOUCHED**

**P5 is ready for review and approval. Stopping before P6.**
