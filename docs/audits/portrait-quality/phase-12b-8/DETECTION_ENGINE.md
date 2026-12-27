# Phase 12B-8 Detection Engine Specification

## Evaluated Approaches

| Option | Local-First | Payload / Dependencies | Cross-Browser & Worker | Verdict |
|---|---|---|---|---|
| Browser-native `window.FaceDetector` | Yes | 0 B | **No** (`false` in Headless Chromium 159, Firefox, Safari) | Optional secondary provider only (`createNativeShapeDetectionProvider`) |
| Heavy ML WASM (`@mediapipe/tasks-vision`, `face-api`, `onnxruntime-web`) | Requires local WASM + multi-MB weights | ~2–20+ MB + npm dependency | WASM/WebGL quirks in workers | Deferred — disproportionate payload & maintenance cost |
| Skin-color / symmetry heuristic | Yes | 0 B | Yes | Rejected — prone to false positives on warm walls (`BeigeWall`, `OchreLedge`) and sunsets (`OrangeHorizon`) |
| **MIT Pico binary decision-tree cascade (`facefinder`)** | **Yes (100% self-hosted)** | **239,632 B** (0 npm deps) | **Yes** (pure TS typed arrays; runs identically in Web Workers, Node, all browsers) | **Selected primary backend (`local-pico`)** |

## Vendored Local Model Provenance

- **File:** [`public/models/facefinder`](file:///C:/TOOLS/NUMORA/public/models/facefinder)
- **Size:** `239,632` bytes (~234 KiB)
- **SHA-256:** `d8014993e7298c7b1865d1f8b855d6dbf4ec5c808bf879e2091ab6837abf90cd`
- **Upstream Source:** `nenadmarkus/pico`, commit `6ed0feb156a66965b0383fa0e1f5cf2573239567`, path `bench/cascades/facefinder`
- **License:** **MIT License** ([`public/models/LICENSE-PICO-MIT.txt`](file:///C:/TOOLS/NUMORA/public/models/LICENSE-PICO-MIT.txt), `1,072` bytes, SHA-256 `3769f26981094bcd4e45134dc3101f9e2fbde28c2bfe15534557b4c089f2f521`, relicensed to MIT in upstream commit dated `2016-06-30`).
- **Provenance note:** An earlier pinned commit (`c2e81f9d23cc11d1a612fd21e4f9de0921a5d0d9`) carried a 2013 non-commercial clause and was immediately replaced by the MIT-licensed `master` commit (`6ed0feb156a66965b0383fa0e1f5cf2573239567`) containing the identical 239,632-byte `bench/cascades/facefinder`.
- **Runtime Loading:** Strictly relative same-origin path `/models/facefinder` (non-local URLs rejected by `isStrictlyLocalUrl`). Loaded lazily only when the user invokes **Detect Faces** (`0` startup overhead).

## Implementation (`src/engine/portrait/faceDetection.ts`)

- **Binary validation (`unpackPicoCascade`):** Validates buffer length, `treeDepth ∈ [1, 16]`, `treeCount ∈ [1, 8192]`, exact expected byte stride, and finiteness of all leaf predictions and thresholds.
- **Inference parameters:**
  - `maxEdgePx`: `480` (downsamples larger images via nearest-neighbor Rec.601 grayscale conversion).
  - `minFaceFraction`: `0.05` (minimum `20 px`).
  - `scalefactor`: `1.1`, `shiftfactor`: `0.1`.
  - `iouThreshold`: `0.2` (deterministic IoU clustering/NMS).
  - `scoreThreshold`: `5.0` (filters low-margin noise such as `1.39` / `1.64` raw blips).
  - `confidence`: `clamp(1 - exp(-rawScore / 35), 0, 1)`.
- **Explicit Terminal States:** `'detected'`, `'no-faces'`, `'unavailable'`, `'failed'`, `'cancelled'`. Network/fetch failures (non-abort) classify cleanly as `'unavailable'`, never silently collapsing to `'no-faces'`.
- **Deterministic Ordering:** `confidence DESC`, `area DESC`, `y ASC`, `x ASC`; IDs assigned sequentially (`face-1`, `face-2`, …).
- **Bounding-Box Normalization:** All coordinates normalized to active-crop upright `[0, 1] × [0, 1]` space (EXIF orientation applied via `createImageBitmap(blob, { imageOrientation: 'from-image' })`), clamped to `[0, 1]`, filtered against NaN/Infinity/negative/zero/tiny (`< 0.02`) boxes.

## Resolution Scaling Measurements (`115916053`)

| `maxEdgePx` | Processed Size | Init Time | Inference Time | Detected Box (`x, y, w, h`) | Raw Score |
|---|---|---|---|---|---|
| 320 | 240 × 320 | 6.0 ms | 69.3 ms | `0.2176, 0.3708, 0.1470, 0.1103` | 33.49 |
| 384 | 288 × 384 | 4.4 ms | 94.9 ms | `0.2250, 0.3719, 0.1350, 0.1012` | 54.05 |
| **480 (default)** | **360 × 480** | **10.0 ms** | **161.7 ms** | **`0.2241, 0.3719, 0.1399, 0.1049`** | **56.18** |
| 640 | 480 × 640 | 2.4 ms | 216.6 ms | `0.2226, 0.3720, 0.1356, 0.1017` | 70.45 |

## Known Detector Limitations

- Designed primarily for upright near-frontal faces. Steep side profiles, heavy occlusion, extreme tilts (>±30°), or tiny faces (<5% of shorter edge) may go undetected.
- Does **not** detect eyes, noses, mouths, or anatomical landmarks.
- Does **not** perform facial recognition, identity matching, age/gender classification, or emotion estimation.
