# Phase 12B-5 (P5) — Preflight & Pass 1 Root-Cause Analysis

## Actual Pass 1 Architecture Inspected

In `src/engine/portrait/portraitGenerator.ts` (pre-P5):
1. Computes `pass1Cap = Math.floor(0.3 * requestedTargetCount)` (`9,000` on `HIGH`).
2. Computes `tauHigh = clamp(computePercentile(grids.saliency, 0.8), min(0.25, maxSaliency * 0.55), 0.65)`.
3. Collects every opaque pixel (`alphaMask >= 0.1`) with `saliency >= tauHigh` into `ridgeIndices`.
4. Sorts `ridgeIndices` by raw descending `grids.saliency`, then scanline order.
5. Places Priority-0 glyphs with up to 4 candidate offsets/sizes through `SpatialHashGrid` + `SAT` and registers them into `OccupancyGrid`.
6. Pass 1 does **not** consult `subjectMap` and has **no** orientation-coherence filter or spatial-diversity control.

## Confirmed Causes vs Disproved Hypotheses

### Disproved: Global `pass1Cap` Starvation
On **0 / 20** `HIGH` runs (`5 photos × 4 modes`) did Pass 1 hit `pass1Cap = 9,000`:
- `115916053 custom`: `P1 = 2,228 / 9,000` (`ridge = 33,732`)
- `150253971 custom`: `P1 = 1,185 / 9,000` (`ridge = 18,884`)
- `055300025 custom`: `P1 = 432 / 9,000` (`ridge = 6,686`)
- `144118461 custom`: `P1 = 1,927 / 9,000` (`ridge = 25,861`)
- `165004180 custom`: `P1 = 1,272 / 9,000` (`ridge = 19,400`)

Pass 1 therefore does **not** exhaust its global budget before reaching `Face`, `EyesGlasses`, or `Hair`.

### Confirmed Defect: Isotropic Repetitive Texture Clutter Monopolizes Priority-0 Anchors
Because `grids.saliency` aggregates raw `edgeMagnitude`, `dog`, and `localContrast`, dense chaotic leaf texture fires continuously across tree interiors and dominates `ridgeIndices` — packing `sMin` Priority-0 anchors shoulder-to-shoulder:

| Photo / Region | Area Share | `ridgeShare` | P0 Share (Baseline) | `p0Coh` (Orientation Coherence) | Interpretation |
| --- | ---: | ---: | ---: | ---: | --- |
| `115916053` `BeigeWall` | 10.4% | 0.8% | 2.2% | **0.95** | Clean architectural contour |
| `115916053` `OchreLedge` | 14.9% | 5.0% | 4.9% | **0.95** | Clean structural ledge |
| `115916053` `Hair` | 0.7% | 1.8% | 1.5% | **0.93** | Clean head silhouette |
| `115916053` `WhiteTrousers` | 4.0% | 1.9% | 2.5% | **0.90** | Clean garment edge |
| `115916053` `Face` | 1.9% | 4.3% | 3.7% | **0.87** | Clean facial contours |
| `115916053` `DarkShirt` | 11.4% | 10.8% | 10.9% | **0.86** | Clean torso/necklace contour |
| `115916053` `EyesGlasses` | 0.5% | 0.7% | 0.7% | **0.78** | Clean glasses/brow edge |
| `115916053` `GreenTree` | **24.1%** | **60.6%** | **57.2%** (`1,274`) | **`0.53`** | **Isotropic repetitive leaf clutter** |
| `150253971` `DistantHill` | 7.1% | 5.9% | 6.8% | **0.81** | Coherent ridge silhouette |
| `150253971` `DarkFoliage` | **42.8%** | **61.4%** | **59.9%** (`710`) | **`0.51`** | **Isotropic repetitive leaf clutter** |
| `144118461` `MidField` | 7.1% | 27.0% | 22.3% | **0.83** | Coherent horizon |
| `144118461` `DenseTrees` | 17.2% | 6.2% | 8.7% | **`0.51`** | **Isotropic canopy clutter** |

## Ablation Selection (`data/p5-ablation.json`)

Six strategies were evaluated across all 5 demo photos (`custom HIGH`, `seed 104729`):

| Variant | `115916053` P1 | `Face` | `Hair` | `EyesGlasses` | `GreenTree` | `144118461` `MidField` | `DenseTrees` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline` | 1,628 | 63 | 23 | 10 | 933 | 302 | 140 |
| `coh_gate_55` | 1,227 | 60 | 24 | 10 | 575 | 291 | 70 |
| **`coh_gate_62`** | **1,080** | **62** | **24** | **9** | **453** | **284** | **51** |
| `coh_gate_65` | 1,026 | 56 | 23 | 7 | 407 | 285 | 46 |
| `coh_soft_72` | 1,190 | 61 | 23 | 10 | 541 | 285 | 62 |
| `coh_gate_60_nocluster` | 1,104 | 59 | 25 | 8 | 474 | 271 | 57 |

`coh_gate_62` (`coherence >= 0.62 || edgeMagnitude >= 0.80`, `score = saliency * (0.4 + 0.6 * coherence)`) cleanly eliminates ~50% of chaotic foliage anchors without arbitrary grid quotas, while preserving ~90–100% of coherent subject and architectural boundaries.
