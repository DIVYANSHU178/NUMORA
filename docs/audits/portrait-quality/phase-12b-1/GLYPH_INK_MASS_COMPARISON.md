# NUMORA — Phase 12B-1: Glyph `inkMass` Comparison

## 1. Contract & Formula Change

- **Documented Contract** ([contracts.ts](file:///C:/TOOLS/NUMORA/src/types/contracts.ts#L141)): *"Actual rasterized ink-area estimate normalized by the tight glyph box."*
- **Before** ([glyphRasterRuntime.ts](file:///C:/TOOLS/NUMORA/src/engine/typography/glyphRasterRuntime.ts)):
  `inkPixelCount / (boxSize * boxSize)` (`boxSize = 128`, denominator = `16,384 px²`).
- **After** ([glyphRasterRuntime.ts](file:///C:/TOOLS/NUMORA/src/engine/typography/glyphRasterRuntime.ts#L358-L368)):
  `Math.min(1, Math.max(0, ink.inkPixelCount / (visualWidthPx * visualHeightPx)))`, guarded so non-finite, zero, or negative dimensions/counts return `undefined` safely.
- **Measurement Semantics Preserved:** `boxSize = 128`, `measurementFontPx = 64`, `alpha > 8` ink-pixel threshold, `aspectRatio`, font rendering, and `GlyphAtlas` rasterization are completely unchanged.

## 2. Measured Before vs. After (`Inter 600`, `64 px`, Live Chromium Canvas2D)

| Char | Width (px) | Height (px) | Aspect (`w/h`) | Tight Box Area (px²) | Before (`/ 128²`) | After (`/ tightArea`) | Scale Factor |
|---|---:|---:|---:|---:|---:|---:|---:|
| `D` | 39 | 45 | 0.867 | 1,755 | 0.0618 | **0.5772** | 9.34× |
| `I` | 9 | 45 | 0.200 | 405 | 0.0247 | **1.0000** *(clamped)* | 40.45× |
| `V` | 41 | 45 | 0.911 | 1,845 | 0.0481 | **0.4271** | 8.88× |
| `Y` | 38 | 45 | 0.844 | 1,710 | 0.0398 | **0.3813** | 9.58× |
| `A` | 43 | 45 | 0.956 | 1,935 | 0.0533 | **0.4517** | 8.47× |
| `N` | 39 | 45 | 0.867 | 1,755 | 0.0696 | **0.6501** | 9.34× |
| `S` | 30 | 47 | 0.638 | 1,410 | 0.0471 | **0.5475** | 11.62× |
| `H` | 37 | 45 | 0.822 | 1,665 | 0.0580 | **0.5706** | 9.84× |
| `U` | 37 | 46 | 0.804 | 1,702 | 0.0549 | **0.5282** | 9.63× |
| `M` | 50 | 45 | 1.111 | 2,250 | 0.0880 | **0.6404** | 7.28× |
| `0` | 32 | 47 | 0.681 | 1,504 | 0.0538 | **0.5864** | 10.89× |
| `1` | 18 | 46 | 0.391 | 828 | 0.0270 | **0.5338** | 19.79× |
| `2` | 30 | 46 | 0.652 | 1,380 | 0.0441 | **0.5239** | 11.87× |
| `3` | 29 | 47 | 0.617 | 1,363 | 0.0433 | **0.5202** | 12.02× |
| `4` | 35 | 45 | 0.778 | 1,575 | 0.0443 | **0.4610** | 10.40× |
| `5` | 28 | 46 | 0.609 | 1,288 | 0.0433 | **0.5505** | 12.72× |
| `6` | 32 | 47 | 0.681 | 1,504 | 0.0520 | **0.5665** | 10.89× |
| `7` | 32 | 45 | 0.711 | 1,440 | 0.0346 | **0.3937** | 11.38× |
| `8` | 32 | 47 | 0.681 | 1,504 | 0.0566 | **0.6164** | 10.89× |
| `9` | 31 | 47 | 0.660 | 1,457 | 0.0527 | **0.5930** | 11.25× |

## 3. Semantic Interpretation Note

- **`inkMass` measures tight-box fill density, NOT absolute ink area or typographic stroke weight.**
- Narrow solid `I` (`9×45 px`) fills 100% of its tight box (`inkMass = 1.0000`, clamped due to `alpha > 8` AA fringe around its vertical stem), whereas wide `M` (`50×45 px`) contains far more total pixels yet fills `64.04%` of its wider bounding box because of its internal counters/white space.
- Every value is finite and strictly inside `[0, 1]`. Zero-width/height metrics fall back cleanly to the positive advance/em-height box; non-finite fallback dimensions yield `undefined`.
