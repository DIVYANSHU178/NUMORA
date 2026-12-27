# Phase 12B-10 — Initial Portrait Diagnosis

**Project:** NUMORA — Generative Typography Portrait Studio  
**Root:** `C:\TOOLS\NUMORA`  
**Phase:** 12B-10 (Advanced Portrait Fidelity, Anatomical Detail Preservation & Adaptive Glyph Coverage Engineering)  
**Baseline Artifact:** [diagnosis-baseline.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-baseline.json)

---

## 1. Objective

Identify the concrete, measurable portrait-generation bottleneck responsible for sparse facial detail and accidental face coverage holes across real photographs while keeping all P1–P9 invariants intact:

- P1 tight-box `inkMass`, dark-background tone polarity, exact `custom` / `words` reading sequence.
- P2 saliency & Pass 2 acceptance balance.
- P3 multi-round rotation-aware Pass 3 gap filling.
- P4 dark-neutral glyph visibility (including P9 Canvas2D/SVG export parity).
- P5 structure-tensor Pass 1 anchor coherence filtering.
- P6 manual focus-region prioritization.
- P7 rotated-footprint bounds containment (`0` OOB).
- P8 local MIT Pico face detection (`public/models/facefinder`, zero cloud APIs).
- P9 system recovery & parity fixes.

---

## 2. Canonical Diagnosis Configuration

| Setting | Value |
|---|---|
| Quality Tier | `HIGH` |
| Seed | `104729` |
| Exposure | `0 EV` |
| Vibrance | `1.1` |
| Background | `#07080B` |
| Font | `Numora Inter` weight `600` |
| Character Source | `DIVYANSHU` (`characterSourceMode: 'custom'`) |
| Face Detection | Local Pico cascade (`maxEdgePx: 480`, `faceAwareEnabled: true`) |

---

## 3. Baseline Evidence Across 9 Local Fixtures

Script: [run-diagnosis.mjs](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/scripts/run-diagnosis.mjs)

The existing zero-dependency MIT Pico cascade detected **5/5 human portraits (100% recall)** and produced **0/4 false positives (0% FP)** on the non-face canonical HDR landscapes.

| Group | Fixture | Detection | Total `n` | Pass 1 / 2 / 3 | Whole `geomCov` | Face `cnt` | Face `geomCov` | Gap (Face − Whole) | SAT | OOB |
|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|
| canonical | `IMG_20260915_115916053_HDR.jpg` | `detected (1)` (`92.5%`) | 8,556 | 1,504 / 6,401 / 651 | **43.11%** | 147 | **37.01%** | **−6.10 pp** | 0 | 0/0 |
| canonical | `IMG_20260915_150253971_HDR.jpg` | `no-faces (0)` | 7,588 | 845 / 6,117 / 626 | 42.67% | — | — | — | 0 | 0/0 |
| canonical | `IMG_20260916_055300025_HDR.jpg` | `no-faces (0)` | 7,259 | 320 / 6,351 / 588 | 46.76% | — | — | — | 0 | 0/0 |
| canonical | `IMG_20260916_144118461_HDR.jpg` | `no-faces (0)` | 8,437 | 1,337 / 6,546 / 554 | 42.48% | — | — | — | 0 | 0/0 |
| canonical | `IMG_20260917_165004180_HDR.jpg` | `no-faces (0)` | 8,136 | 1,046 / 6,419 / 671 | 44.28% | — | — | — | 0 | 0/0 |
| supplemental | `artistic-colour.webp` | `detected (1)` (`99.9%`) | 6,726 | 1,368 / 4,867 / 491 | **40.38%** | 1,964 | **39.93%** | **−0.45 pp** | 0 | 0/0 |
| supplemental | `classic-studio.webp` | `detected (1)` (`99.8%`) | 7,299 | 1,257 / 5,382 / 660 | **44.01%** | 1,849 | **40.14%** | **−3.87 pp** | 0 | 0/0 |
| supplemental | `dramatic-lighting.webp` | `detected (1)` (`99.8%`) | 5,821 | 1,128 / 4,258 / 435 | **41.31%** | 1,473 | **39.09%** | **−2.22 pp** | 0 | 0/0 |
| supplemental | `natural-portrait.webp` | `detected (1)` (`93.9%`) | 8,049 | 1,289 / 6,070 / 690 | **44.51%** | 1,091 | **41.39%** | **−3.12 pp** | 0 | 0/0 |

### Critical Regional Breakdown on `IMG_20260915_115916053_HDR.jpg`

| Region | Baseline `cnt` | Baseline `meanSize` | Baseline `geomPct` |
|---|---:|---:|---:|
| `Face` | 200 | 0.00580 | **37.01%** |
| `EyesGlasses` | 47 | 0.00589 | **33.95%** |
| `Hair` | 77 | 0.00549 | **37.18%** |
| `DarkShirt` | 1,008 | 0.00619 | 38.16% |
| `WhiteTrousers` | 322 | 0.00654 | 44.05% |
| `SkyClouds` | 1,840 | 0.00664 | 43.24% |
| `GreenTree` | 2,230 | 0.00615 | 40.11% |
| `BeigeWall` | 815 | 0.00690 | 47.39% |
| `OchreLedge` | 1,231 | 0.00663 | 45.97% |

---

## 4. Confirmed Root Causes

1. **Universal Face Coverage Deficit (5/5 Portraits):** Pre-P10 P8 merged detected face boxes into the same uniform focus-region path that blindly shrank glyph scale to `0.74×` (`~0.55×` area) across the *entire* face ellipse — smooth cheeks and foreheads included. Every single human portrait therefore ended up with **lower geometric coverage inside the face (`37.01–41.39%`) than the overall frame (`40.38–44.51%`)**, worst on the backlit glasses portrait (`−6.10 pp` overall face, `−9.16 pp` on `EyesGlasses`).
2. **Backlit Facial Feature Suppression in Pass 1:** On backlit scenes like `115916053`, bright sky and wall gradients pushed global `tauHigh` upward, preventing genuine facial edges (`meanEdge = 0.2065`, `meanDog = 0.2366`, `meanContrast = 0.1331`) inside the darker face (`meanLum = 0.2094`) from consistently qualifying for Pass 1 structural anchors.
3. **Background-Starved Pass 3 Gap Refinement:** In Pass 3, gap sub-cells were visited without prioritizing unoccupied face sub-cells first. Because the background accounts for `>90%` of the frame on full-body shots like `115916053`, background refinement consumed the bounded round attempt budget before small gaps around eyes, glasses, and cheeks could be closed.
4. **Physical Resolution Limit (Full-Body Framing):** On `115916053`, the detected face occupies only `13.38% × 10.03%` of the frame (`~64 × 64 px` in a `480 × 640` render), bounding absolute glyph count inside the face to `~139–147` characters at `HIGH` quality. This is a framing/typography resolution ceiling, not an algorithm defect, and must be documented honestly.
