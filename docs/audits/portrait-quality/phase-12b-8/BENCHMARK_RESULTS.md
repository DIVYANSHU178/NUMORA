# Phase 12B-8 Benchmark Results

**Configuration:** `seed: 104729`, `HIGH` quality tier, `0 EV`, `vibrance: 1.1`, background `#07080B`, `backgroundResidualStrength: 0` (pure typography measurement), production `Numora Inter 600` (`createDefaultGenerationConfig().fontFamily`), local MIT Pico `facefinder` (`maxEdgePx: 480`, `239,632` bytes).  
**Machine-readable source:** [`data/benchmark-results.json`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/data/benchmark-results.json)  
**Comparison sheet:** [`comparison-sheets/115916053-face-off-vs-on.png`](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-8/comparison-sheets/115916053-face-off-vs-on.png)

## 1. Five-Photo Canonical Corpus (`custom` mode — `DIVYANSHU`, `HIGH`)

| Photo | Detector Status | Faces | Init ms | Infer ms | `n` (off → on) | `geom` (off → on) | `ink6`* (off → on) | `solveMs` | `off == raw` | `detOn` | `sat` | `cOOB` | `cornerOOB` |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `IMG_20260915_115916053_HDR.jpg` | **`detected`** | **1** (`92.5%`) | 2.5 | 179.9 | 8,598 → 8,556 | 44.61% → 44.35% | 48.51% → 48.22% | 867.6 → 830.8 | `true` | `true` | 0 → 0 | 0 | 0 |
| `IMG_20260915_150253971_HDR.jpg` | `no-faces` | 0 | 1.8 | 167.2 | 7,588 → 7,588 | 44.05% → 44.05% | 28.99% → 28.99% | 624.1 → 514.9 | `true` | `true` | 0 → 0 | 0 | 0 |
| `IMG_20260916_055300025_HDR.jpg` | `no-faces` | 0 | 6.4 | 104.9 | 7,259 → 7,259 | 47.83% → 47.83% | 31.16% → 31.16% | 682.6 → 538.5 | `true` | `true` | 0 → 0 | 0 | 0 |
| `IMG_20260916_144118461_HDR.jpg` | `no-faces` | 0 | 1.1 | 164.7 | 8,437 → 8,437 | 43.84% → 43.84% | 43.65% → 43.65% | 854.3 → 808.2 | `true` | `true` | 0 → 0 | 0 | 0 |
| `IMG_20260917_165004180_HDR.jpg` | `no-faces` | 0 | 1.8 | 132.7 | 8,136 → 8,136 | 45.77% → 45.77% | 46.96% → 46.96% | 766.4 → 639.0 | `true` | `true` | 0 → 0 | 0 | 0 |

*\*`ink6` above is an approximate Canvas2D `fillText` render used solely for apples-to-apples off-vs-on comparison within this benchmark (not directly comparable to Phase 12B-7's tight-ink-atlas `ink6 = 29.2%`).*

### Face Bounding-Box Alignment (`IMG_20260915_115916053_HDR.jpg`)

| Source | `x` | `y` | `width` | `height` | Confidence / Score |
|---|---|---|---|---|---|
| `verified-regions.json` (`Face`) | `0.2200` | `0.3600` | `0.1400` | `0.1300` | Ground-truth box |
| Local Pico `facefinder` (`face-1`) | **`0.2262`** | **`0.3746`** | **`0.1338`** | **`0.1003`** | **`92.5%` (`rawScore: 90.74`)** |

All four non-face landscape photographs produced **`0` false positives** and **bit-exact identical** Contract B outputs (`off == raw: true`, `detOn: true`).

## 2. Regional Allocation — `IMG_20260915_115916053_HDR.jpg` (`custom HIGH`)

| Region | Target Count (off → on) | Delta | `geom` (off → on) |
|---|---|---|---|
| `Face` | 194 → **200** | **+3.1%** | 44.6% → 39.2% |
| `EyesGlasses` | 55 → 47 | −14.5% | 43.2% → 35.0% |
| `Hair` | 72 → **77** | **+6.9%** | 43.7% → 40.9% |
| `DarkShirt` | 1,009 → 1,008 | −0.1% | 40.2% → 40.0% |
| `WhiteTrousers` | 348 → 322 | −7.5% | 45.1% → 44.5% |
| `SkyClouds` | 1,896 → 1,840 | −3.0% | 44.1% → 44.5% |
| `GreenTree` | 2,222 → 2,230 | +0.4% | 41.8% → 41.4% |
| `BeigeWall` | 800 → 815 | +1.9% | 47.9% → 48.0% |
| `OchreLedge` | 1,179 → 1,231 | +4.4% | 48.5% → 47.3% |

**Honest disclosure:** In `custom` mode specifically, `computeFocusSizeScale` shrinks glyphs inside the face box for finer typographic resolution, which increased total `Face` count (`194 → 200`) and `Hair` count (`72 → 77`) while reducing `Face` area coverage (`44.6% → 39.2%`) and shifting glyphs out of the `EyesGlasses` sub-box (`55 → 47`). Because a face bounding box is **not** a landmark map and `custom` enforces `sequenceMaxAspect` reservation with strict SAT non-overlap, smaller glyphs redistribute unpredictably at sub-region scale in `custom` mode.

## 3. Four-Mode Comparison — `IMG_20260915_115916053_HDR.jpg` (`HIGH`)

| Mode | `n` (off → on) | `analytic` | `geom` | `Face` Count (`geom`) | `EyesGlasses` Count (`geom`) | `seqPct` | `toneCorr` | `sat` | `cOOB` | `cornerOOB` | `solveMs` |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `custom` | 8,598 → 8,556 | 45.88% → 45.66% | 44.61% → 44.35% | 194 → **200** (44.6%→39.2%) | 55 → 47 (43.2%→35.0%) | **100.0%** | — | 0 → 0 | 0 | 0 | 777.0 → 766.8 |
| `words` | 7,734 → 7,729 | 39.77% → 39.91% | 38.42% → 38.69% | 174 → **189** (+8.6%, 36.7%→38.3%) | 43 → **49** (+14.0%, 36.0%→37.8%) | **100.0%** | — | 0 → 0 | 0 | 0 | 722.8 → 692.8 |
| `letters` | 10,340 → 10,312 | 52.07% → 51.74% | 51.11% → 50.90% | 213 → **227** (+6.6%, 51.1%→48.6%) | 46 → **61** (+32.6%, 50.8%→47.5%) | — | 0.9566 → 0.9558 | 0 → 0 | 0 | 0 | 874.0 → 910.7 |
| `numbers` | 11,516 → 11,238 | 53.68% → 53.26% | 53.04% → 52.68% | 246 → **268** (+8.9%, 52.8%→51.2%) | 56 → **70** (+25.0%, 50.4%→52.5%) | — | 0.7478 → 0.7488 | 0 → 0 | 0 | 0 | 894.3 → 793.0 |

Note: An earlier benchmark run accidentally hardcoded `fontFamily: 'Inter'` (falling back to system sans-serif) and produced a single `sat=1` reading on `numbers` mode (`size: 0.004999999888241291`). Re-running with the actual production font (`createDefaultGenerationConfig().fontFamily` = `Numora Inter 600`) achieved **`sat = 0` across every single photo and mode** (`cOOB = 0`, `cornerOOB = 0`).
