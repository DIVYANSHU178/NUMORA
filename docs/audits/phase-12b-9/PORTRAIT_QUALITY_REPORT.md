# Phase 12B-9 Portrait Quality Report

**Configuration:** `seed: 104729`, `HIGH`, `0 EV`, `vibrance: 1.1`, `#07080B`, `Numora Inter 600`, `custom` (`DIVYANSHU`), P8 face-aware enabled, **real production WebGL2 renderer** (`createIsolatedExportSurface(..., { forceBackend: 'webgl2' })`).  
**Evidence:** [`data/visual-audit-after.json`](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-9/data/visual-audit-after.json), [`renders/after-115916053-webgl2.png`](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-9/renders/after-115916053-webgl2.png) (plus all 5 canonical `demo/` renders under `renders/`).

## Real Production WebGL2 Metrics — 5 Canonical HDR Photos

| Photo | `n` | Face Det. | `res=15%` Mean Luma | `res=15%` Vis ≥6/255 | `res=0%` Mean Luma | `res=0%` Vis ≥6/255 |
|---|---|---|---|---|---|---|
| `115916053` (portrait) | 8,556 | `detected` (1, `92.5%`) | 0.1868 | **94.8%** | 0.1365 | 30.2% |
| `150253971` (landscape) | 7,588 | `no-faces` (0) | 0.1395 | **61.8%** | 0.1081 | 22.1% |
| `055300025` (sunset) | 7,259 | `no-faces` (0) | 0.1166 | **65.6%** | 0.0836 | 23.4% |
| `144118461` (landscape) | 8,437 | `no-faces` (0) | 0.1624 | **95.3%** | 0.1196 | 29.2% |
| `165004180` (sky/field) | 8,136 | `no-faces` (0) | 0.1628 | **94.7%** | 0.1183 | 31.1% |

## Visual Assessment

- **Recognizability & composition:** Across all 5 canonical photos, subjects, silhouettes, clouds, trees, horizon gradients, buildings, lanyard, clothing contours, and walls are immediately recognizable with crisp, individually legible typography and zero frame-edge clipping (`cOOB = 0`, `cornerOOB = 0`).
- **Residual balance (`15%`):** Eliminates the stark `#07080B` inter-glyph void while preserving clear typography dominance. Pure glyph ink covers `22.1–31.1%` (at `0%` residual), consistent with strict non-overlap SAT packing.
- **Honest facial-detail limitation (`115916053`):** The portrait face is strongly backlit in the original HDR photograph and localized via a frontal bounding box (not anatomical eye/nose/mouth landmarks). With neutral `0 EV` and `custom` mode (`DIVYANSHU`), eyes/glasses/mouth remain subtle rather than high-contrast photorealistic. In `words`/`letters`/`numbers` modes (verified in Phase 12B-8), both `Face` and `EyesGlasses` glyph counts increased clearly (`+6.6–8.9%` face, `+14.0–32.6%` eyes).
- **Dark-scene character:** Dark foliage and night silhouettes (`150253971`, `055300025`) remain intentionally dark without a grey veil or hue shift.
