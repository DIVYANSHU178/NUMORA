# Phase 12B-10 — Visual Comparison Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-10  
**Renderer:** Production WebGL2 (`createIsolatedExportSurface(..., { forceBackend: 'webgl2' })`)  
**Script:** [run-phase12b10-visual.mjs](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/scripts/run-phase12b10-visual.mjs)

---

## 1. Inspected Comparison Sheets

1. [sheet-115916053-p9-vs-p10.png](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/comparison-sheets/sheet-115916053-p9-vs-p10.png) — Source | P9/P8 Before (`res=0.15`) | P10 Hybrid (`res=0.15`) | 4× Abs Diff
2. [sheet-115916053-face-crops.png](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/comparison-sheets/sheet-115916053-face-crops.png) — High-magnification Face Crop: Source | P9/P8 (`res=0.15`) | P10 (`res=0.15`) | P9/P8 (`res=0`) | P10 (`res=0`)
3. [sheet-115916053-nores-p9-vs-p10.png](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/comparison-sheets/sheet-115916053-nores-p9-vs-p10.png) — Pure Typography (`res=0`): P9/P8 | P10 | 4× Abs Diff
4. [sheet-115916053-modes.png](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/comparison-sheets/sheet-115916053-modes.png) — `custom` | `words` | `letters` | `numbers`
5. [sheet-samples-p10.png](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/comparison-sheets/sheet-samples-p10.png) — 4 Supplemental Portraits: Source | No-Face-Aware (`res=0.15`) | P10 Hybrid (`res=0.15`) | Face Crop (`res=0.15`) | Face Crop (`res=0`)

---

## 2. Visual Findings (Direct Image Inspection)

### A. Canonical Full-Body Portrait (`IMG_20260915_115916053_HDR.jpg`)
- **Face Crop (`sheet-115916053-face-crops.png`):** In P9/P8, the forehead, right cheek, and glasses band showed noticeable dark gaps (`Face = 37.01%`, `EyesGlasses = 33.95%`). In P10, both the `res=0.15` and pure-typography `res=0` crops show substantially fuller, more continuous warm skin-tone glyphs across the forehead, eye/glasses bridge, cheeks, nose, and chin (`Face = 42.35%`, `EyesGlasses = 42.71%`).
- **Full Frame (`sheet-115916053-p9-vs-p10.png` & `sheet-115916053-nores-p9-vs-p10.png`):** Overall scene balance (beige wall, blue sky/clouds, green tree, ochre ledge, white trousers, dark shirt) remains coherent and natural. The `4× Abs Diff` image confirms changes spread across the frame due to deterministic PRNG stream shift after modifying face Pass 1/2/3 consumption, while aggregate background coverage shifts stay ≤ `0.63 pp`.
- **Honest Visual Limitation:** Because the face occupies only `~64 × 64 px` (`13.4% × 10.0%` of the frame) on this full-body photograph, ~`139` glyphs (`50` in `EyesGlasses`) physically limit micro-feature sharpness (individual irises/pupils). The face reads as a warm, balanced, glasses-wearing silhouette rather than a macro close-up portrait.

### B. Four-Mode Comparison (`sheet-115916053-modes.png`)
- All four modes retain the subject silhouette, sky/foliage separation, and zero overlapping glyphs.
- `letters` (`n=10,481`) and `numbers` (`n=11,358`) appear visibly brighter and denser than locked-sequence `custom` (`n=8,709`) and `words` (`n=7,799`) due to tone-aware ink-mass matching.

### C. Supplemental Portraits (`sheet-samples-p10.png`)
Across all 4 head-and-shoulders portraits (`artistic-colour`, `classic-studio`, `dramatic-lighting`, `natural-portrait`), P10 Hybrid produces **clearly sharper, more recognizable typography portraits** than the `No-Face-Aware` baseline:
- **`artistic-colour.webp`:** Eyes, eyebrows, nose bridge, lips, and dual-tone blue/warm gel lighting read crisply even at `res=0`.
- **`classic-studio.webp`:** Balanced facial planes, well-defined eyes/brows/mouth, and dark hair texture cleanly separated from the neutral studio backdrop.
- **`dramatic-lighting.webp`:** Strong 3/4 rim-lit cheek/nose/eye contour with face coverage (`41.85%`) exceeding whole-frame coverage (`41.67%`).
- **`natural-portrait.webp`:** Clear eye/mouth/nose definition paired with soft daylight skin tones and complex curly-hair boundary separation.

### D. Four Non-Face Canonical HDR Landscapes
Every rendered pixel of `150253971`, `055300025`, `144118461`, and `165004180` matches P9's `after-*-webgl2.png` output with **`p9DiffPx = 0` and `maxDelta = 0`** (bit-exact unchanged).
