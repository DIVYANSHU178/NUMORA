# NUMORA — Phase 12B-3: Preflight & Collision-Exhaustion Analysis

## 1. Root Causes Measured ([p3-investigation.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/data/p3-investigation.json))

| Configuration | Baseline `P3` | Baseline SAT Rejects | Multi-Round 3-Round Study `P3` | Gain |
|---|---:|---:|---:|---:|
| `115916053` `custom HIGH` | 281 | 24,826 | 932 | **`+651 (+7.5% total)`** |
| `150253971` `custom HIGH` | 314 | 15,486 | 896 | **`+582 (+7.9% total)`** |
| `055300025` `custom HIGH` | 302 | 17,241 | 855 | **`+553 (+7.9% total)`** |
| `144118461` `custom HIGH` | 244 | 23,958 | 922 | **`+678 (+8.0% total)`** |
| `165004180` `custom HIGH` | 327 | 23,548 | 1,065 | **`+738 (+9.3% total)`** |
| `115916053` `letters HIGH` | 420 | — | 2,093 | **`+1,673 (+15.0% total)`** |
| `115916053` `numbers HIGH` | 378 | — | 1,907 | **`+1,529 (+13.6% total)`** |
| `115916053` `custom ULTRA` | 365 | — | 1,550 | **`+1,185 (+9.7% total)`** |

## 2. Production Tuning & $O(N^2)$ Fix
- Initial `[40k, 60k, 80k]` caps caused 3 multi-solve Vitest tests (`phase7`, `phase10QaHardening`, `portraitEngine` F3-02) to exceed their default `5,000 ms` timeout.
- Profiling exposed that `OccupancyGrid.findGaps()` ran an $O(N^2)$ suppression loop (`~23.9M` comparisons) even when `suppressWithinCells === 0`. Fixing that single no-op loop cut solve times by **~300–350 ms per call** (faster than the pre-12B-3 baseline!).
- Tightening caps to `[28_000, 32_000, 28_000]` scaled by `Math.max(remainingForGaps * 6, 3_000)` retained **`2.0×–3.5×` Pass 3 gains** while bringing the entire `50/50` Vitest suite down to **`16.36s`**.
