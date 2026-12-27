# NUMORA — Phase 12B-8 Report: Face Detection and Face-Aware Portrait Optimization

**Project:** NUMORA — Generative Typography Portrait Studio  
**Root:** `C:\TOOLS\NUMORA`  
**Phase:** 12B-8 (Face Detection)  
**Scope Boundary:** Phase 12B-8 only — **Phase 12B-9 has NOT been started.**  
**Final Recommendation:** **CONDITIONALLY APPROVED (`PASS WITH LIMITATIONS`)**

---

## 1. Executive Summary

Phase 12B-8 introduces a strictly local, deterministic, zero-dependency face-localization stage to NUMORA using the MIT-licensed Pico binary decision-tree cascade (`public/models/facefinder`, `239,632` bytes), executed off the main thread inside the existing Web Worker, exposed through a compact UI section with distinct status states and non-interactive overlay visualization, and integrated into `solvePortraitTargets()` as a separate optional weight field merged via `max` with manual focus regions.

- **Real portrait detection (`IMG_20260915_115916053_HDR.jpg`):** Detected **`face-1`** at `{ x: 0.2262, y: 0.3746, width: 0.1338, height: 0.1003 }` (**`92.5%` confidence**, `rawScore: 90.74`, `init: 2.5 ms`, `infer: 179.9 ms`) against ground-truth `verified-regions.json` (`x: 0.22, y: 0.36, w: 0.14, h: 0.13`).
- **Non-face landscape photos (`4/4`):** `0` false positives (`no-faces` status), producing **bit-exact identical** outputs vs baseline.
- **Safety & invariants:** `0` SAT collisions, `0` center-OOB, `0` corner-OOB, `100.0%` `custom`/`words` sequence fidelity, `off == raw: true`, `detOn: true`, and `0` external network requests.
- **Recommendation:** **Conditionally approved (`PASS WITH LIMITATIONS`)** because real multi-face/profile/occluded photos are not in the 5-photo `demo/` corpus, `window.FaceDetector` is unavailable in headless Chromium, and `custom` mode exhibited a modest sub-region tradeoff (`Face` count `+3.1%`, `EyesGlasses` count `55 → 47`) due to bounding-box resizing without anatomical landmarks.

---

## 2. Root-Cause Analysis

Before Phase 12B-8, NUMORA had no face-localization capability:
- `subjectAnalysis.ts` computed generic structural signals (edge magnitude, local contrast, DoG) with no semantic face awareness.
- `focusRegions.ts` supported only manually placed elliptical priority regions.
- `window.FaceDetector` (Shape Detection API) is unavailable in headless Chromium 159 (`hasFaceDetector: false`), Firefox, and Safari.

---

## 3. Architecture

