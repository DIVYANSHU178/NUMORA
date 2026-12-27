# NUMORA — Phase 12A: Prioritised Implementation Recommendations (Proposed Phase 12B)

> **Status:** PROPOSAL ONLY — **NO code changes executed in Phase 12A.** Awaiting explicit user approval before starting Phase 12B.

---

## 1. Classification & Ranking of Candidate Improvements

| Priority | Category | Change | Target Defect | Expected Impact | Risk | Perf Cost | Determinism |
|---|---|---|---|---|---|---|---|
| **P1** | **Necessary** | **Fix inverted tone-aware glyph polarity on dark backgrounds** + honor `characterSourceMode` (or offer explicit toggle between *Reading Sequence* vs *Tone-Weighted*) | RC-5 | Fixes `I/Y/S` in bright sky vs `D/H/N` in dark shadows; unlocks **+5–8% visible sky/face ink** and removes monotonous `D/H/N` blobs on faces | Low | `0 ms` | Exact |
| **P2** | **Necessary** | **Rebalance Pass 2 / Pass 3 dark-vs-bright acceptance gate & eliminate `+0.10 * lum` sky bias in `saliency`** | RC-4, RC-2 | Cuts `brightVsDarkAcceptRatio` from **`8.5×–13.3×`** to **`~1.5×–2.5×`**; stops flat sky/clouds from out-competing midtone faces & dark clothing | Low | `0 ms` | Exact |
| **P3** | **Necessary** | **Multi-round, rotation-aware Pass 3 gap packing + tighter adaptive micro-glyph allowance inside voids** (while preserving strict non-overlap or optional user-controlled density packing) | RC-1, RC-6 | Raises `HIGH` budget fill from **`25–34%` → `50–65%+`**, pushes bbox union past **`~50% → ~65–72%`**, and makes `LOW → MEDIUM → HIGH → ULTRA` monotonically increase ink coverage | Medium | `+150–400 ms` (`HIGH`) | Exact |
| **P4** | **Necessary** | **Address dark neutral clothing/foliage visibility** — apply subtle luminance-aware minimum ink toe-lift inside WebGL2 source-texture shader (matching existing Contract B logic **without double-applying**), OR give dark neutral glyphs controlled legibility lift governed by `shadowInkFloor` | RC-3 | Directly lifts `DarkShirt` (`89% → ~55–65%` gap) and `DarkFoliage` (`92%` gap) so garments & trees read as **coloured typography** instead of pitch-black silhouettes | Medium (must guard CF-03 neutral-noise regression!) | `~0 ms` (GPU ALU) | Exact |
| **P5** | **Necessary (for portraits)** | **Anti-foliage/texture-budgeting in Pass 1** (cap high-frequency repetitive clutter clusters via spatial quota/suppression) + **multi-scale feature-preservation weighting** | RC-2 | Stops `GreenTree` from eating **`54.8%`** of Pass 1 anchors (`1,437/2,622`), reserving crisp small-glyph anchors for faces, eyes, glasses, and isolated high-value structures across *all* photos | Medium | `+5–15 ms` | Exact |
| **P6** | **Optional** | **User-controlled "Focus Region" pin/box** (manual subject priority multiplier + tighter `minGlyphSize` floor inside pinned box, zero ML!) | RC-2 (faces) | Delivers near-`face_crop` sharpness (`EyesGlasses` crisp!) on full-frame portraits with **0 B model, 0 false positives, 100% offline** | Low | `<1 ms` | Exact |
| **P7** | **Cosmetic** | **Review `DEFAULT_PORTRAIT_FIT_COVERAGE = 0.94`** (optional `0.98–1.0` full-bleed mode) | RC-7 | Reclaims up to **`11.64%`** pure `#07080B` outer border margin | Low | `0 ms` | Exact |
| **P8** | **Optional (Phase 13+)** | **Lazy-loaded optional local face detector** (WASM/ONNX, explicit user opt-in, strict fallback) | RC-2 | Automatic frontal-face focus box when user doesn't manually crop or pin | High (bundle size, license verification, WASM/Worker matrix) | Needs benchmark | Depends on runtime |
| **—** | **Unnecessary** | Increasing `shadowInkFloor` / `backgroundFillBias` default sliders alone | RC-1/RC-3 | Probe proved maxing *both* to `0.25` only moved `gap0` **`55.4% → 54.7%` (`-0.7 pp`)** | Low | `0 ms` | Exact |
| **—** | **Unnecessary** | Increasing `backgroundResidualStrength` above `0.25` to hide gaps | RC-1 | Turns typography into a hazy photograph over text; explicitly violates product goal | High (visual identity) | `0 ms` | Exact |
| **—** | **Unnecessary** | Increasing `maxParticles` further (`55k → 100k`) without fixing Pass 2/3 packing | RC-1/RC-6 | Hits the exact same `~50%` OBB wall and slows solver further | Low | Negative | Exact |

