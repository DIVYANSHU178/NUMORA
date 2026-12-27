# Phase 12B-10 — Facial Fidelity Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-10  
**Implemented Module:** [facialDetailField.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/facialDetailField.ts)  
**Integration Site:** [portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts#L456-L905)

---

## 1. Approaches Evaluated

| Approach | Summary | Pros | Cons | Decision |
|---|---|---|---|---|
| **A. External ML Landmark Model** (e.g., MediaPipe / ONNX / TF.js face mesh) | Add a multi-MB neural landmark detector to locate exact eye/nose/mouth polygons. | Explicit anatomical coordinates even on subtle poses. | Violates zero-dependency / minimal-bundle local-first discipline; requires bundling or downloading MB-scale model weights, licensing review, and new WASM/WebGL runtime complexity. | **Rejected** |
| **B. Hardcoded Facial Template Geometry** | Stamp fixed eye/eyebrow/nose/mouth oval coordinates proportionally inside each Pico bounding box. | Zero extra runtime cost or dependencies. | **Fabricates anatomy** — breaks on 3/4 poses (`dramatic-lighting.webp`, `natural-portrait.webp`), tilted heads, glasses frames, beards, or occluded faces. | **Rejected** |
| **C. Hybrid Local Face-Box + Per-Face `p90` Structural Detail Field** | Combine real Pico detected face boxes with real image-derived per-face `p90`-normalized structural detail energy (`0.45 * edgeMagnitude + 0.30 * localContrast + 0.25 * dog`) weighted by `alphaMask`, 3×3 smoothed, with feathered ellipse membership and `max` multi-face merge. | Zero new dependencies, zero fabricated landmarks, resolves backlit and low-key facial features fairly, keeps manual P6 focus completely isolated, ~0.2 ms overhead, bit-exact `null` fallback when no faces active. | Cannot distinguish exact semantic identity of an eye vs. a glasses frame or deep shadow wrinkle when face spans only ~64 px. | **Selected & Implemented** |

---

## 2. Final Production Design (`facialDetailField.ts`)

1. **Separated Focus Fields (`portraitGenerator.ts:460–468`):**
   - `manualFocusField` retains exact P6 behavior — manual regions are never overwritten or evicted.
   - `facialDetailField` is built only when `config.faceAwareEnabled !== false` and `config.detectedFaces` has valid faces; otherwise returns `null` for bit-exact baseline reproduction.
2. **Per-Face `p90` Feature Energy (`facialDetailField.ts:138–267`):**
   - Evaluates a feathered ellipse padded by `1.12× W`, `1.22× H` (covering eyebrows/forehead/chin/jawline), capped at 8 faces and merged via `max`.
   - Raw energy per pixel: `(0.45 * edgeMagnitude + 0.30 * localContrast + 0.25 * dog) * alphaMask`.
   - Normalized by deterministic 256-bin histogram `p90` (`min floor = 0.04`) per face, then gently 3×3 smoothed.
3. **Adaptive Size Scaling (`computeFacialDetailSizeScale`):**
   - `targetScale = 0.88 - (0.88 - 0.72) * featureEnergy`, blended by `faceMask`.
   - **Calibration rationale:** An initial `0.98..0.76` experiment failed the flat synthetic test in [phase12b8FaceDetection.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b8FaceDetection.test.ts) (`121 < 129` face glyphs) because flat zero-edge planes have `featureEnergy = 0`. Calibrating to `0.88..0.72` keeps smooth cheeks/forehead substantially fuller than P8's uniform `0.74×` shrink while tightening eyes, eyebrows, glasses, nostrils, mouth, and jaw contours down to `0.72×` — passing every P8 and P10 unit test.
4. **Pass 1 Anatomical Anchor Eligibility (`portraitGenerator.ts:529–535`):**
   - Real pixels with `faceMask >= 0.35 && featureEnergy >= 0.42` qualify as `facialDetailRidge` anchors even when bright skies suppress global `tauHigh`.
5. **Pass 2 Acceptance Multiplier (`computeFacialDetailAcceptMultiplier`):**
   - Inside faces: `1 + 0.35 * faceMask + 0.35 * faceMask * featureEnergy` (bounded `[1.0, 1.70]`).
   - Outside faces: gentle `0.90` (matching P6's non-focus bound).
   - Combined with manual focus via `Math.max(manualMultP2, faceMultP2)`.
6. **Pass 3 Face-First Gap Refinement (`portraitGenerator.ts:814–904`):**
   - Unoccupied sub-cells with higher `faceMask + 0.5 * featureEnergy` refine first before background exhausts round attempt caps.
   - Bypasses the dark-shadow cutoff when `fMaskP3 >= 0.25`.
   - Allows `cellMaxPerRound = Math.min(3, maxPerCell + 1)` and `cellOffsetCount = Math.max(offsetCount, 7)` inside faces.

---

## 3. Verified Before vs. After Results (5/5 Portraits)

Sources: [diagnosis-baseline.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-baseline.json) and [diagnosis-after.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-after.json).

| Portrait | Face `cnt` (Before → After) | Face `meanSize` (Before → After) | Face `geomCov` (Before → After) | Δ Face `geomCov` | Whole `geomCov` (Before → After) |
|---|---|---|---|---:|---|
| `IMG_20260915_115916053_HDR.jpg` | 147 → 139 | 0.00582 → 0.00612 | 37.01% → **41.89%** | **+4.88 pp** | 43.11% → 42.88% |
| `artistic-colour.webp` | 1,964 → **2,052** (+88) | 0.00596 → 0.00586 | 39.93% → **41.27%** | **+1.34 pp** | 40.38% → 41.38% |
| `classic-studio.webp` | 1,849 → **1,949** (+100) | 0.00598 → 0.00593 | 40.14% → **42.45%** | **+2.31 pp** | 44.01% → 44.23% |
| `dramatic-lighting.webp` | 1,473 → **1,571** (+98) | 0.00591 → 0.00583 | 39.09% → **41.85%** | **+2.76 pp** | 41.31% → 41.67% |
| `natural-portrait.webp` | 1,091 → **1,191** (+100) | 0.00619 → 0.00598 | 41.39% → **42.75%** | **+1.36 pp** | 44.51% → 45.10% |

Note on `IMG_20260915_115916053_HDR.jpg` sub-regions:
- `Face`: `37.01% → 42.35%` (**+5.34 pp**)
- `EyesGlasses`: `cnt 47 → 50`, `33.95% → 42.71%` (**+8.76 pp**)
- `Hair`: `37.18% → 44.54%` (**+7.36 pp**)

Notice that on `dramatic-lighting.webp`, face geometric coverage (`41.85%`) now **exceeds** whole-image coverage (`41.67%`), and on `115916053`, the face-to-whole gap collapsed from **`−6.10 pp` to `−0.99 pp`**!
