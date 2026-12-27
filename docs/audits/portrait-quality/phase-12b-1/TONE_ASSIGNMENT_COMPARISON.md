# NUMORA — Phase 12B-1: Tone Assignment Polarity Comparison

## 1. Algorithm Change ([toneAwareAssignment.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/toneAwareAssignment.ts#L77-L82))

`pool.weighted` is sorted ascending by `inkMass` (`[0]` = lowest `inkMass`, `[len - 1]` = highest `inkMass`).

- **Before (inverted for `#07080B` dark background):**
  ```ts
  desiredMass = maxMass + (minMass - maxMass) * lum;
  ```
- **After (dark-background polarity):**
  ```ts
  desiredMass = minMass + (maxMass - minMass) * lum;
  ```

Continuity, `clamp01(lum)` safety, `avoidChar` handling, single-character fast path, empty-pool `null` return, and deterministic tie-breaking are all preserved unchanged.

## 2. Luminance-Band Results (`115916053 @ HIGH`, Tone-Aware Modes)

| Mode | Band | Mean `inkMass` (Before) | Mean `inkMass` (After) | Pearson `r` (Before → After) |
|---|---|---:|---:|---:|
| **`letters`** (`A-Z`) | Dark (`< 0.10`) | 0.087 | **0.386** | **`-0.980` → `+0.923`** |
| **`letters`** (`A-Z`) | Mid (`0.10–0.40`) | 0.070 | **0.527** | |
| **`letters`** (`A-Z`) | Bright (`>= 0.40`) | 0.050 | **0.772** | |
| **`numbers`** (`0-9`) | Dark (`< 0.10`) | 0.055 | **0.422** | **`-0.921` → `+0.865`** |
| **`numbers`** (`0-9`) | Mid (`0.10–0.40`) | 0.050 | **0.446** | |
| **`numbers`** (`0-9`) | Bright (`>= 0.40`) | 0.040 | **0.532** | |

## 3. Top & Bottom Assigned Characters (`letters A-Z`, After)

| Rank | Char | Count | Share | Mean Source Lum | Tight-Box `inkMass` |
|---|---:|---:|---:|---:|---:|
| Top 1 | `B` | 1,982 | 17.1% | 0.607 | 0.6854 |
| Top 2 | `I` | 1,851 | 16.0% | 0.800 | 1.0000 |
| Top 3 | `E` | 1,652 | 14.3% | 0.560 | 0.6513 |
| Top 4 | `F` | 583 | 5.0% | 0.270 | 0.5376 |
| Top 5 | `Y` | 545 | 4.7% | 0.020 | 0.3813 |
| Top 6 | `T` | 484 | 4.2% | 0.016 | 0.3683 |
| Top 7 | `R` | 463 | 4.0% | 0.366 | 0.5870 |
| Top 8 | `S` | 449 | 3.9% | 0.286 | 0.5475 |
| Bottom 4 | `Z` | 146 | 1.3% | 0.183 | 0.4847 |
| Bottom 3 | `P` | 93 | 0.8% | 0.324 | 0.5706 |
| Bottom 2 | `H` | 82 | 0.7% | 0.315 | 0.5706 |
| Bottom 1 | `Q` | 32 | 0.3% | 0.137 | 0.4490 |

## 4. Rendered Visibility Impact
- **`letters A-Z`**: Total placed targets increased **`9,152 → 11,589` (`+26.6%`)**, and visible coverage (`0%` residual, `Δlum > 0.02`) jumped **`22.0% → 24.7%` (`+2.7 pp`)** with visibly richer sky & cloud reconstruction in [phase12b1-tone-modes-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/comparison-sheets/phase12b1-tone-modes-before-after.png).
- **`numbers 0-9`**: `r` flipped from **`-0.921 → +0.865`**, with `vis0 = 21.1%` (vs `21.7%` before).
- **Note:** Because `I` has narrow aspect ratio (`0.200`) and highest tight-box fill (`1.000`), `letters` packs more `I` glyphs into bright sky/clouds — increasing density there while keeping `0` SAT collisions.
