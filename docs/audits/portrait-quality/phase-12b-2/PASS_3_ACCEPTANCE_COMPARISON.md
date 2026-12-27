# NUMORA — Phase 12B-2: Pass 3 Acceptance Comparison

## 1. Findings & Scope Decision

Pass 3 ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts)) was **not structurally modified** in Phase 12B-2. It uses `occupancy.findGaps()` and skips only when `lum < 0.035 && sal < 0.10` (`backgroundFillBias = 0.06`). It automatically benefits from the removal of `+0.10 * lum` from `saliency`.

## 2. Measured Baseline vs. Shipped `s1_a1` (`HIGH`, `6,912` gap queries)

| Photo | Variant | P3 Dark Acc (`n`) | P3 Mid Acc (`n`) | P3 Bright Acc (`n`) | P3 Total |
|---|---|---:|---:|---:|---:|
| `115916053` | Baseline | 19 | 119 | 158 | 296 |
| `115916053` | **`s1_a1`** | 14 | **137** | 126 | 277 |
| `150253971` | Baseline | 43 | 77 | 215 | 335 |
| `150253971` | **`s1_a1`** | **66** | 71 | 206 | **343** |
| `055300025` | Baseline | 35 | 237 | 40 | 312 |
| `055300025` | **`s1_a1`** | **36** | **284** | **41** | **361** |
| `144118461` | Baseline | 68 | 69 | 107 | 244 |
| `144118461` | **`s1_a1`** | **76** | **77** | **113** | **266** |
| `165004180` | Baseline | 33 | 199 | 87 | 319 |
| `165004180` | **`s1_a1`** | **50** | 197 | 70 | 317 |

## 3. Why Pass 3 Remains Bottlenecked (Deferred to P3)
- In baseline `115916053`, **`5,697 / 6,912` (`82.4%`)** of mid/bright gap proposals fail purely due to **SAT collision exhaustion** (`2,897` mid + `2,800` bright), not acceptance thresholds.
- Only `600 / 938` dark proposals are rejected by `shadowCutoff`; removing `shadowCutoff` alone would still hit the exact same SAT OBB wall (`rotation = 0`, single round) — confirming that meaningful gap-fill gains require **P3** (multi-round rotation-aware packing), which is strictly excluded from Phase 12B-2.
