# Phase 12B-10 — Final Completion Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Root:** `C:\TOOLS\NUMORA`  
**Phase:** 12B-10 — Advanced Portrait Fidelity, Anatomical Detail Preservation & Adaptive Glyph Coverage Engineering  
**Final Verdict:** **`PASS WITH DOCUMENTED LIMITATIONS`**

---

## 1. Executive Summary

Phase 12B-10 diagnosed and remediated the **universal face coverage hole defect** affecting all 5 local portrait fixtures in the pre-P10 pipeline (`faceGeom` trailed whole-frame coverage by `−0.45 pp` to `−6.10 pp` on 5/5 portraits, worst on `EyesGlasses` at `33.95%` on the canonical backlit portrait `IMG_20260915_115916053_HDR.jpg`).

Without adding dependencies, cloud APIs, external ML models, or fabricated facial templates, Phase 12B-10 introduced a pure, deterministic **hybrid image-derived facial detail field** ([facialDetailField.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/facialDetailField.ts)) integrated into [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts):

- Separates `manualFocusField` (exact P6 preserved) from `facialDetailField` (`null` fallback when no faces active).
- Normalizes real local structural detail (`0.45 * edgeMagnitude + 0.30 * localContrast + 0.25 * dog`) per detected face via deterministic 256-bin `p90` histogram + 3×3 smoothing.
- Adapts glyph sizing from `0.88×` on smooth facial planes down to `0.72×` on crisp anatomical features (eyes, eyebrows, glasses, nostrils, mouth, jaw contour).
- Enables backlit `facialDetailRidge` Pass 1 anchors, bounded Pass 2 acceptance (`[1.0, 1.70]` inside face, `0.90` outside), and face-first Pass 3 gap refinement.

---

## 2. Headline Results

- **5 / 5 human portraits improved face geometric coverage** (`+1.34 pp` to `+4.88 pp`), with **4 / 4 supplemental head-and-shoulders portraits gaining `+88` to `+100` face glyphs**:
  - `IMG_20260915_115916053_HDR.jpg`: Face `37.01% → 41.89%` (**+4.88 pp**); `Face` box `37.01% → 42.35%` (**+5.34 pp**); `EyesGlasses` `33.95% → 42.71%` (**+8.76 pp**); `Hair` `37.18% → 44.54%` (**+7.36 pp**).
  - `artistic-colour.webp`: `39.93% → 41.27%` (`+88` glyphs).
  - `classic-studio.webp`: `40.14% → 42.45%` (`+100` glyphs).
  - `dramatic-lighting.webp`: `39.09% → 41.85%` (`+98` glyphs — exceeds whole-frame `41.67%`).
  - `natural-portrait.webp`: `41.39% → 42.75%` (`+100` glyphs).
- **4 / 4 non-face canonical HDR landscapes:** **bit-exact identical to P9 (`p9DiffPx = 0`, `maxDelta = 0`)**.
- **All P1–P9 invariants preserved:** `100%` exact `custom`/`words` sequence (`0` mismatches), deterministic byte-identical output (`4/4` modes), `0` SAT collisions, `0` center/corner OOB (`margin = 0`, `maxOvershoot = 0`), `0` external network requests.
- **Full verification passing:** `typecheck` exit `0`, `build` exit `0` (`1.23 s`), `lint` exit `0` (`0` errors, `3` pre-existing warnings), `npm test` **`57/57` files (`417/417` tests)**, targeted Playwright E2E **`12/12` passed**.

---

## 3. Documented Limitations (Why `PASS WITH DOCUMENTED LIMITATIONS`)

1. **Full-Body Framing Resolution Ceiling:** On `IMG_20260915_115916053_HDR.jpg`, the face occupies only `13.4% × 10.0%` of the frame (`~139` face glyphs, `50` in `EyesGlasses` at `HIGH`). Individual irises/pupils cannot be resolved from ~50 characters without closer framing or cropping.
2. **No Real-World Multi-Face Fixture:** Neither `demo/` nor `public/samples/` contains a multi-face photograph; multi-face `max`-merge behavior is verified via unit tests only.
3. **No Semantic Facial-Part Labeling:** Without an external multi-MB landmark model, the hybrid field distinguishes high-contrast structural facial detail from smooth skin planes rather than semantically labeling left eye vs. glasses frame vs. nostril.
4. **Pre-Existing Items Carried Forward:** `3` pre-existing `oxlint` warnings (`__numoraAnalysisRuntime`) and intentional Phase 0 historical E2E baseline drift (`phase0FidelityBaseline.spec.ts`).

---

## 4. Complete Deliverable Index

1. [INITIAL_PORTRAIT_DIAGNOSIS.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/INITIAL_PORTRAIT_DIAGNOSIS.md)
2. [BENCHMARK_CORPUS.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/BENCHMARK_CORPUS.md)
3. [FACIAL_FIDELITY_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/FACIAL_FIDELITY_REPORT.md)
4. [GAP_AND_COVERAGE_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/GAP_AND_COVERAGE_REPORT.md)
5. [GLYPH_DISTRIBUTION_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/GLYPH_DISTRIBUTION_REPORT.md)
6. [COLOUR_AND_TONE_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/COLOUR_AND_TONE_REPORT.md)
7. [VISUAL_COMPARISON_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/VISUAL_COMPARISON_REPORT.md)
8. [PERFORMANCE_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/PERFORMANCE_REPORT.md)
9. [REGRESSION_TEST_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/REGRESSION_TEST_REPORT.md)
10. [FINAL_COMPLETION_REPORT.md](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/FINAL_COMPLETION_REPORT.md)
