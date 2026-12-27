# Phase 12B-10 — Colour and Tone Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-10  
**Data Source:** [visual-comparison.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/visual-comparison.json)

---

## 1. Colour Pipeline Preservation

Phase 12B-10 made **zero modifications** to `colorMath.ts`, exposure processing (`0 EV`), vibrance (`1.1`), CF-03 chroma-aware alpha, CF-04B background residual (`0.15`), P4 dark-neutral glyph visibility, WebGL2 shaders, Canvas2D renderer, or SVG/video export encoders.

Verified by SHA-256 against [integrity-before.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/integrity-before.json) and by bit-exact WebGL2 pixel equality (`diffPx = 0`, `maxDelta = 0`) across all 4 non-face canonical HDR photos.

---

## 2. Real WebGL2 Colour & Visibility Metrics (9 Fixtures, `residual = 0.15`)

| Group | Fixture | Source `meanLuma` / `meanChroma` | P10 Whole `meanLuma` / `meanChroma` | Whole `vis6` / `vis12` | Face `meanLuma` / `meanChroma` | Face `vis6` / `vis12` |
|---|---|---|---|---|---|---|
| canonical | `115916053` | 0.5876 / 0.2489 | 0.1872 / 0.0755 | 94.79% / 91.86% | 0.1984 / 0.0647 | 100.0% / 100.0% |
| canonical | `150253971` | 0.4055 / 0.0755 | 0.1395 / 0.0302 | 61.78% / 54.94% | — | — |
| canonical | `055300025` | 0.3471 / 0.1008 | 0.1166 / 0.0344 | 65.57% / 61.84% | — | — |
| canonical | `144118461` | 0.4955 / 0.1512 | 0.1624 / 0.0491 | 95.35% / 74.89% | — | — |
| canonical | `165004180` | 0.4952 / 0.2665 | 0.1628 / 0.0911 | 94.66% / 82.90% | — | — |
| supplemental | `artistic-colour.webp` | 0.1902 / 0.1162 | 0.0795 / 0.0417 | 57.59% / 40.87% | 0.1029 / 0.0581 | 78.33% / 60.42% |
| supplemental | `classic-studio.webp` | 0.2494 / 0.0643 | 0.0884 / 0.0238 | 69.89% / 50.28% | 0.1006 / 0.0340 | 74.44% / 58.96% |
| supplemental | `dramatic-lighting.webp` | 0.1317 / 0.0463 | 0.0622 / 0.0223 | 34.98% / 26.16% | 0.0903 / 0.0326 | 60.14% / 50.01% |
| supplemental | `natural-portrait.webp` | 0.4008 / 0.1761 | 0.1368 / 0.0468 | 90.11% / 81.22% | 0.1005 / 0.0420 | 77.84% / 62.45% |

---

## 3. Pure Typography (`residual = 0`) vs. Default (`residual = 0.15`)

| Portrait | `res = 0` Whole `meanLuma` / `vis6` | `res = 0` Face `meanLuma` / `vis6` | `res = 0.15` Face `meanLuma` / `vis6` | Face Chroma (`res=0` → `res=0.15`) |
|---|---|---|---|---|
| `115916053` | 0.1370 / 30.25% | 0.1471 / 32.35% | 0.1984 / 100.0% | 0.0562 → 0.0647 |
| `artistic-colour.webp` | 0.0607 / 26.22% | 0.0751 / 27.37% | 0.1029 / 78.33% | 0.0473 → 0.0581 |
| `classic-studio.webp` | 0.0609 / 26.07% | 0.0712 / 25.48% | 0.1006 / 74.44% | 0.0328 → 0.0340 |
| `dramatic-lighting.webp` | 0.0495 / 21.41% | 0.0661 / 25.52% | 0.0903 / 60.14% | 0.0305 → 0.0326 |
| `natural-portrait.webp` | 0.0978 / 29.29% | 0.0715 / 25.24% | 0.1005 / 77.84% | 0.0380 → 0.0420 |

On `artistic-colour.webp`, the dual-tone cool-blue left rim and warm amber right cheek/hair remain cleanly separated even in pure-typography (`residual = 0`) renders, confirming that the increased glyph density inside the face amplifies local photographic colour fidelity without washing out highlights or muddying dark backdrops.

### `115916053` Four-Mode Tonal Summary (`residual = 0.15`)

| Mode | Whole `meanLuma` | Whole `meanChroma` | Face `meanLuma` | Face `meanChroma` | Face `vis6` |
|---|---:|---:|---:|---:|---:|
| `custom` (`DIVYANSHU`) | 0.1872 | 0.0755 | 0.1984 | 0.0647 | 100.0% |
| `words` (`NUMORA PORTRAIT LIGHT`) | 0.1769 | 0.0699 | 0.1825 | 0.0579 | 100.0% |
| `letters` (`A–Z`) | 0.2193 | 0.0886 | 0.2246 | 0.0723 | 100.0% |
| `numbers` (`0–9`) | 0.2027 | 0.0830 | 0.2051 | 0.0678 | 100.0% |
