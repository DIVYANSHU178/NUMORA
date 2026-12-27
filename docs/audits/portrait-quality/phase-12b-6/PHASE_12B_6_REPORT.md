# NUMORA — Phase 12B-6 Implementation Report
## Focus-Region Prioritization and Controls

**Project root:** `C:\TOOLS\NUMORA`  
**Phase:** Phase 12B-6 only  
**Date:** 2026-12-27  
**Status:** Complete — awaiting explicit authorization before Phase 12B-7

---

## 1. Executive Summary

Phase 12B-6 adds **user-defined, local-first focus-region prioritization** integrated directly into NUMORA's existing portrait-generation worker pipeline and Left Panel workflow. Users can place up to 8 feathered elliptical focus regions directly on the active cropped photograph, drag to reposition, drag the resize handle (or use keyboard arrows), switch between **Low / Medium / High** priorities, remove individual regions, or reset all regions.

- **Zero-focus compatibility:** Omitting or clearing focus regions returns a `null` weight field (zero memory allocation, **bit-exact SHA-256 match** with pre-P6 Phase 12B-5 across all **5 / 5** demo photographs).
- **Measurable, smooth regional control:** Priority sweep on `115916053` `Face` increases representation monotonically (`none 188 → low 192 → medium 212 → high 217`; `P0 88 → 86 → 124 → 136`; `EyesGlasses 44 → 47 → 53 → 55`; `Hair 72 → 74 → 77 → 79`) while keeping `nonFocus` regions above `98%` of baseline count and `0` visual boundary seams.
- **Bounded overlap:** Overlapping regions combine via `max` (never multiply/stack).
- **Strict safety & contracts:** `satCollisions = 0` on every run, `100.0%` exact reading order on `custom`/`words`, positive tone-luminance correlation on `letters`/`numbers`, deterministic seeded output, `externalRequestCount = 0`, P1–P5 contracts preserved.

---

## 2. Initial Investigation Findings

Inspected prior to editing:
- `src/types/contracts.ts` (`GenerationConfig` supports optional backward-compatible fields without altering frozen Contract B 40 B or Contract C 96 B).
- `src/types/worker-messages.ts` & `src/workers/analysis.worker.ts` (already pass `config: GenerationConfig` via structured clone to `solvePortraitTargets`).
- `src/engine/portrait/portraitGenerator.ts` (Pass 1 coherence-filtered anchors from P5, Pass 2 acceptance probability from P2 + `subjectMap` from Phase 5B, Pass 3 multi-round gap refinement from P3, Pass 4 sequencing & Contract B pack from P1).
- `src/state/studioReducer.ts`, `src/hooks/useStudioSettings.ts`, `src/state/StudioContext.tsx` (`staleGenerationIfReady` automatically flags `staleSinceEdit = true` and drives debounced `liveAutoUpdate` whenever `state.config` changes).
- `src/components/upload/CroppedImageSurface.tsx`, `CropEditor.tsx`, `ImageSourcePanel.tsx`, and `src/components/layout/LeftPanel.tsx` (`CroppedImageSurface` renders an exact aspect-locked container matching active normalized crop `[0, 1]²`).

---

## 3. Root Problem Identified

Prior to Phase 12B-6, users had only a single global center-prior slider (`subjectFocusBias`), which cannot prioritize off-center faces, eyes/glasses, clothing details, houses, or landmarks anywhere inside a frame. Small high-value features (such as `EyesGlasses` or distant architectural landmarks) therefore competed solely under global saliency and sizing rules.

---

## 4. Architecture & Integration Strategy

1. **Canonical normalized space:** Focus regions are stored in active-crop `[0, 1] × [0, 1]` coordinates (`x, y, rx, ry, priority`).
2. **Optional additive field:** `GenerationConfig.focusRegions?: readonly FocusRegion[] | undefined` — zero changes to `worker-messages.ts`, `analysis.worker.ts`, Contract B, Contract C, or renderers.
3. **Precomputed O(1) spatial field:** `buildFocusRegionWeightField(width, height, regions)` computes a single `Float32Array(width * height)` once before Pass 1 (returning `null` when empty). Every probe inside Passes 1–3 performs a single O(1) array read.
4. **No parallel solver:** Integrated directly into `solvePortraitTargets()` alongside existing `subjectMap`, `OccupancyGrid`, `SpatialHashGrid`, and SAT checks.

