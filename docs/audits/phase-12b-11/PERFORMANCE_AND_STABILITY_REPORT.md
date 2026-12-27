# Phase 12B-11 — Performance and Stability Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-11  
**Evidence:** [prod-e2e-audit.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/prod-e2e-audit.json), [e2e-full-log.txt](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/e2e-full-log.txt)

---

## 1. Production Build Output (`npm run build`, `1.22 s`)

| Asset | Raw Size | Gzip Size | Note |
|---|---:|---:|---|
| `dist/assets/index-BXzFgbrH.js` | `500.64 kB` | `147.30 kB` | Crossed Vite's default `500 kB` warning by `0.64 kB` (`DEF-11-05`, Low) |
| `dist/assets/ExportPanel-D9UZkoW-.js` | `86.54 kB` | `25.28 kB` | Lazy-loaded |
| `dist/assets/analysis.worker-OQqhASiV.js` | `69.69 kB` | — | Dedicated ES module worker |
| `dist/assets/index-Cn5trjDF.css` | `60.38 kB` | `10.13 kB` | Tailwind v4 |
| `dist/assets/webmEncoder-D_M5Ei7m.js` | `35.13 kB` | `10.24 kB` | Lazy-loaded |
| `dist/assets/mp4Encoder-DEZzhvEM.js` | `32.98 kB` | `9.85 kB` | Lazy-loaded |
| `dist/assets/svgEncoder-BEHJx7SD.js` | `11.58 kB` | `4.58 kB` | Lazy-loaded |
| `dist/assets/gifEncoder-BjsUVY2A.js` | `11.47 kB` | `5.02 kB` | Lazy-loaded |
| `dist/assets/glyphRaster.worker-UCXKRXHV.js` | `10.12 kB` | — | Dedicated ES module worker |
| `dist/assets/CropEditor-Q4Qe3wMh.js` | `6.85 kB` | `2.52 kB` | Lazy-loaded |
| `dist/assets/Dialog-5Qf-m8dH.js` | `2.54 kB` | `1.26 kB` | Shared lazy chunk |

---

## 2. Live Production Runtime Measurements (`dist/` in Chromium)

| Metric | Measured Value |
|---|---|
| Initial load (`networkidle` + `document.fonts.ready`) | `873 ms` |
| Local Pico face detection (`classic-studio.webp`, `768×1024`) | `133 ms` |
| End-to-end UI portrait generation (`HIGH`, `7,524` glyphs + WebGL2 upload) | `2,419 ms` |
| JS Heap after load + detect + generate + scrub + Crop + Export dialog | `33.47 MB` / `3,585.82 MB` |
| Long tasks observed during entire workflow | `13` tasks (`54 ms` startup; `98–200 ms` burst during initial WebGL2 atlas/shader/texture upload) |
| SVG vector encoding (`phase8SvgExport.spec.ts` #30) | `6,084g`: `216 ms`, `15,129g`: `444 ms`, `55,225g`: `1,762 ms` |
| Raster encoding (`phase8RasterExport.spec.ts` #29) | `1024×1024 JPEG`: `178 ms`, `2048×2048 PNG`: `275 ms`, `4096×4096 PNG`: `568 ms` |

---

## 3. Stability Observations

- Zero unhandled exceptions, zero console errors, zero crashed tabs across all 40 E2E tests and both standalone `dist/` verification scripts.
- Brief `98–200 ms` main-thread long tasks occur once during cold WebGL2 atlas upload & shader compilation after generation completes (`DEF-11-06`, Low — already mitigated by cooperative `setTimeout(0)` yielding across chunks).
- `55,225`-glyph `ULTRA` SVG, spatial hash, and animation trajectory paths all remain bounded and stable.
