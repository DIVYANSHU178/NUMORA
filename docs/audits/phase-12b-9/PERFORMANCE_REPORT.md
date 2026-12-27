# Phase 12B-9 Performance Report

## 1. End-to-End Stage Timings (5 Canonical HDR Photos, `HIGH`, `640px` WebGL2)

Source: [`data/visual-audit-after.json`](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-9/data/visual-audit-after.json).

| Photo | Decode ms | Face Det. ms | Analysis ms | Solve ms | WebGL2 Render ms | Canvas2D Export ms |
|---|---|---|---|---|---|---|
| `115916053` | 101.2 | 179.9 | 279.0 | 842.1 | 284.0 | 809.0 |
| `150253971` | 89.8 | 167.2 | 226.2 | 628.7 | 259.6 | — |
| `055300025` | 116.1 | 104.9 | 263.4 | 765.9 | 248.4 | — |
| `144118461` | 140.3 | 164.7 | 227.0 | 877.0 | 269.5 | — |
| `165004180` | 91.1 | 132.7 | 246.9 | 729.8 | 264.2 | — |

*(Note: Canvas2D export overhead from adding `applyDarkVisibilityToRgbaInPlace` was `+12.6 ms` — `796.4 → 809.0 ms`, `+1.6%`, completely negligible for offline export.)*

## 2. Export Encoding Benchmarks (Real Chromium 159)

- **PNG:** `2048×2048` in `259 ms` (`220 KB`); `4096×4096` in `562 ms` (`707 KB`).
- **JPEG:** `1024×1024` in `184 ms` (`20 KB`).
- **SVG:** `6,084g` in `220 ms`; `15,129g` in `430 ms`; `55,225g` in `1,666 ms`.
- **GIF:** `320×320` in `1,722 ms`; `640×640` in `3,236 ms`.
- **WebM (VP9):** `640×640` in `1,533 ms`; `1024×1024` in `3,228 ms`.
- **MP4 (H.264):** `640×640` in `1,446 ms`; `1024×1024` in `3,055 ms`.

## 3. Resource & Memory Integrity
- **GPU textures:** Verified zero leak in `webglPortraitRenderer.ts` (`created >= 4, deleted >= 3, live === 3` = `atlasTexture` + `sourceTexture` + `residualTexture`).
- **ImageBitmap ownership:** Verified exactly-once `close()` across both generation and face-detection worker paths (`imageBitmapExactlyOnce.test.ts`, `workerShutdown.spec.ts`, `phase12b8FaceDetection.test.ts`).
- **Production build:** `vite build` completed in `1.15 s` (`dist/assets/index-*.js`: `497.35 kB`, `146.43 kB` gzip; `analysis.worker`: `67.25 kB`; lazy `facefinder`: `239.6 KB` fetched only on demand).
