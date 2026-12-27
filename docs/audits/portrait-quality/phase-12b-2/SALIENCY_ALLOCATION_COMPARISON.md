# NUMORA — Phase 12B-2: Saliency Allocation Comparison

## 1. Root Cause Confirmed: `+0.10 * luminanceSmooth` Spurious Background Bias

In [imageAnalysis.ts](file:///C:/TOOLS/NUMORA/src/engine/image/imageAnalysis.ts#L577-L583):

- **Before:**
  `base = 0.42 * edgeMagnitude + 0.28 * dog + 0.20 * localContrast + 0.10 * luminanceSmooth`
- **After (Phase 12B-2):**
  `base = (0.42 / 0.9) * edgeMagnitude + (0.28 / 0.9) * dog + (0.2 / 0.9) * localContrast`

### Measured `+0.10 * luminanceSmooth` Share of Total Saliency Across All 5 Demo Photos

| Photo | `lumTerm` Share of Total Saliency | Flat Bright Area (`lum>=0.4, edge<0.08, con<0.08`) | Flat Bright Mean Saliency (Before) | Flat Bright Mean Saliency (After) |
|---|---:|---:|---:|---:|
| `115916053` | **23.7%** | 18.7% | 0.088 | **~0.00** *(edge/DoG only)* |
| `150253971` | **29.5%** | 25.1% | 0.083 | ~0.00 |
| `055300025` | **39.7%** | 8.1% | 0.069 | ~0.00 |
| `144118461` | **18.6%** | 14.1% | 0.083 | ~0.00 |
| `165004180` | **27.4%** | 9.4% | 0.083 | ~0.00 |

### Region-Level Saliency Breakdown (`115916053`)

| Region | Before `meanSal` | `lumTerm` | `structTerm` | **`lumTerm` Share** |
|---|---:|---:|---:|---:|
| `OchreLedge` (flat bg) | 0.051 | 0.023 | 0.028 | **44.6%** |
| `BeigeWall` (flat bg) | 0.100 | 0.036 | 0.064 | **36.1%** |
| `SkyClouds` (bg) | 0.145 | 0.045 | 0.100 | **30.9%** |
| `WhiteTrousers` | 0.102 | 0.020 | 0.082 | 19.7% |
| `Hair` | 0.207 | 0.031 | 0.176 | 15.0% |
| `Face` | 0.197 | 0.026 | 0.172 | 13.0% |
| `GreenTree` (bg) | 0.206 | 0.025 | 0.181 | 12.3% |
| `EyesGlasses` (subject) | 0.147 | 0.013 | 0.134 | **9.0%** |
| `DarkShirt` (subject) | 0.073 | 0.006 | 0.066 | **8.9%** |

On uniform synthetic flat fields (`240,240,240` and `15,15,15`), Phase 12B-2 reduces peak saliency from `~0.087` to **`< 1e-4`** (Float32 Gaussian rounding floor). On a synthetic textured mid/dark subject over flat bright sky, the subject receives **`0.0956` mean saliency** vs **`< 0.005`** for the sky (**>20× stronger**).

## 2. Remaining Saliency Limitation (Deferred to P5)
Because `saliency` remains a generic edge/DoG/contrast operator (no semantic understanding), dense high-frequency background foliage (`GreenTree`, `structTerm = 0.181`) still outscores smooth skin and eyes (`Face = 0.172`, `EyesGlasses = 0.134`). Addressing Pass 1 foliage domination belongs to **P5** (clutter quota / multi-scale weighting).
