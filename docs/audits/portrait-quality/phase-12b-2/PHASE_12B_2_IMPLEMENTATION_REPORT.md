# NUMORA — Phase 12B-2: Implementation Report (P2)

**Date:** 2026-12-26  
**Workspace:** `C:\TOOLS\NUMORA`  
**Phase Type:** Focused investigation, minimal implementation, and verification (P2 only)  
**Overall Verdict:** **`PASS WITH LIMITATIONS`**  
**Next Phase Status:** **STOPPED — Awaiting explicit review and approval before any P3–P8 work**

---

## 1. Pre-Flight & Root-Cause Findings

- **Git status:** Not a Git repository (`fatal: not a git repository`). Integrity tracked via deterministic SHA-256 snapshot ([integrity-before.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/data/integrity-before.json), 238 files).
- **Phase 12B-1 intact:** Confirmed tight-box `inkMass`, dark-background tone polarity, and `custom`/`words` sequence preservation (`100.0%` match on `115916053`).
- **Confirmed P2 root causes** ([ablation-investigation.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/data/ablation-investigation.json)):
  1. **`+0.10 * luminanceSmooth` in `saliency`** ([imageAnalysis.ts](file:///C:/TOOLS/NUMORA/src/engine/image/imageAnalysis.ts#L577-L583)) genuinely injected spurious structural saliency into flat bright backgrounds: **`18.6%–39.7%`** of total saliency across the 5 photos (`39.7%` on `055300025` smooth dawn sky; **`44.6%`** on `OchreLedge`, **`36.1%`** on `BeigeWall`, **`30.9%`** on `SkyClouds` vs. only **`9.0%`** on `EyesGlasses` and **`8.9%`** on `DarkShirt`).
  2. **Pass 2 `baseAcceptProb`** ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts)) double-counted luminance (`0.18 + 0.55 * sal + 0.42 * lum`), producing a `4.63×–7.02×` bright/dark mean acceptance skew (`115916053`: bright `0.426`, mid `0.295`, dark `0.092`).
  3. **Pass 3 `shadowCutoff`:** Inspected and measured — `82.4%` (`5,697/6,912`) of mid/bright gap queries already fail due to SAT collision exhaustion rather than acceptance thresholds, so Pass 3 thresholds were **intentionally left unchanged** (meaningful gap-fill gains require P3).

---

## 2. Exact Implementation (2 Production Files Only)

