# Phase 12B-10 — Gap and Coverage Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-10  
**Data Sources:** [diagnosis-baseline.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-baseline.json), [diagnosis-after.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-after.json)

---

## 1. Regional Coverage Before vs. After (`IMG_20260915_115916053_HDR.jpg`)

| Region | Baseline `cnt` | P10 `cnt` | Δ `cnt` | Baseline `geomPct` | P10 `geomPct` | Δ `geomPct` |
|---|---:|---:|---:|---:|---:|---:|
| `Face` | 200 | 195 | −5 | 37.01% | **42.35%** | **+5.34 pp** |
| `EyesGlasses` | 47 | 50 | +3 | 33.95% | **42.71%** | **+8.76 pp** |
| `Hair` | 77 | 68 | −9 | 37.18% | **44.54%** | **+7.36 pp** |
| `DarkShirt` | 1,008 | 1,044 | +36 | 38.16% | 37.21% | −0.95 pp |
| `WhiteTrousers` | 322 | 322 | 0 | 44.05% | 42.26% | −1.79 pp |
| `SkyClouds` | 1,840 | 1,858 | +18 | 43.24% | 43.46% | +0.22 pp |
| `GreenTree` | 2,230 | 2,243 | +13 | 40.11% | 39.66% | −0.45 pp |
| `BeigeWall` | 815 | 831 | +16 | 47.39% | 46.76% | −0.63 pp |
| `OchreLedge` | 1,231 | 1,217 | −14 | 45.97% | 46.40% | +0.43 pp |

### Key Observation

The previously largest coverage hole in the canonical portrait — `EyesGlasses` (`33.95%`, nearly `10 pp` below `SkyClouds`) — jumped **+8.76 pp to `42.71%`**, and `Face` (`37.01% → 42.35%`) and `Hair` (`37.18% → 44.54%`) both moved from sharply under-covered to well balanced against the surrounding scene (`SkyClouds 43.46%`, `GreenTree 39.66%`).

On the four head-and-shoulders supplemental portraits, **all 4 improved both face glyph count (`+88` to `+100`) and face geometric coverage (`+1.34` to `+2.76 pp`)** with zero SAT collisions.

---

## 2. Analytic vs. Geometric Coverage & Non-Face Invariance

| Fixture | Analytic Cov (Before → After) | Geometric Cov (Before → After) | SAT Collisions | Center / Corner OOB (`margin=0`) |
|---|---|---|---:|---:|
| `115916053` | 45.66% → 45.55% | 43.11% → 42.88% | 0 | 0 / 0 |
| `150253971` | 45.19% → 45.19% | 42.67% → 42.67% | 0 | 0 / 0 |
| `055300025` | 48.86% → 48.86% | 46.76% → 46.76% | 0 | 0 / 0 |
| `144118461` | 45.12% → 45.12% | 42.48% → 42.48% | 0 | 0 / 0 |
| `165004180` | 46.89% → 46.89% | 44.28% → 44.28% | 0 | 0 / 0 |
| `artistic-colour.webp` | 42.58% → 43.65% | 40.38% → 41.38% | 0 | 0 / 0 |
| `classic-studio.webp` | 46.27% → 46.40% | 44.01% → 44.23% | 0 | 0 / 0 |
| `dramatic-lighting.webp` | 43.33% → 43.80% | 41.31% → 41.67% | 0 | 0 / 0 |
| `natural-portrait.webp` | 46.85% → 47.54% | 44.51% → 45.10% | 0 | 0 / 0 |

---

## 3. Residual-Zero (`residual = 0`) vs. Default (`residual = 0.15`)

Measured on real WebGL2 output in [visual-comparison.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/visual-comparison.json):

- **`115916053` Pure Typography (`residual = 0`):** whole-frame `vis6 = 30.25%` (face `vis6 = 32.35%`, `meanLuma = 0.1471`), proving genuine dense glyph ink inside the face without relying on the background residual.
- **`115916053` Default (`residual = 0.15`):** whole-frame `vis6 = 94.79%`, face `vis6 = 100.0%` (`meanLuma = 0.1984`).
- The pure-typography fill remains clearly legible as typography (never masked as a solid photograph), while residual `0.15` restores subtle tonal continuity in inter-glyph gaps.