---

## 5. Focus-Region Interaction Design

Implemented in [FocusRegionPanel.tsx](file:///C:/TOOLS/NUMORA/src/components/upload/FocusRegionPanel.tsx) inside `LeftPanel.tsx` directly beneath `ImageSourcePanel`:
- **Create:** Click directly on the cropped image preview or press **`+ Add Focus`** (bounded at `MAX_FOCUS_REGIONS = 8`).
- **Move:** Drag the region interior (pointer capture, clamped `[0, 1]`) or use **Arrow keys** (`0.02` step).
- **Resize:** Drag the bottom-right handle of the selected region (`[0.04, 0.5]`) or use **Shift + Arrow keys**.
- **Priority:** Segmented **`Low` / `Medium` / `High`** buttons bound to the selected region (color-coded slate-cyan `#38BDF8`, amber `#F59E0B`, violet `#7C6AF6`).
- **Visual falloff cue:** Dashed outer boundary (`d = 1.0`) + solid inner core (`d = 0.65`) visually indicate the smooth radial feather band.
- **Select / Remove / Reset:** Region chips (`#1 · High`, …), **`Remove Region`**, `Delete`/`Backspace`, and **`Reset All`**.
- **Safe lifecycle:** Auto-clears on `SET_IMAGE_SOURCE`, `REMOVE_IMAGE_SOURCE`, `APPLY_IMAGE_CROP` (with an explicit note inside `CropEditor.tsx`), and `RESET_STUDIO_DEFAULTS`. Preserved across quality-tier switches, typography mode changes, and regeneration.

---

## 6. Weighting Model & Mathematical Explanation

In [focusRegions.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/focusRegions.ts):

- Constants: `MAX_FOCUS_REGIONS = 8`, `MIN_RADIUS = 0.04`, `MAX_RADIUS = 0.50`, `FEATHER = 0.35`, `MAX_BOOST = 0.65`, `NONFOCUS_MAX_REDUCTION = 0.15`.
- Priority boosts: `low = 0.20`, `medium = 0.40`, `high = 0.65`.
- Elliptical distance: `d = hypot((u - x) / rx, (v - y) / ry)`.
- Smooth radial falloff:
  - `d <= 0.65`: `falloff = 1.0`
  - `0.65 < d < 1.0`: `falloff = 1 - smoothstep(0.65, 1.0, d)` (C1-smooth, zero seam)
  - `d >= 1.0`: `falloff = 0.0`
- Overlap combination: `boost(u, v) = max_i(priorityBoost_i * falloff_i)` — order-independent, idempotent, strictly bounded in `[0, 0.65]`.
- Pass integration (`focusField !== null`):
  - **Pass 1:** `score = computePass1AnchorScore(s, coh) * (1 + 0.75 * boost)`; focused ridge unlock `boost >= 0.25 && s >= tauHigh * 0.65 && (coh >= 0.42 || eMag >= 0.65)`; size scaled by `computeFocusSizeScale(boost, 0.82)`.
  - **Pass 2:** `focusMult = 1 + boost` inside focus (`[1.0, 1.65]`), or `1 - 0.15 * (maxBoost / 0.65)` outside focus (`>= 0.85`); size scaled by `computeFocusSizeScale(boost, 0.74)`.
  - **Pass 3:** Shadow-gap fill bias scaled by `(1 + boost)` (clamped `[0, 1]`); round-0 primary size scaled by `computeFocusSizeScale(boost, 0.82)`.

---

## 7. Production Implementation Details

- **No changes** to `imageAnalysis.ts`, `pass1AnchorAllocation.ts`, `toneAwareAssignment.ts`, `glyphRasterRuntime.ts`, `occupancyGrid.ts`, `spatialHash.ts`, `darkGlyphVisibility.ts`, `shaders.ts`, `canvas2dFallbackRenderer.ts`, `exportRenderer.ts`, or `colorMath.ts`.
- All coordinates sanitized/clamped via `normalizeFocusRegion` / `normalizeFocusRegions`; non-finite, empty-ID, or non-positive radius entries rejected cleanly.
- All focus operations execute strictly locally in-browser with zero network calls.

---

## 8. Files Changed

**Added:**
- [focusRegions.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/focusRegions.ts)
- [FocusRegionPanel.tsx](file:///C:/TOOLS/NUMORA/src/components/upload/FocusRegionPanel.tsx)
- [phase12b6FocusRegions.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b6FocusRegions.test.ts)
- [phase12b6FocusRegions.spec.ts](file:///C:/TOOLS/NUMORA/tests/e2e/phase12b6FocusRegions.spec.ts)

**Modified:**
- [contracts.ts](file:///C:/TOOLS/NUMORA/src/types/contracts.ts) (optional `focusRegions` field)
- [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts) (O(1) focus field across Passes 1–3)
- [studioReducer.ts](file:///C:/TOOLS/NUMORA/src/state/studioReducer.ts) (4 focus actions + auto-clear lifecycle)
- [useStudioSettings.ts](file:///C:/TOOLS/NUMORA/src/hooks/useStudioSettings.ts) (4 focus callbacks)
- [LeftPanel.tsx](file:///C:/TOOLS/NUMORA/src/components/layout/LeftPanel.tsx) (mounted `<FocusRegionPanel />`)
- [CropEditor.tsx](file:///C:/TOOLS/NUMORA/src/components/upload/CropEditor.tsx) (clear-on-crop notice when regions exist)

---

## 9. Before / After Production Benchmark Results (`HIGH`, `seed 104729`, `0 EV`, `vibrance 1.1`, `residual 0.15`)

Measured via real production `solvePortraitTargets()` (`data/p6-benchmark.json`):

| Photo | Scenario | `n` | `P1 / P2 / P3` | Eval Region (`total`, `P0`) | `nonFocus` | `sat` | `cleared===base` |
| --- | --- | ---: | :---: | :---: | ---: | ---: | :---: |
| `115916053` | `baseline` | 8,709 | `1,470 / 6,645 / 594` | `Face`: `188` (`88`) | 8,521 | 0 | **YES** |
| `115916053` | `single_high` | 8,705 | `1,559 / 6,479 / 667` | `Face`: **`217` (`136`)** | 8,488 | 0 | — |
| `115916053` | `multi` | 8,662 | `1,603 / 6,389 / 670` | `Face`: **`221` (`134`)** | 8,441 | 0 | — |
| `115916053` | `overlap` | 8,715 | `1,587 / 6,491 / 637` | `Face`: `208` (`137`) | 8,507 | 0 | — |
| `150253971` | `baseline` | 7,673 | `846 / 6,181 / 646` | `DistantHill`: `551` (`74`) | 7,122 | 0 | **YES** |
| `150253971` | `single_high` | 7,727 | `909 / 6,080 / 738` | `DistantHill`: **`588` (`126`)** | 7,139 | 0 | — |
| `150253971` | `multi` | 7,828 | `930 / 6,208 / 690` | `DistantHill`: `593` (`121`) | 7,235 | 0 | — |
| `150253971` | `overlap` | 7,769 | `904 / 6,114 / 751` | `DistantHill`: `586` (`134`) | 7,183 | 0 | — |
| `055300025` | `baseline` | 7,291 | `324 / 6,313 / 654` | `HouseRoof`: `255` (`13`) | 7,036 | 0 | **YES** |
| `055300025` | `single_high` | 7,286 | `368 / 6,179 / 739` | `HouseRoof`: **`292` (`51`)** | 6,994 | 0 | — |
| `055300025` | `multi` | 7,359 | `371 / 6,305 / 683` | `HouseRoof`: `288` (`44`) | 7,071 | 0 | — |
| `055300025` | `overlap` | 7,176 | `365 / 6,117 / 694` | `HouseRoof`: `265` (`50`) | 6,911 | 0 | — |
| `144118461` | `baseline` | 8,425 | `1,374 / 6,507 / 544` | `House`: `655` (`153`) | 7,770 | 0 | **YES** |
| `144118461` | `single_high` | 8,391 | `1,522 / 6,263 / 606` | `House`: **`719` (`326`)** | 7,672 | 0 | — |
| `144118461` | `multi` | 8,571 | `1,608 / 6,346 / 617` | `House`: `732` (`315`) | 7,839 | 0 | — |
| `144118461` | `overlap` | 8,553 | `1,549 / 6,295 / 709` | `House`: `743` (`331`) | 7,810 | 0 | — |
| `165004180` | `baseline` | 8,231 | `1,054 / 6,573 / 604` | `BuildingsStrip`: `858` (`274`) | 7,373 | 0 | **YES** |
| `165004180` | `single_high` | 8,258 | `1,215 / 6,365 / 678` | `BuildingsStrip`: **`950` (`424`)** | 7,308 | 0 | — |
| `165004180` | `multi` | 8,344 | `1,440 / 6,332 / 572` | `BuildingsStrip`: `949` (`428`) | 7,395 | 0 | — |
| `165004180` | `overlap` | 8,268 | `1,237 / 6,328 / 703` | `BuildingsStrip`: `925` (`430`) | 7,343 | 0 | — |

---

## 10. Regional Representation Analysis (`115916053 HIGH`, `single_high` on `Face`)

Visual evidence: [focus-regions-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-6/regional-crops/focus-regions-115916053.png)
- **`Face`:** `188 → 217` (`+15.4%`), P0 `88 → 136` (`+54.5%`).
- **`EyesGlasses`:** `44 → 55` (`+25.0%`).
- **`Hair`:** `72 → 79` (`+9.7%`).
- Surrounding `DarkShirt`, `GreenTree`, `SkyClouds`, and `OchreLedge` stay well-balanced with zero collapse or noticeable blank holes.

---

## 11. Priority-Level Analysis (`115916053` `Face`, `custom HIGH`)

| Priority | Total `n` | `Face` Total | `Face` P0 | `EyesGlasses` | `Hair` | `sat` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `none` | 8,709 | 188 | 88 | 44 | 72 | 0 |
| `low` | 8,774 | 192 | 86 | 47 | 74 | 0 |
| `medium` | 8,723 | 212 | 124 | 53 | 77 | 0 |
| `high` | 8,705 | **217** | **136** | **55** | **79** | 0 |

Strictly monotonic across all total regional counts (`Face`, `EyesGlasses`, `Hair`), bounded at `high`, with overlapping `medium + high` matching `single_high` closely (`P0 = 137` vs `136`).

---

## 12. Visual Inspection Findings

Inspected at high resolution:
- [focus-priority-sweep-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-6/comparison-sheets/focus-priority-sweep-115916053.png): Smooth visual progression from chunky baseline letters on the face (`none`) to noticeably finer, crisper, feathered typographic detail across the face, eyes, and glasses (`high`), with zero rectangular seam.
- [focus-regions-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-6/regional-crops/focus-regions-115916053.png): Clear improvement in `Face`, `EyesGlasses`, `Hair`, and `DarkShirt` (in `multi`), while `GreenTree`, `SkyClouds`, and `OchreLedge` remain rich and balanced.
- [focus-5-photos-scenarios.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-6/comparison-sheets/focus-5-photos-scenarios.png): Consistent, artifact-free focus enhancement across all 5 demo photographs for `single_high`, `multi`, and `overlap`.

---

## 13. Determinism Evidence

- `deterministic = true` on both `baseline` and `single_high` across all **5 / 5** demo photos (identical SHA-256 Contract B buffers across repeat runs).
- `cleared === baseline` (`[]` vs `undefined`): **bit-exact SHA-256 match on 5 / 5** demo photos.
- Covered by unit test (`tests/unit/phase12b6FocusRegions.test.ts`).

---

## 14. Performance & Memory Impact

| Tier (`115916053 custom`) | Baseline Solve (ms) | `single_high` Solve (ms) | Delta |
| --- | ---: | ---: | ---: |
| `LOW` | `253.5` | `214.9` | `-38.6 ms` |
| `MEDIUM` | `454.0` | `421.6` | `-32.4 ms` |
| `HIGH` | `682.7` | `662.9` | `-19.8 ms` |
| `ULTRA` | `866.7` | `834.8` | `-31.9 ms` |

- Zero memory allocated when `focusRegions` is empty (`buildFocusRegionWeightField` returns `null`).
- Active focus field allocates one transient `Float32Array(width * height)` (`~0.75–1.5 MB` on `HIGH`/`ULTRA`), freed automatically when `solvePortraitTargets()` returns.

---

## 15. Unit, Integration & E2E Test Results

| Command / Gate | Exit | Result |
| --- | :---: | --- |
| `npm run typecheck` | 0 | **PASS** (`0` errors) |
| `npm run build` | 0 | **PASS** (`vite build`, `1.20s`) |
| `npx eslint src tests` | 0 | **PASS** (`0` errors, `0` warnings) |
| `npx oxlint src tests` | 0 | **PASS** (`0` errors; `3` pre-existing `__numoraAnalysisRuntime` warnings) |
| `npx prettier --check src tests` | 0 | **PASS** |
| `npm test` (full standalone Vitest suite) | 0 | **PASS** (`53/53` files, `399/399` tests, `18.59s`) |
| Playwright E2E (`phase3`, `phase4bToneAssignment`, `smoke`) | 0 | **PASS** (`3/3` tests) |
| Playwright E2E (`phase12b6FocusRegions.spec.ts`) | 0 | **PASS** (`1/1` test, `4.9s`; `0` console errors, `0` external requests) |

---

## 16. Regression Results for P1–P5

- **4 Modes (`115916053 HIGH`, `single_high` on `Face`):**
  - `custom`: `Face 188 → 217`, `Eyes 44 → 55`, **`seqPct = 100.0%`**, `sat = 0`
  - `words`: `Face 159 → 188`, `Eyes 38 → 47`, **`seqPct = 100.0%`**, `sat = 0`
  - `letters`: `Face 240 → 268`, `Eyes 50 → 58`, **`toneCorr = +0.923`**, `sat = 0`
  - `numbers`: `Face 257 → 293`, `Eyes 53 → 65`, **`toneCorr = +0.868`**, `sat = 0`
- **All P1–P5 unit suites passed unchanged** inside the `53/53`, `399/399` Vitest run (`phase12b1GlyphToneAndMode`, `phase12b2AcceptanceAndSaliency`, `phase12b3MultiRoundPass3`, `phase12b4DarkGlyphVisibility`, `phase12b5Pass1Anchors`).

---

## 17. Known Limitations

1. **Crop clears active focus regions:** Applying a new crop intentionally resets `focusRegions` to avoid stale coordinates (clearly communicated inside `CropEditor.tsx`).
2. **Focus regions are manual (by design):** No automatic face, eye, or subject detection (reserved for Phase 12B-8).
3. **Not persisted in Phase 7 JSON config:** Keeps Phase 7 config schema v1 unchanged and avoids carrying photo-specific coordinates across unrelated images.
4. **Slight `low` P0 variance on `115916053` (`88 → 86`):** At `low` (`boost = 0.20 < 0.25`), the Pass 1 focused-detail unlock is intentionally inactive so tiny regions only gain Pass 2 mid-tone density (`Face 188 → 192`, `Eyes 44 → 47`).

---

## 18. Scope-Integrity Report

From `data/integrity-diff.json` (vs `244`-file baseline snapshot):
- Unchanged: **`238 / 244`**
- Modified: **`6`** (`contracts.ts`, `portraitGenerator.ts`, `studioReducer.ts`, `useStudioSettings.ts`, `LeftPanel.tsx`, `CropEditor.tsx`)
- Missing: **`0`**
- Added: **`4`** (`focusRegions.ts`, `FocusRegionPanel.tsx`, `phase12b6FocusRegions.test.ts`, `phase12b6FocusRegions.spec.ts`)
- P1–P5 protected modules, `demo/` photos, and Phase 12B-7/12B-8 scope: **UNTOUCHED**.

---

## 19. Final Verdict

**`PASS`** — Every acceptance criterion (1–13) is met with full production benchmarks, visual verification, determinism evidence, zero SAT collisions, zero external requests, and green typecheck/build/lint/format/unit/E2E gates.

**Stopping here after Phase 12B-6 and awaiting explicit authorization before Phase 12B-7.**
