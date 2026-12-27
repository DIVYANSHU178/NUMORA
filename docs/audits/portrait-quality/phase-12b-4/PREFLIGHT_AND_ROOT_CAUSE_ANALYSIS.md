# Phase 12B-4 — Preflight & Root-Cause Analysis

## Pipeline Inspected (Read-Only Before Editing)

- `src/engine/renderer/shaders.ts`: `PORTRAIT_FRAGMENT_SHADER_SOURCE` samples `uGlyphAtlas` and `uSourceTexture`, applies `numoraApplyVibranceSrgb(source.rgb, uVibrance)`, and emits premultiplied `vec4(rgb * outAlpha, outAlpha)`.
- `src/engine/renderer/webglPortraitRenderer.ts`: `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)` over `#07080B` (`sRGB 7, 8, 11`, linear `≈ 0.00243`).
- `src/engine/renderer/canvas2dFallbackRenderer.ts`: caches `vibrancedSourceCanvas` (previously skipped copy when `colorVibrance === 1.0`) and fills glyphs using `sourcePattern` + `globalAlpha`.
- `src/engine/renderer/backgroundResidual.ts`: untouched so the CF-04B blurred residual layer never shifts dark backgrounds toward grey.
- `src/engine/image/colorMath.ts`: untouched so CF-03 chroma-aware alpha and CF-05B vibrance contracts remain intact.
- `src/engine/export/exportRenderer.ts`: untouched per Phase 12B-4 boundary.

## Ablation Summary (`data/p4-ablation.json`)

Six candidates were evaluated across all 5 `demo/` HDR photographs (`custom HIGH`, `0 EV`, `vibrance 1.1`, `15%` residual, `seed 104729`):

| Variant | `115916053` Dark Invis | `DarkShirt` Invis | `DarkShirt` CR | `brightDiffMax` | Visual Finding |
| --- | ---: | ---: | ---: | ---: | --- |
| `baseline` | 83.9% | 62.6% | 2.51:1 | 0.000000 | Dead black void across chest |
| `rgb_030` | 66.7% | 50.2% | 2.54:1 | 0.000000 | Subtle haze; letters still unreadable |
| `rgb_050` | 37.7% | 28.0% | 2.57:1 | 0.000000 | Muddy grey veil; low stroke crispness |
| `rgb_080` | 5.1% | 3.2% | 2.60:1 | 0.000000 | Over-lifted haze; washes out dark shirt |
| `rgb_022_alpha_25` | 0.0% | 0.0% | 2.65:1 | 0.000000 | Clean but slightly faint on small strokes |
| **`rgb_035_alpha_soft`** | **0.0%** | **0.0%** | **2.74:1** | **0.000000** | **Crisp readable letters; still dark charcoal** |

Strict monotonicity check on `rgb_035_alpha_soft` linear luminance curve over `[0, 0.25]`: `minSlope = +0.58`, `maxDip = 0`, `strictlyMonotonic = true`.

## Key Architectural Catch

Applying the shadow alpha lift **after** multiplying by `maskAlpha` would inflate low-coverage antialiased edge pixels (`maskAlpha = 0.05 → ~0.32`), fattening thin strokes. Both `PORTRAIT_FRAGMENT_SHADER_SOURCE` and `Canvas2DFallbackPortraitRenderer` therefore apply `computeDarkGlyphAlphaLift` / `numoraApplyDarkGlyphVisibilitySrgb` to the **pre-mask glyph target alpha** (`vColor.a * source.a`), and only then multiply by glyph coverage.