1. **Detection engine:** [`src/engine/portrait/faceDetection.ts`](file:///C:/TOOLS/NUMORA/src/engine/portrait/faceDetection.ts) (pure TS Pico cascade unpacker/runner/NMS, input validation, bounding-box clamping, deterministic ordering, explicit state model, optional `createNativeShapeDetectionProvider`, lazy same-origin model loader).
2. **Off-main-thread execution:** `DETECT_FACES` / `CANCEL_FACE_DETECTION` / `FACES_DETECTED` messages inside existing [`analysisRunner.ts`](file:///C:/TOOLS/NUMORA/src/engine/portrait/analysisRunner.ts) and [`generationCoordinator.ts`](file:///C:/TOOLS/NUMORA/src/engine/portrait/generationCoordinator.ts), using `extractCroppedRgbaFromBitmap` (EXIF-upright + active crop) and exactly-once `ImageBitmap.close()`.
3. **State & invalidation:** Separate `faceDetection: StudioFaceDetectionState` in [`studioConfig.ts`](file:///C:/TOOLS/NUMORA/src/state/studioConfig.ts) and [`studioReducer.ts`](file:///C:/TOOLS/NUMORA/src/state/studioReducer.ts); auto-cleared on image replace, remove, crop apply, and studio reset.
4. **Solver integration:** Optional `detectedFaces` and `faceAwareEnabled` on `GenerationConfig` ([`contracts.ts`](file:///C:/TOOLS/NUMORA/src/types/contracts.ts)); separate `autoFaceField` merged via `Math.max` with manual `focusField` in [`portraitGenerator.ts`](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts).
5. **UI & overlay:** [`FaceDetectionPanel.tsx`](file:///C:/TOOLS/NUMORA/src/components/upload/FaceDetectionPanel.tsx) in [`LeftPanel.tsx`](file:///C:/TOOLS/NUMORA/src/components/layout/LeftPanel.tsx) + non-interactive emerald solid boxes (`F1`, `F2`, …) in [`FocusRegionPanel.tsx`](file:///C:/TOOLS/NUMORA/src/components/upload/FocusRegionPanel.tsx).

See [`DETECTION_ENGINE.md`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/DETECTION_ENGINE.md) and [`INTEGRATION_ANALYSIS.md`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/INTEGRATION_ANALYSIS.md) for full details.

---

## 4. Detector Details

- **Algorithm / Model:** Pico binary decision-tree cascade (`public/models/facefinder`, `239,632` bytes, SHA-256 `d8014993e7298c7b1865d1f8b855d6dbf4ec5c808bf879e2091ab6837abf90cd`).
- **Source & License:** `nenadmarkus/pico` commit `6ed0feb156a66965b0383fa0e1f5cf2573239567` (`bench/cascades/facefinder`), **MIT License** ([`LICENSE-PICO-MIT.txt`](file:///C:/TOOLS/NUMORA/public/models/LICENSE-PICO-MIT.txt), SHA-256 `3769f26981094bcd4e45134dc3101f9e2fbde28c2bfe15534557b4c089f2f521`).
- **Dependencies added:** **0** npm packages.
- **Local execution:** Lazy same-origin fetch of `/models/facefinder` only when user clicks **Detect Faces**; rejects external URLs; `0` uploads, `0` cloud APIs.
- **Limitations:** Frontal/near-frontal upright faces only; no landmarks, recognition, emotion, age, gender, or segmentation.

---

## 5. Integration Summary

- Manual `config.focusRegions` is **never** overwritten, modified, or evicted (verified with `8` manual regions + detected faces).
- Disabling face prioritization (`faceAwareEnabled = false`) or having no detections returns `autoFaceField = null` → **bit-exact baseline output**.
- Multiple faces receive equal confidence-tiered priorities (`>= 0.50 → 'high'`, `>= 0.25 → 'medium'`, `< 0.25 → 'low'`) combined via `max` (never stacked multiplicatively).
- No anatomical eye/nose/mouth landmarks are fabricated.
- Exports (`PNG`/`JPEG`/`SVG`/`WebM`/`MP4`/`GIF`) are untouched and never include detection overlays.

---

## 6. Benchmark Results Summary

Full tables in [`BENCHMARK_RESULTS.md`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/BENCHMARK_RESULTS.md) and [`data/benchmark-results.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/data/benchmark-results.json). Visual comparison: [`115916053-face-off-vs-on.png`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/comparison-sheets/115916053-face-off-vs-on.png).

- **`115916053` (`custom HIGH`, `Numora Inter 600`):** `F1 92.5%` detected (`179.9 ms`), `n: 8,598 → 8,556`, `geom: 44.61% → 44.35%`, `FaceCnt: 194 → 200 (+3.1%)`, `EyesCnt: 55 → 47 (−14.5%, disclosed)`, `HairCnt: 72 → 77 (+6.9%)`, `sat: 0`, `cOOB: 0`, `cornerOOB: 0`.
- **`words`:** `FaceCnt: 174 → 189 (+8.6%)`, `EyesCnt: 43 → 49 (+14.0%)`, `seq: 100.0%`, `sat: 0`, `cOOB: 0`, `cornerOOB: 0`.
- **`letters`:** `FaceCnt: 213 → 227 (+6.6%)`, `EyesCnt: 46 → 61 (+32.6%)`, `corr: 0.9566 → 0.9558`, `sat: 0`, `cOOB: 0`, `cornerOOB: 0`.
- **`numbers`:** `FaceCnt: 246 → 268 (+8.9%)`, `EyesCnt: 56 → 70 (+25.0%)`, `corr: 0.7478 → 0.7488`, `sat: 0`, `cOOB: 0`, `cornerOOB: 0`.
- **4 Non-face landscape photos (`150253971`, `055300025`, `144118461`, `165004180`):** All `no-faces` (`0` false positives), `off == raw: true`, `detOn: true`, `sat: 0`, `cOOB: 0`, `cornerOOB: 0`.

---

## 7. Performance

- **Model init (first call only, cached thereafter):** `1.1–6.4 ms` (`2.5 ms` on `115916053`).
- **Inference time (`maxEdgePx: 480`, 5 photos):** `104.9–179.9 ms` inside Web Worker (zero main-thread blocking).
- **Resolution scaling (`115916053`):** `320 px → 69.3 ms`, `384 px → 94.9 ms`, `480 px → 161.7 ms`, `640 px → 216.6 ms`.
- **Startup payload:** `0` bytes extra until user clicks **Detect Faces** (`facefinder` fetched lazily).
- **Solve time impact:** Negligible (neutral or slightly faster: `867.6 → 830.8 ms` on `115916053`).

---

## 8. Testing & Regression Analysis

Full details in [`REGRESSION_RESULTS.md`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/REGRESSION_RESULTS.md).

- **`npm test`:** **55/55 files, 412/412 tests passed** (`19.13s`), including all P1–P7 suites and new `phase12b8FaceDetection.test.ts` (`8/8`).
- **Playwright E2E:** `phase12b8FaceDetection.spec.ts` (**2/2**, `9.8s`), `phase12b6FocusRegions.spec.ts` (**1/1**, `4.8s`), `phase3.spec.ts` (**1/1**, `3.6s`), `phase4bToneAssignment.spec.ts` (**1/1**, `12.9s`), `smoke.spec.ts` (**1/1**, `387ms`).
- **Static checks:** `typecheck` (**0 errors**), `vite build` (**1.15s**), `eslint src tests` (**0 errors, 0 warnings**), `oxlint src tests` (**0 errors**, `3` pre-existing `__numoraAnalysisRuntime` warnings), `prettier --check src tests` (**PASS**).
- **Regressions:** Zero Contract B/C, collision, bounds, determinism, focus-region, renderer, or export regressions.

---

## 9. Known Limitations

1. Frontal/near-frontal upright face cascade only — steep profiles, strong occlusions, heavy tilts, and faces smaller than `5%` of the shorter edge may be missed.
2. No anatomical landmark map (eyes, nose, mouth are not localized separately).
3. In `custom` mode, `Face` glyph count rose (`194 → 200`) while `EyesGlasses` sub-box count dipped (`55 → 47`) and `Face` `geom` dipped (`44.6% → 39.2%`) due to smaller glyphs redistributing under `sequenceMaxAspect` + strict SAT.
4. No multi-face real photo exists in the canonical 5-photo `demo/` corpus (multi-face support is verified via unit/integration tests).
5. `window.FaceDetector` is unavailable in headless Chromium 159 (`native-shape-detection` wrapper is tested structurally/via mock provider).
6. Pre-existing `3` `oxlint` underscore-dangle warnings (`__numoraAnalysisRuntime`).
7. Historical full-suite E2E specs outside the 5 executed specs were not re-run in this phase.

---

## 10. File Integrity

Verified by [`data/integrity-diff.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/data/integrity-diff.json) against the 250-file baseline ([`data/integrity-before.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/data/integrity-before.json)):

- **Unchanged:** `239/250` (all 5 `demo/` photos, Contract B/C, renderers, shaders, export encoders, `package.json`, configs, P1–P7 helper modules unchanged).
- **Missing:** `0`.
- **Modified (`11`):**
  - `src/components/layout/LeftPanel.tsx`
  - `src/components/upload/CropEditor.tsx`
  - `src/components/upload/FocusRegionPanel.tsx`
  - `src/engine/portrait/analysisRunner.ts`
  - `src/engine/portrait/generationCoordinator.ts`
  - `src/engine/portrait/portraitGenerator.ts`
  - `src/hooks/useStudioSettings.ts`
  - `src/state/studioConfig.ts`
  - `src/state/studioReducer.ts`
  - `src/types/contracts.ts`
  - `src/types/worker-messages.ts`
- **Added source/test files (`4`):**
  - `src/engine/portrait/faceDetection.ts`
  - `src/components/upload/FaceDetectionPanel.tsx`
  - `tests/unit/phase12b8FaceDetection.test.ts`
  - `tests/e2e/phase12b8FaceDetection.spec.ts`
- **Added local public model assets (`2`):**
  - `public/models/facefinder` (`239,632` B, SHA-256 `d8014993e7298c7b1865d1f8b855d6dbf4ec5c808bf879e2091ab6837abf90cd`)
  - `public/models/LICENSE-PICO-MIT.txt` (`1,072` B, SHA-256 `3769f26981094bcd4e45134dc3101f9e2fbde28c2bfe15534557b4c089f2f521`)

---

## 11. Final Recommendation

**CONDITIONALLY APPROVED (`PASS WITH LIMITATIONS`)** — Phase 12B-8 delivers genuine, MIT-licensed, zero-dependency, strictly local off-main-thread face detection with exact alignment on the canonical portrait photo, zero false positives on non-face scenes, bit-exact disabled fallback, full P1–P7 regression safety, and clean separation from manual focus regions. Limitations regarding frontal-only cascade coverage, lack of real multi-face demo fixtures, and the `custom` mode `EyesGlasses` sub-box trade-off are documented transparently.

**Stopped cleanly after Phase 12B-8. Awaiting review and explicit authorization before starting Phase 12B-9.**
