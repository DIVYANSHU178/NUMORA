# Phase 12B-3 — Final Evidence Reconciliation Report (Read-Only)

**Date:** 2026-12-27  
**Workspace:** `C:\TOOLS\NUMORA`  
**Mode:** Strictly read-only (no production code, tests, configs, existing JSONs, or prior reports modified)  
**Rerun Required:** **No** — existing on-disk JSON datasets, scripts, file timestamps, and SHA-256 hashes fully explain every discrepancy.

---

## 1. Exact Explanation of the Discrepancy

The two sets of P3 placement counts come from **two intentionally different datasets and code paths**:

| Dataset | Timestamp (UTC) | Source / Code Path | Role |
|---|---|---|---|
| [p3-investigation.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/data/p3-investigation.json) | `2026-12-26T18:24:05.533Z` | Standalone simulator `simulateP3()` inside [run-phase12b3-investigation.mjs](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/scripts/run-phase12b3-investigation.mjs) | Exploratory preflight ablation (before editing `src/`) |
| [metrics-before.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/data/metrics-before.json) | `2026-12-26T18:26:25.593Z` | Production `solvePortraitTargets()` (`portraitGenerator.ts` `f700acca...`, `occupancyGrid.ts` `35badfbf...`) | Pre-12B-3 production baseline |
| [metrics-after.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/data/metrics-after.json) | `2026-12-26T18:33:04.850Z` | Shipped production `solvePortraitTargets()` (`portraitGenerator.ts` `d7ca0b9d...`, `occupancyGrid.ts` `0a1874b4...`) | Final shipped Phase 12B-3 benchmark |

**Primary causes explaining `932/896/855/922/1065` (exploratory) vs. `502/657/576/522/683` (shipped):**

1. **Attempt caps tightened:** Exploratory used `[40_000, 60_000, 80_000]` (**`180,000` max**, checked only in the outer cell loop, so actual attempts slightly exceeded caps: `40,005 / 60,028 / 80,032`). Shipped production ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L101-L104)) uses `[28_000, 32_000, 28_000]` (**`88,000` max**, further bounded by `Math.max(remainingForGaps * 6, 3_000)` and checked inside the inner rotation loop — exact ceilings enforced).
2. **Per-cell search budget tightened:** Exploratory used `maxPerCell = [2, 3, 2]` and `offsetCount = [5, 9, 9]`. Shipped production uses `maxPerCell = [2, 2, 1]` and `offsetCount = [5, 7, 5]`.
3. **Exhausted-cell skip bug in exploratory simulator vs. persistent skip in production:**
   - Exploratory checked `cellFailVersion[gap.cellIndex] === version - 1`. In Round 1 it skipped `3,504–3,639` dead cells, **but because `version` incremented without re-marking skipped cells**, Round 2 skipped only `132–398` cells and **retried** ~3,500 already-exhausted cells — inflating Round 2 placements (`256–309` in exploratory vs. `27–68` in shipped production).
   - Shipped production marks `cellExhausted[gap.cellIndex] = 1` persistently across Rounds 1 and 2.
4. **Minor Pass 2 / `subjectMultiplier` parity difference (simulator vs. production):**
   - `simulateP3()` sampled `subjectRes.map.data` via nearest-neighbor `Math.floor(u * (width - 1))` instead of production's bilinear `sampleSubjectWeight()`.
   - Result: `P1` counts matched identically (`2,228 / 1,185 / 432 / 1,927 / 1,272`), while `P2` differed slightly (e.g., `115916053`: `6,148` vs. `6,275`; `150253971`: `5,903` vs. `5,958`; `055300025`: `6,270` vs. `6,304`; `144118461`: `6,278` vs. `6,296`; `165004180`: `6,306` vs. `6,306`). This also explains why exploratory `Baseline P3` (`281/314/302/244/327`) differs slightly from `metrics-before.json` (`225/299/297/248/287`).

---

## 2. Side-by-Side Configuration & Parameter Comparison

| Parameter | Exploratory (`p3-investigation.json`) | Final Shipped (`metrics-after.json`) |
|---|---|---|
| Input images | 5 `demo/*.jpg` HDR photos | Identical 5 `demo/*.jpg` HDR photos |
| Mode / Text / Font | `custom` / `DIVYANSHU` / `Inter 600` | Identical (`custom` / `DIVYANSHU` / `Inter 600`) |
| Quality tier / Seed | `HIGH` / `104729` | Identical (`HIGH` / `104729`) |
| Exposure / Vibrance / BG / Residual | `0 EV` / `1.1` / `#07080B` / default | Identical (`0 EV` / `1.1` / `#07080B` / `0.15`) |
| `PASS3_MAX_ROUNDS` | `3` | `3` |
| Attempt caps | `[40_000, 60_000, 80_000]` (outer check) | `[28_000, 32_000, 28_000]` ∩ `max(rem*6, 3_000)` (inner check) |
| `maxPerCell` / `offsetCount` | `[2, 3, 2]` / `[5, 9, 9]` | `[2, 2, 1]` / `[5, 7, 5]` |
| Dead-cell skip | `cellFailVersion` (dropped after Round 1) | Persistent `cellExhausted` `Uint8Array` |
| `findGaps()` $O(N^2)$ fix active? | **No** (`occupancyGrid.ts` `35badfbf...`) | **Yes** (`occupancyGrid.ts` `0a1874b4...`) |
| Timing metric recorded | **`p3Ms` (Pass 3 only)** | **`solveMs` (full Pass 1–4 wall time)** |