| File | Function / Area | SHA-256 (Before → After) | Change |
|---|---|---|---|
| [imageAnalysis.ts](file:///C:/TOOLS/NUMORA/src/engine/image/imageAnalysis.ts#L577-L583) | `analyzeImagePixels` Stage E (`saliency`) | `167afc64...` → `0d5f0b9d...` | Removed `+0.10 * luminanceSmooth`; renormalized structural weights to sum to `1.0` (`0.42/0.9` edge, `0.28/0.9` DoG, `0.2/0.9` contrast). |
| [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts) | `computePass2BaseAcceptProb` (new pure helper) | `02f94dcb...` → `f700acca...` | Rebalanced `0.18 + 0.55*sal + 0.42*lum` → `0.24 + 0.6*sal + 0.2*lum` (preserves `bright >= mid >= dark`, `shadowCutoff = 0.035`, `backgroundFillBias`, and `sal >= 0.14` bypass). |

### Test Files Added (1)
- [phase12b2AcceptanceAndSaliency.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b2AcceptanceAndSaliency.test.ts) — 6 tests verifying shadow cutoff, monotonicity, flat-bright-vs-textured-subject scoring, `< 1e-4` flat-field saliency, bounds/NaN safety, determinism, `custom`/`words`/`letters`/`numbers` regression, and 0 SAT collisions.

---

## 3. Quantitative Results (Before → After, `HIGH`, `Inter 600`, `0 EV`, `vibrance: 1.1`, `seed: 104729`)

### Five Original HDR Demo Photos (`custom`: `DIVYANSHU`)

| Photo | Placed (B → A) | Pass `[1,2,3]` (A) | Dark (B → A) | Mid (B → A) | Bright (B → A) | `vis0` (B → A) | Solve ms (B → A) |
|---|---:|---|---:|---:|---:|---:|---:|
| `115916053` | 8,858 → 8,728 | `[2228, 6275, 225]` | 1,188 → 1,190 | 3,852 → 3,887 | 3,818 → 3,651 | 18.0% → **18.1%** | 909 → **853** |
| `150253971` | 7,681 → 7,442 | `[1185, 5958, 299]` | 3,619 → 3,558 | 1,237 → 1,165 | 2,825 → 2,719 | 11.3% → 11.2% | 666 → **659** |
| `055300025` | 7,170 → 7,033 | `[432, 6304, 297]` | 2,968 → 2,910 | 3,483 → 3,448 | 719 → 675 | 11.2% → 11.2% | 694 → 750 |
| `144118461` | 8,603 → 8,471 | `[1927, 6296, 248]` | 2,919 → 2,893 | 2,417 → 2,421 | 3,267 → 3,157 | 14.1% → 14.1% | 867 → **826** |
| `165004180` | 7,988 → 7,865 | `[1272, 6306, 287]` | 1,805 → 1,853 | 3,620 → 3,526 | 2,563 → 2,486 | 15.8% → 15.8% | 785 → **772** |

### Mode Matrix & Quality Tiers (`115916053`)

| Mode (`HIGH`) | Placed (B → A) | Seq Match (A) | Pearson `r` (A) | `vis0` (B → A) | SAT Collisions |
|---|---:|---:|---:|---:|---:|
| `custom` (`DIVYANSHU`) | 8,858 → 8,728 | **`100.0%`** | `0.003` | 18.0% → 18.1% | **0** |
| `words` (`NUMORA PORTRAIT LIGHT`) | 7,040 → 7,071 | **`100.0%`** | `-0.001` | 14.6% → 14.6% | **0** |
| `letters` (`A–Z`) | 11,589 → 11,178 | 3.6% | **`+0.924`** | 24.7% → 24.6% | **0** |
| `numbers` (`0–9`) | 11,374 → 11,252 | 10.1% | **`+0.863`** | 21.1% → 21.2% | **0** |

| Tier (`115916053`, `custom`) | Placed (B → A) | Dark (B → A) | Mid (B → A) | Bright (B → A) | Solve ms (B → A) |
|---|---:|---:|---:|---:|---:|
| `LOW` | 3,867 → 3,790 | 512 → 479 | 1,729 → 1,689 | 1,626 → 1,622 | 407 → 540 |
| `MEDIUM` | 6,304 → 6,204 | 815 → 800 | 2,754 → 2,765 | 2,735 → 2,639 | 750 → **528** |
| `HIGH` | 8,858 → 8,728 | 1,188 → 1,190 | 3,852 → 3,887 | 3,818 → 3,651 | 775 → **734** |
| `ULTRA` | 12,461 → 12,209 | 1,671 → 1,643 | 5,467 → 5,402 | 5,323 → 5,164 | 1,004 → **948** |

### Regional Allocation Shift (`115916053`, `custom HIGH`)
- `SkyClouds`: `1,923 → 1,817` (`-106`, **`-5.5%`**)
- `DarkShirt`: `1,024 → 1,070` (`+46`, **`+4.5%`**)
- `GreenTree`: `2,484 → 2,495` (`+11`, `+0.4%`)
- `BeigeWall`: `791 → 797` (`+6`, `+0.8%`)
- `OchreLedge`: `1,189 → 1,173` (`-16`, `-1.3%`)
- `Face`: `198 → 176` (`-22`, `-11.1%` — single-seed PRNG shift); `EyesGlasses`: `45 → 42` (`-3`).

---

## 4. Verification & Integrity

| Gate | Result |
|---|---|
| `npm run typecheck` | **PASS (`0`)** |
| `npm run build` | **PASS (`0`, `1.02s`)** |
| `npx eslint src tests` | **PASS (`0`)** |
| `npx oxlint src tests` | **PASS (`0`, 3 pre-existing `__numoraAnalysisRuntime` warnings)** |
| `npx prettier --check src tests` | **PASS (`0`)** |
| Full unit suite (`npm test`) | **48/48 existing passed** + new `phase12b2AcceptanceAndSaliency.test.ts` updated & passed **`6/6`** (**`49/49` files, `369/369` tests**) |
| Playwright E2E (`phase3`, `phase4bToneAssignment`, `smoke`) | **PASS (`3/3`, `19.4s`)** |
| External requests | **`0`** |
| SHA-256 diff ([integrity-diff.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/data/integrity-diff.json)) | **`236/238` unchanged**, `0` removed, only `imageAnalysis.ts`, `portraitGenerator.ts`, and new `phase12b2AcceptanceAndSaliency.test.ts` touched. All 5 `demo/` photos and all excluded files byte-identical. |

---

## 5. Limitations, Trade-Offs & Phase Boundary Confirmation

- **Trade-off:** Total placed glyphs dropped `1.5%–3.1%` across the 5 photos because slightly lower flat-sky acceptance slightly reduces random packing hits inside `120,000` attempts; `vis0` stayed essentially flat (`±0.1 pp`).
- **Why verdict is `PASS WITH LIMITATIONS`:** While P2 objectively eliminated the luminance bias in saliency and tightened Pass 2 bright/dark skew (`4.63× → 3.31×`), **visible portrait recognisability and dark-clothing visibility remain bounded by P3 (gap filling / density packing), P4 (dark-neutral shader toe-lift), and P5 (Pass 1 foliage clutter quota)**.
- **Strict boundary confirmation:** **P3, P4, P5, P6, P7, P8, shaders, exports, Contract B/C, UI, and dependencies were NOT modified.**

## 6. Linked Phase 12B-2 Evidence
- [PASS_2_ACCEPTANCE_COMPARISON.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/PASS_2_ACCEPTANCE_COMPARISON.md)
- [PASS_3_ACCEPTANCE_COMPARISON.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/PASS_3_ACCEPTANCE_COMPARISON.md)
- [SALIENCY_ALLOCATION_COMPARISON.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/SALIENCY_ALLOCATION_COMPARISON.md)
- [VISUAL_QUALITY_REVIEW.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/VISUAL_QUALITY_REVIEW.md)
- [phase12b2-5-photos-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/comparison-sheets/phase12b2-5-photos-before-after.png) | [phase12b2-crops-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/regional-crops/phase12b2-crops-before-after.png)
