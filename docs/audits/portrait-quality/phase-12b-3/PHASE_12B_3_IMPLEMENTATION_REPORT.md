# NUMORA — Phase 12B-3: Implementation Report (P3)

**Date:** 2026-12-26  
**Workspace:** `C:\TOOLS\NUMORA`  
**Overall Result:** **`PASS WITH LIMITATIONS`**  
**Stop Condition:** **STOPPED — P4–P8 NOT started. Awaiting explicit review and approval.**

---

## 1. Preflight Findings & Root Causes of Collision Exhaustion

1. **Single-round Pass 3 & unrotated rectangles** ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts)): Previously called `occupancy.findGaps()` only once, hardcoded `rotation = 0`, probed only 4 random offsets, and stopped after `6,912` cells regardless of remaining budget.
2. **Hidden $O(N^2)$ no-op suppression bottleneck in `OccupancyGrid.findGaps()`** ([occupancyGrid.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/occupancyGrid.ts#L249-L271)): When `suppressWithinCells === 0` (`6,912` unique cell indices), `acceptedCells` still executed `~23.9M` inner-loop comparisons per call (`~180–250 ms` wasted per round!). Skipping suppression when `suppressWithinCells <= 0` yields **bit-identical output ~300× faster**.
3. **Existing rotation/SAT geometry verified correct:** `SpatialHashGrid` already uses rotation-invariant `broadRadius = hypot(hw, hh)`, `cellSize >= 2 * R_max`, and full 4-axis rotated-rectangle SAT; `OccupancyGrid.registerFootprint` already transforms sub-points into rotated footprint space. **Zero changes made to `spatialHash.ts`.**
4. **Sequence-preserving reservation (`sequenceMaxAspect`):** In `custom` (`DIVYANSHU`), reserving `A`'s width (`0.956`) for narrow `I` (`0.200`) and `S` (`0.638`) creates post-Pass-4 slack that cannot be filled mid-array without shifting subsequent reading indices; however, multi-round rotation-aware Pass 3 safely recovers density **before** Pass 4 while keeping **100.0% exact reading order** and **0 SAT collisions**.

---

## 2. Exact Implementation Changes (2 Production Files Only)

| File | SHA-256 (Before → After) | Summary |
|---|---|---|
| [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts) | `f700acca...` → `d7ca0b9d...` | Bounded 3-round rotation-aware Pass 3 (`PASS3_MAX_ROUNDS = 3`, `PASS3_ROUND_ATTEMPT_CAPS = [28_000, 32_000, 28_000]`, scaled by `Math.max(remainingForGaps * 6, 3_000)`), deterministic 9-point sub-cell probing, rotation candidates honoring `edgeAlignmentStrength <= 0`, per-cell `cellExhausted` tracking, and optional additive `pass3*` stats. |
| [occupancyGrid.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/occupancyGrid.ts#L249-L271) | `35badfbf...` → `0a1874b4...` | Skip the $O(N^2)$ `acceptedCells` distance scan when `suppressWithinCells <= 0` (candidates are already unique cell indices). |

### Test File Added (1)
- [phase12b3MultiRoundPass3.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b3MultiRoundPass3.test.ts) — 11 tests verifying multi-round progress, cap enforcement, exhausted-cell skipping, `edgeAlignmentStrength === 0` upright preservation, byte-identical determinism, exact sequence (`DIVYANSHU`, `HI`, `AABBAA`, `AbCdEf`, `42!?`, `NUMORA-TYPOGRAPHY-STUDIO-2026`, `NUMORA PORTRAIT LIGHT STUDIO`), positive tone-luminance correlation (`letters`, `numbers`), and `0` SAT collisions.

---

## 3. Quantitative Results (Before → After, `HIGH`, `Inter 600`, `0 EV`, `vibrance: 1.1`, `seed: 104729`)

### Five Original HDR Demo Photos (`custom`: `DIVYANSHU`)

| Photo | Placed (B → A) | `P3` (B → A) | `ink > 0.05` (B → A) | `vis0` (B → A) | Seq Match | SAT Collisions | Solve ms (B → A) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `115916053` | 8,728 → **9,005** (`+3.2%`) | 225 → **502** (`2.23×`) | 28.1% → **28.6%** | 18.1% → **18.5%** | **`100.0%`** | **0** | 883 → **845** |
| `150253971` | 7,442 → **7,800** (`+4.8%`) | 299 → **657** (`2.20×`) | 27.5% → **28.2%** | 11.2% → **11.7%** | **`100.0%`** | **0** | 620 → **610** |
| `055300025` | 7,033 → **7,312** (`+4.0%`) | 297 → **576** (`1.94×`) | 29.6% → **30.1%** | 11.2% → **11.5%** | **`100.0%`** | **0** | 693 → **676** |
| `144118461` | 8,471 → **8,745** (`+3.2%`) | 248 → **522** (`2.10×`) | 27.4% → **28.1%** | 14.1% → **14.4%** | **`100.0%`** | **0** | 836 → **808** |
| `165004180` | 7,865 → **8,261** (`+5.0%`) | 287 → **683** (`2.38×`) | 28.7% → **29.8%** | 15.8% → **16.5%** | **`100.0%`** | **0** | 706 → **650** |

*(Note: `115916053` `custom HIGH` at `9,005` surpasses the Phase 12B-1 post-fix baseline of `8,858`!)*

### All Four Character-Source Modes (`115916053 @ HIGH`)

| Mode | Placed (B → A) | `P3` (B → A) | `ink > 0.05` (B → A) | `vis0` (B → A) | Seq / `r` | SAT Collisions | Solve ms (B → A) |
|---|---:|---:|---:|---:|---|---:|---:|
| **`custom`** (`DIVYANSHU`) | 8,728 → **9,005** | 225 → **502** (`2.23×`) | 28.1% → **28.6%** | 18.1% → **18.5%** | seq **`100.0%`** | **0** | 883 → **845** |
| **`words`** (`NUMORA PORTRAIT LIGHT`) | 7,071 → **7,275** | 184 → **413** (`2.24×`) | 22.4% → **22.9%** | 14.6% → **15.0%** | seq **`100.0%`** | **0** | 848 → **798** |
| **`letters`** (`A–Z`) | 11,178 → **12,141** (`+8.6%`) | 386 → **1,349** (`3.49×`) | 36.1% → **37.5%** | 24.6% → **25.6%** | `r = +0.924` | **0** | 1,196 → **1,026** |
| **`numbers`** (`0–9`) | 11,252 → **12,090** (`+7.4%`) | 360 → **1,198** (`3.33×`) | 31.9% → **33.0%** | 21.2% → **21.9%** | `r = +0.866` | **0** | 900 → **875** |

### All Four Quality Tiers (`115916053`, `custom`)

| Tier | Placed (B → A) | `P3` (B → A) | `pass3PlacedByRound` | Solve ms (B → A) |
|---|---:|---:|---|---:|
| `LOW` | 3,790 → **3,849** | 346 → **405** | `[296, 61, 48]` | 547 → **263** (`-52%`!) |
| `MEDIUM` | 6,204 → **6,400** | 277 → **473** | `[410, 59, 4]` | 532 → **502** |
| `HIGH` | 8,728 → **9,005** | 225 → **502** | `[363, 91, 48]` | 737 → **715** |
| `ULTRA` | 12,209 → **12,885** | 392 → **1,068** | `[616, 275, 177]` | 931 → **926** |

### Regional Allocation (`115916053 @ HIGH`)
- **`letters`:** `Face`: `214 → 233 (+19)`, `EyesGlasses`: `43 → 47 (+4)`, `Hair`: `77 → 82 (+5)`, `DarkShirt`: `1,128 → 1,151 (+23)`, `SkyClouds`: `2,814 → 3,146 (+332)`, `BeigeWall`: `901 → 1,005 (+104)`, `OchreLedge`: `1,394 → 1,565 (+171)`, `GreenTree`: `2,979 → 3,098 (+119)`.
- **`custom`:** `Face`: `176 → 177 (+1)`, `EyesGlasses`: `42 → 43 (+1)`, `Hair`: `64 → 63 (-1)`, `DarkShirt`: `1,070 → 1,059 (-11)`, `SkyClouds`: `1,817 → 1,870 (+53)`, `BeigeWall`: `797 → 821 (+24)`, `OchreLedge`: `1,173 → 1,255 (+82)`, `GreenTree`: `2,495 → 2,554 (+59)`.

---

## 4. Verification & Integrity

| Gate | Command / Result | Notes |
|---|---|---|
| TypeScript | `npm run typecheck` → **PASS (`0`)** | Clean |
| Production Build | `npm run build` → **PASS (`0`, `1.05s`)** | Clean |
| ESLint | `npx eslint src tests` → **PASS (`0`)** | 0 errors |
| oxlint | `npx oxlint src tests` → **PASS (`0`)** | 3 pre-existing `__numoraAnalysisRuntime` warnings |
| Prettier | `npx prettier --check src tests` → **PASS (`0`)** | Clean |
| Full Unit Suite | `npm test` → **PASS (`0`, `50/50` files, `380/380` tests, `16.36s`)** | Faster than pre-12B-3 (`18.98s`–`19.94s`) |
| Playwright E2E | `phase3`, `phase4bToneAssignment`, `smoke` → **PASS (`0`, `3/3`, `20.8s`)** | Clean |
| External Requests | **`0`** | Verified in headless Chromium |
| SHA-256 Diff | [integrity-diff.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/data/integrity-diff.json) | **`237/239` unchanged**, `0` removed; only `occupancyGrid.ts`, `portraitGenerator.ts`, and new `phase12b3MultiRoundPass3.test.ts` touched. All 5 `demo/` HDR photos and all P4–P8/shader/export/UI/contract files byte-identical. |

---

## 5. Known Limitations & Phase Boundary Confirmation

- **Why `PASS WITH LIMITATIONS`:** While Pass 3 density jumped `2.0×–3.5×` with faster solve time, zero collisions, and exact sequence fidelity, `DarkShirt` interior remains visually pitch black (requires **P4** shader legibility work), `GreenTree` still dominates Pass 1 (requires **P5** clutter quota), and `custom` mode `DIVYANSHU` still incurs `sequenceMaxAspect = 0.956` reservation overhead on narrow `'I'`/`'S'` glyphs (`+3.2%–5.0%` total vs `+7.4%–8.6%` in `letters`/`numbers`).
- **Out-of-scope confirmation:** **P4, P5, P6, P7, P8, shaders, colour pipeline, exports, UI, Contract B/C, and dependencies were NOT modified.**

## 6. Linked Phase 12B-3 Evidence
- [PREFLIGHT_AND_COLLISION_ANALYSIS.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/PREFLIGHT_AND_COLLISION_ANALYSIS.md)
- [PHASE_12B_3_VISUAL_AND_MODE_SUMMARY.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/PHASE_12B_3_VISUAL_AND_MODE_SUMMARY.md)
- [phase12b3-5-photos-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/comparison-sheets/phase12b3-5-photos-before-after.png) | [phase12b3-tone-modes-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/comparison-sheets/phase12b3-tone-modes-before-after.png) | [phase12b3-crops-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/regional-crops/phase12b3-crops-before-after.png)
- [p3-investigation.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/data/p3-investigation.json) | [metrics-before.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/data/metrics-before.json) | [metrics-after.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/data/metrics-after.json)
