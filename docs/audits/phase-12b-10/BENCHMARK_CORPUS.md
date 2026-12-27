# Phase 12B-10 — Benchmark Corpus

**Project:** NUMORA — Generative Typography Portrait Studio  
**Root:** `C:\TOOLS\NUMORA`  
**Phase:** 12B-10

---

## 1. Corpus Overview

Phase 12B-10 evaluates **9 local-first fixtures** with **zero external downloads** and **zero modifications** to original files (verified by SHA-256 against [integrity-before.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/integrity-before.json)):

- **5 canonical HDR photographs** in `demo/` (1 full-body backlit portrait with glasses + 4 non-face landscapes).
- **4 supplemental bundled portraits** in `public/samples/` (diverse lighting, angles, hair texture, skin tones, dual-tone colour gels, and tighter head-and-shoulders framing).

---

## 2. Canonical Fixtures (`demo/`)

| Fixture | Dimensions | Subject Type | Pico Detection | Confidence | Role in Audit |
|---|---|---|---|---:|---|
| `IMG_20260915_115916053_HDR.jpg` | `3072 × 4096` | Full-body backlit man, glasses, dark shirt, bright sky/wall/foliage | `detected (1)` (`x=0.2262, y=0.3746, w=0.1338, h=0.1003`) | `92.52%` | Primary real-world face-detail, regional coverage, colour, and 4-mode test |
| `IMG_20260915_150253971_HDR.jpg` | `3072 × 4096` | Landscape: sky, clouds, dark foliage, distant hill | `no-faces (0)` | — | Bit-exact non-regression & false-positive check |
| `IMG_20260916_055300025_HDR.jpg` | `3072 × 4096` | Dawn landscape: smooth sky, orange horizon, dark foliage | `no-faces (0)` | — | Bit-exact non-regression & false-positive check |
| `IMG_20260916_144118461_HDR.jpg` | `4096 × 3072` | Landscape: cloudy sky, house, dense trees, garden | `no-faces (0)` | — | Bit-exact non-regression & false-positive check |
| `IMG_20260917_165004180_HDR.jpg` | `3072 × 4096` | Landscape: blue sky, clouds, buildings, green field | `no-faces (0)` | — | Bit-exact non-regression & false-positive check |

---

## 3. Supplemental Local Portrait Fixtures (`public/samples/`)

| Fixture | Dimensions | Pose / Lighting / Content | Pico Detection | Confidence | Role in Audit |
|---|---|---|---|---:|---|
| `classic-studio.webp` | `768 × 1024` | Frontal woman, balanced neutral studio light, dark hair | `detected (1)` (`x=0.2540, y=0.1723, w=0.4951, h=0.3713`) | `99.84%` | Neutral studio baseline & high-glyph-count facial detail check |
| `dramatic-lighting.webp` | `768 × 1024` | 3/4 angled man, low-key dark backdrop, strong rim light | `detected (1)` (`x=0.1996, y=0.1674, w=0.4384, h=0.3288`) | `99.75%` | Angled/profile & low-key shadow-plane facial fidelity check |
| `natural-portrait.webp` | `768 × 1024` | 3/4 woman, curly complex hair, warm soft daylight | `detected (1)` (`x=0.2330, y=0.2597, w=0.3900, h=0.2925`) | `93.90%` | Complex hair boundary & soft-contrast facial plane check |
| `artistic-colour.webp` | `768 × 1024` | Frontal woman, dual-tone blue/warm colour gels, dark backdrop | `detected (1)` (`x=0.2096, y=0.1767, w=0.5050, h=0.3787`) | `99.89%` | Local colour separation & chroma retention inside face check |

---

## 4. Detection Summary & Corpus Gaps

- **Portrait Recall:** `5 / 5` (`100%`) using bundled MIT Pico cascade (`public/models/facefinder`, `239,632 B`, SHA-256 `d8014993e7298c7b1865d1f8b855d6dbf4ec5c808bf879e2091ab6837abf90cd`).
- **Non-Face False Positives:** `0 / 4` (`0%`).
- **Documented Corpus Limitation:** No real-world multi-face photograph is currently bundled in `demo/` or `public/samples/`; multi-face non-stacking (`max` merge) behavior is verified via deterministic synthetic unit tests in [phase12b8FaceDetection.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b8FaceDetection.test.ts) and [facialDetailField.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/facialDetailField.ts).