---

## 2. Recommended Narrow Phase 12B Implementation Sequence

1. **Step 1 — Polarity & `inkMass` Contract Fix (P1):**
   - Align `inkMass` documentation or calculation (`glyphRasterRuntime.ts` vs `contracts.ts`), flip dark-background tone-assignment polarity so bright regions receive higher ink mass than deep shadows, and respect `characterSourceMode` (with clear toggle/default).
2. **Step 2 — Pass 2/3 Gate & `saliency` Rebalance (P2):**
   - Reduce/remove `+0.10 * luminanceSmooth` sky bias in `imageAnalysis.ts`.
   - Rebalance `baseAcceptProb` and Pass 3 `shadowCutoff` so dark subjects and midtone faces compete fairly against bright flat skies.
3. **Step 3 — Multi-Round Rotation-Aware Pass 3 + Spatial Pass 1 Clutter Cap (P3 + P5):**
   - Raise `maxPass2Attempts` / add a multi-round Pass 3 trying rotated candidate fits + progressive occupancy ceiling so `HIGH`/`ULTRA` deliver real monotonic ink-coverage gains.
   - Add deterministic per-tile Pass 1 anchor quota so dense tree leaves (`54.8%`) cannot starve isolated faces/subjects.
4. **Step 4 — Shader Dark-Neutral Legibility Lift Guarded by `shadowInkFloor` (P4):**
   - Evaluate (against `CF-03` neutral-noise benchmarks!) whether a conservative, bounded toe-lift applied **once** inside the WebGL2 source-texture path restores `DarkShirt` & `DarkFoliage` without creating a grey veil on pure black backgrounds (`luma === 0` must remain `0`).
5. **Step 5 — Regression & Visual Re-Verification:**
   - Re-run the exact Phase 12A 5-photo × 4-tier diagnostic script comparing **Before vs. After** on: `gap0`, `lostGap`, `bboxUnion`, `rasterInk`, `DarkShirt` & `DarkFoliage` `vis0`, `EyesGlasses` target count & visual recognisability, monotonic `LOW→MEDIUM→HIGH→ULTRA` ink scaling, zero `CF-03`/`CF-05B`/`CF-06B` regressions, and deterministic seed parity.

---

## 3. Likely Phase 12B Files (Minimal Surface)

- `src/engine/portrait/portraitGenerator.ts` (Pass 1 quota, Pass 2/3 gates, multi-round gap filling, `characterSourceMode` check)
- `src/engine/portrait/toneAwareAssignment.ts` (dark-background ink polarity)
- `src/engine/portrait/occupancyGrid.ts` (multi-round `findGaps` support if needed)
- `src/engine/image/imageAnalysis.ts` (`saliency` luminance weight rebalance)
- `src/engine/typography/glyphRasterRuntime.ts` (`inkMass` alignment if changed)
- `src/engine/renderer/shaders.ts` (**only if P4 is approved** — guarded by `uShadowInkFloor` with `luma === 0` preserved)
- `src/state/studioConfig.ts` (only if tier bounds are tuned after P3)
- New unit tests under `tests/unit/` covering determinism, Pass 1 quota, polarity, and dark-region floor invariants.

---

## 4. Regression Risks to Guard in Phase 12B

- **CF-03 Pure-Black & Neutral-Noise Invariant:** `luma === 0` and `alpha === 0` MUST stay invisible; near-black sensor noise must not turn into a grey veil.
- **CF-05B Vibrance Parity:** CPU vs GLSL vibrance transformation must remain single-pass (never double-processed).
- **Contract B (40 B) / Contract C (96 B) Frozen Layouts:** Must remain completely untouched.
- **Strict Non-Overlap Invariant (`spacingFactor >= 1.0`):** `findFirstCollisionPair` must remain `null` unless the user explicitly opts into an overlap mode.
- **Solver Latency Budget:** Keep `HIGH` total solve + analysis under `~2.5 s` in main/worker threads; preserve cooperative yielding & cancellation responsiveness.
- **Historical Determinism:** Same seed + same image + same config must yield bit-identical Contract B buffers.

---

## 5. Gate

**Phase 12A is COMPLETE.** Zero production files were modified. Do **NOT** begin Phase 12B until the user reviews these seven reports and approves the specific Phase 12B scope (`P1–P4`, `P5`, optional `P6`, optional `P7`).