---

## 3. Round-by-Round Evidence (`custom HIGH`)

| Photo | Exploratory `MR_3` `[r0, r1, r2]` (`Total P3`) | Exploratory Attempts `[r0, r1, r2]` | Shipped `[r0, r1, r2]` (`Total P3`) | Shipped Attempts `[r0, r1, r2]` |
|---|---:|---:|---:|---:|
| `115916053` | `[525, 151, 256]` (**`932`**) | `[40005, 60028, 80025]` | `[363, 91, 48]` (**`502`**) | `[28000, 32000, 28000]` |
| `150253971` | `[550, 44, 302]` (**`896`**) | `[39166, 19249, 80027]` | `[564, 66, 27]` (**`657`**) | `[28000, 32000, 11311]` |
| `055300025` | `[520, 55, 280]` (**`855`**) | `[40003, 31669, 80030]` | `[471, 78, 27]` (**`576`**) | `[28000, 32000, 19755]` |
| `144118461` | `[494, 143, 285]` (**`922`**) | `[40007, 60015, 80032]` | `[381, 108, 33]` (**`522`**) | `[28000, 32000, 28000]` |
| `165004180` | `[633, 123, 309]` (**`1,065`**) | `[40000, 60026, 80028]` | `[551, 64, 68]` (**`683`**) | `[28000, 32000, 28000]` |

---

## 4. $O(N^2)$ Optimization & Solve-Time Verification

- **`metrics-before.json`** (`18:26:25Z`, **without** $O(N^2)$ fix): full `solveMs` = `620.3–883.3 ms` (`custom HIGH`), `546.7 / 531.6 / 737.0 / 930.5 ms` (`LOW / MEDIUM / HIGH / ULTRA` tier runs).
- **`p3-investigation.json`** (`18:24:05Z`, **without** $O(N^2)$ fix): **`p3Ms` (Pass 3 only)** = `131.8–153.7 ms` baseline, `491.9–547.7 ms` `MR_3`. **Not directly comparable** to `solveMs` because `p3Ms` excludes Passes 1, 2, and 4.
- **`metrics-after.json`** (`18:33:04Z`, **with** $O(N^2)$ fix + `[28k, 32k, 28k]`): full `solveMs` = `609.9–844.9 ms` (`custom HIGH`), `263.0 / 502.4 / 714.7 / 925.7 ms` (`LOW / MEDIUM / HIGH / ULTRA` tier runs).
- **Why `115916053 HIGH` appears twice with different `solveMs` (`845 ms` vs. `715 ms`):** Both entries in `metrics-after.json` produced **identical** deterministic output (`n = 9,005`, `pass = [2228, 6275, 502]`, `rounds = [363, 91, 48]`). The photo-run entry ran with `renderPng: true, checkCollisions: true` alongside prior WebGL2/SwiftShader activity (`844.9 ms`), whereas the tier-run entry ran with `renderPng: false, checkCollisions: false` (`714.7 ms`). Same pattern existed in `metrics-before.json` (`883.3 ms` vs. `737.0 ms`). That `~130–146 ms` gap is normal runtime/GC variance, not a solver mismatch.
- **Visual sheets consistency:** All three PNG sheets (`phase12b3-5-photos-before-after.png`, `phase12b3-tone-modes-before-after.png`, `phase12b3-crops-before-after.png`) have `mtime` `18:33:03–18:33:04Z`, matching the final shipped `metrics-after.json` (`18:33:04.850Z`).

---

## 5. Reconciliation Conclusions

1. **Are the final benchmark results reproducible?** **Yes.** Every number in `PHASE_12B_3_IMPLEMENTATION_REPORT.md` matches `metrics-before.json` and `metrics-after.json` verbatim, and the current on-disk source SHA-256 hashes match `integrity-diff.json` exactly (`portraitGenerator.ts`: `d7ca0b9d...`, `occupancyGrid.ts`: `0a1874b4...`, `phase12b3MultiRoundPass3.test.ts`: `f7f42ced...`).
2. **Do any numerical tables need correction?** **No mathematical errors exist** in the implementation report tables. However, for strict editorial clarity (not applied here due to read-only restriction), `PREFLIGHT_AND_COLLISION_ANALYSIS.md` should note that:
   - Its table reflects the **exploratory standalone simulator** (`[40k, 60k, 80k]`, `maxPerCell=[2,3,2]`, `offsetCount=[5,9,9]`, nearest-neighbor `subMult`, and `cellFailVersion` re-trying dead cells in Round 2), **not** the final shipped production configuration (`[28k, 32k, 28k]`, `maxPerCell=[2,2,1]`, `offsetCount=[5,7,5]`, bilinear `sampleSubjectWeight`, persistent `cellExhausted`).
   - Its `Baseline P3` values (`281/314/302/244/327`) come from that simulator rather than `metrics-before.json` (`225/299/297/248/287`).
3. **Does the discrepancy affect Phase 12B-3 correctness or acceptance?** **No.** All shipped Phase 12B-3 acceptance claims rest on `metrics-before.json` vs. `metrics-after.json` (both real production `solvePortraitTargets()` runs), which show `1.94×–2.38×` Pass 3 gains on all 5 `custom HIGH` photos, `3.33×–3.49×` on `numbers`/`letters`, `100.0%` exact reading order, `0` SAT collisions, faster solve times, and `50/50` (`380/380`) unit tests + `3/3` Playwright E2E passing.
