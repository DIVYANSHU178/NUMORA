# NUMORA — Phase 12B-1: Implementation Report

**Date:** 2026-12-26  
**Workspace:** `C:\TOOLS\NUMORA`  
**Phase Type:** Bounded implementation + targeted verification (Priority P1)  
**Status:** **COMPLETE — Awaiting review and explicit approval before Phase 12B-2**

---

## 1. Initial Inspection Findings & Confirmed Root Causes

Direct source inspection confirmed all three Phase 12A findings:

1. **Contract-mismatch in `inkMass`** ([glyphRasterRuntime.ts](file:///C:/TOOLS/NUMORA/src/engine/typography/glyphRasterRuntime.ts#L358-L359)): Divided `ink.inkPixelCount` (pixels with `alpha > 8` on the `128×128` measurement canvas) by `boxSize * boxSize` (`16,384`) instead of the tight visual glyph box `visualWidthPx * visualHeightPx` documented in [contracts.ts](file:///C:/TOOLS/NUMORA/src/types/contracts.ts#L141).
2. **Inverted dark-background tone polarity** ([toneAwareAssignment.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/toneAwareAssignment.ts#L76-L80)): `pool.weighted` is sorted ascending (`[0]` = lowest `inkMass`, `[len-1]` = highest `inkMass`), yet `desiredMass` interpolated from `maxMass` at `lum = 0` down to `minMass` at `lum = 1`.
3. **Unenforced `characterSourceMode`** ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts)): `studioReducer.ts` already wrote `config.characterSourceMode` cleanly on both `SET_CHARACTER_SOURCE_MODE` and `SET_CHARACTER_SOURCE_TEXT`, and `analysisRunner.ts` forwarded `config` intact to the worker, but `solvePortraitTargets()` called `selectToneAwareGlyph()` unconditionally regardless of mode — contradicting [contracts.ts](file:///C:/TOOLS/NUMORA/src/types/contracts.ts#L136-L137).

No new UI control or configuration field was required.

---

## 2. Exact Files Modified & Added

### Production Files Modified (3)
| File | SHA-256 (Before → After) | Summary of Change |
|---|---|---|
| [glyphRasterRuntime.ts](file:///C:/TOOLS/NUMORA/src/engine/typography/glyphRasterRuntime.ts#L351-L369) | `8ad91391...` → `927c676f...` | Normalize `inkMass` by tight glyph box `visualWidthPx * visualHeightPx` with finiteness, positivity, and `[0, 1]` clamp guards. |
| [toneAwareAssignment.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/toneAwareAssignment.ts#L77-L82) | `fdc8de68...` → `0b23037d...` | Reverse polarity to `minMass + (maxMass - minMass) * lum` so dark regions select lower-ink glyphs and bright regions select higher-ink glyphs. |
| [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts) | `449433ca...` → `02f94dcb...` | Export `isToneAwareAssignmentEnabled(mode)` (`mode !== 'custom' && mode !== 'words'`). Skip tone reassignment in `custom`/`words` modes; reserve active sequence max aspect during placement so Pass 4 preserves 100% exact reading order with zero SAT collisions. |

### Test Files Modified (3) & Added (1)
- Updated [toneAwareAssignment.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/toneAwareAssignment.test.ts) — updated polarity assertions (`0 → 'I'`, `0.5 → 'A'`, `1 → 'N'`).
- Updated [phase5bAllocation.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase5bAllocation.test.ts) — explicitly set `characterSourceMode: 'letters'` and asserted `pearson > 0.3`.
- Updated [phase6bAlpha.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase6bAlpha.test.ts) — explicitly set `characterSourceMode: 'letters'` and asserted `pearson > 0.3`.
- Added [phase12b1GlyphToneAndMode.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b1GlyphToneAndMode.test.ts) — 15 new unit/integration tests covering tight-box `inkMass`, clamping/edge cases, dark-background monotonicity, and `custom`/`words`/`letters`/`numbers` mode semantics + determinism + zero SAT collisions.

### Protected / Prohibited Files Untouched
SHA-256 diff ([integrity-diff.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/data/integrity-diff.json)): **`231/237` unchanged**, `0` removed, **`0` prohibited files touched** (including `shaders.ts`, `backgroundResidual.ts`, `canvas2dGlyphMetrics.ts`, `canvas2dFallbackRenderer.ts`, `exportRenderer.ts`, `videoCodecPipeline.ts`, Contract B/C layouts, Pass 1–3 acceptance, saliency, occupancy, SpatialHash/SAT, and all 5 HDR `demo/` photos).

---

## 3. Five-Photo & Four-Mode Summary (Measured Facts)

All runs: `Inter 600`, `HIGH`, `0 EV`, `vibrance: 1.1`, `#07080B`, `seed: 104729`, `externalRequestCount: 0`.

### Custom Mode (`DIVYANSHU`) — 5 Original HDR Demo Photos

| Photo | Placed (Before → After) | Seq Match (Before → After) | Pearson `r` (Before → After) | `vis0` (Before → After) | `vis15` (Before → After) | Solve ms (Before → After) | SAT Collisions |
|---|---:|---:|---:|---:|---:|---:|---:|
| `115916053` | 10,172 → 8,858 | `11.2%` → **`100.0%`** | `-0.937` → **`0.003`** | 21.0% → 18.0% | 24.8% → 21.1% | 976 → **889** | **0** |
| `150253971` | 9,133 → 7,681 | `11.0%` → **`100.0%`** | `-0.956` → **`0.002`** | 12.8% → 11.3% | 14.7% → 12.9% | 697 → **664** | — |
| `055300025` | 7,562 → 7,170 | `11.3%` → **`100.0%`** | `-0.888` → **`0.000`** | 13.8% → 11.2% | 16.9% → 13.7% | 752 → **686** | — |
| `144118461` | 9,507 → 8,603 | `11.0%` → **`100.0%`** | `-0.940` → **`0.000`** | 16.2% → 14.1% | 19.2% → 16.6% | 929 → **874** | — |
| `165004180` | 8,966 → 7,988 | `11.1%` → **`100.0%`** | `-0.945` → **`0.003`** | 19.2% → 15.8% | 22.7% → 18.7% | 807 → **803** | — |

### Mode Matrix (`115916053 @ HIGH`)

| Mode | Placed (B → A) | Seq Match (B → A) | Pearson `r` (B → A) | Dark→Mid→Bright `inkMass` (A) | `vis0` (B → A) | SAT Collisions |
|---|---:|---:|---:|---|---:|---:|
| **`letters`** (`A-Z`) | 9,152 → **11,589** | 3.6% → 3.8% | `-0.980` → **`+0.923`** | `0.386 → 0.527 → 0.772` | 22.0% → **24.7%** | **0** |
| **`numbers`** (`0-9`) | 11,592 → 11,374 | 10.0% → 10.2% | `-0.921` → **`+0.865`** | `0.422 → 0.446 → 0.532` | 21.7% → 21.1% | **0** |
| **`words`** (`NUMORA PORTRAIT LIGHT`) | 8,566 → 7,040 | 7.2% → **`100.0%`** | `-0.924` → **`-0.001`** | `0.560 / 0.565 / 0.562` | 20.8% → 14.6% | **0** |

### Visual Observations
- [phase12b1-tone-modes-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/comparison-sheets/phase12b1-tone-modes-before-after.png): `letters A-Z AFTER` is visibly brighter and fuller across the sky, clouds, and wall (`+2,437` targets, `+2.7 pp` `vis0`).
- [phase12b1-crops-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/regional-crops/phase12b1-crops-before-after.png): `Sky AFTER (custom)` and `Face AFTER (custom)` eliminate the monotonous `S/Y/V` and `D/H/N` blobs and clearly display `DIVYANSHU` characters in balanced distribution.
- [phase12b1-5-photos-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/comparison-sheets/phase12b1-5-photos-before-after.png): All 5 `custom` renders preserve reading order cleanly, with a slightly lower target density (`-5%` to `-16%`) because reserving `sequenceMaxAspect` (`0.956`) prevents narrow `I` / `S` slots from colliding with wider swapped reading-order letters.

---

## 4. Verification Results

| Gate | Command | Result | Notes |
|---|---|---|---|
| TypeScript | `npm run typecheck` | **PASS** (`0`) | Both `tsconfig.json` and `tsconfig.node.json` clean |
| Production Build | `npm run build` | **PASS** (`0`) | Built in `1.20s` |
| ESLint | `npx eslint src tests` | **PASS** (`0`) | 0 errors |
| oxlint | `npx oxlint src tests` | **PASS** (`0`) | 0 errors, 3 pre-existing `__numoraAnalysisRuntime` warnings |
| Prettier | `npx prettier --check src tests` | **PASS** (`0`) | All matched files formatted after formatting the 2 touched files |
| Full Unit Suite | `npm test` | **PASS** (`0`) | **48/48 test files, 363/363 tests passed** (`18.98s`) |
| Relevant Playwright E2E | `npx playwright test phase4bToneAssignment phase3 smoke` | **PASS** (`0`) | **3/3 passed** (`22.0s`) |

*(Note: Pre-existing historical audit scripts outside `src/`/`tests/` were not re-linted; the other 18 E2E specs were not re-run in this bounded phase.)*

---

## 5. Known Limitations & Deviations / Hand-Off Notes for Phase 12B-2

1. **Sequence-preserving placement trade-off:** Reserving `sequenceMaxAspect` in `custom`/`words` modes guarantees 100.0% exact reading order with 0 SAT collisions, but reduces target count by `5–16%` (`vis0` `-1.5 to -3.4 pp` on `DIVYANSHU`). This is out of Phase 12B-1's scope to address via Pass 2/3 packing and should be considered in Phase 12B-2.
2. **Tight-box `inkMass` vs. perceived visual weight:** Under tight-box normalization, narrow solid `I` scores `1.000` (clamped from AA fringe) while wide `M` scores `0.6404`. That strictly matches the documented `contracts.ts` definition (tight-box fill density), and in `letters A-Z` mode `I` clusters naturally inside the brightest cloud highlights while `B`/`E`/`I` lift cloud density. Whether perceived weight should remain separate from tight-box fill density is an open design question for future phases.
3. **Remaining Phase 12A issues intentionally deferred:** Pass 2/3 dark-vs-bright acceptance gate, saliency `+0.10 * lum` sky bias, multi-round gap filling, Pass 1 foliage clutter cap, and dark-neutral shader toe-lift were **not** modified.

---

## 6. Linked Phase 12B-1 Evidence
- [GLYPH_INK_MASS_COMPARISON.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/GLYPH_INK_MASS_COMPARISON.md)
- [TONE_ASSIGNMENT_COMPARISON.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/TONE_ASSIGNMENT_COMPARISON.md)
- [CHARACTER_SOURCE_MODE_VERIFICATION.md](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/CHARACTER_SOURCE_MODE_VERIFICATION.md)
- [metrics-before.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/data/metrics-before.json) | [metrics-after.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/data/metrics-after.json) | [integrity-diff.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-1/data/integrity-diff.json)
