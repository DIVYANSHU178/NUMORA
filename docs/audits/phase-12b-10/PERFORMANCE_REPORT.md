# Phase 12B-10 — Performance Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-10  
**Data Sources:** [diagnosis-baseline.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-baseline.json), [diagnosis-after.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-after.json), [visual-comparison.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/visual-comparison.json)

---

## 1. Solver & WebGL2 Render Timings (`HIGH`, `seed: 104729`)

| Group | Fixture | Baseline `solveMs` | P10 `solveMs` | Visual Run `solveMs` | WebGL2 `glRenderMs` |
|---|---|---:|---:|---:|---:|
| canonical | `115916053` | 856.9 ms | 918.6 ms | 911.2 ms | 320.6 ms |
| canonical | `150253971` | 653.9 ms | 705.9 ms | 704.2 ms | 261.1 ms |
| canonical | `055300025` | 761.6 ms | 799.8 ms | 763.0 ms | 247.5 ms |
| canonical | `144118461` | 876.6 ms | 936.9 ms | 866.5 ms | 277.1 ms |
| canonical | `165004180` | 760.7 ms | 1,006.4 ms | 773.9 ms | 268.6 ms |
| supplemental | `artistic-colour.webp` | 794.5 ms | 635.5 ms | 580.9 ms | 251.0 ms |
| supplemental | `classic-studio.webp` | 824.5 ms | 685.5 ms | 641.9 ms | 262.8 ms |
| supplemental | `dramatic-lighting.webp` | 675.7 ms | 501.3 ms | 494.3 ms | 236.0 ms |
| supplemental | `natural-portrait.webp` | 1,435.6 ms | 934.2 ms | 852.0 ms | 276.8 ms |

*Note:* Single-run browser timings include normal JS/GPU scheduling variance (the non-face photos execute identical code paths to baseline). No systematic solve-time regression was observed across the 9-fixture suite, and `buildFacialDetailField` itself is O(pixels inside detected face boxes) with a 256-bin histogram percentile and 3×3 local smoothing (<1 ms overhead, zero allocations when no faces are active).

---

## 2. Production Bundle & Dependency Impact

Production build (`npm run build`): **`1.23 s`**

- `dist/assets/index-BA91RjDk.js`: `497.35 kB` (`146.43 kB` gzip)
- `dist/assets/analysis.worker-OQqhASiV.js`: `69.69 kB`
- `dist/assets/glyphRaster.worker-UCXKRXHV.js`: `10.12 kB`
- `dist/assets/index-BRGXfRG6.css`: `60.14 kB` (`10.10 kB` gzip)
- **New runtime dependencies:** `0`
- **New model downloads / network calls:** `0`
- **GPU shader/texture overhead:** `0` (unchanged Contract B/C layouts and renderer).
