# Phase 12B-11 — Renderer and Export Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-11  
**Primary Evidence:** [all-6-exports-verified.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/all-6-exports-verified.json), [classic-studio.png](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/exports/classic-studio.png), [classic-studio.jpg](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/exports/classic-studio.jpg)

---

## 1. Rendering Backends Verified

| Backend / Scenario | Evidence | Result |
|---|---|---|
| Live WebGL2 rendering (`7,524` glyphs, `HIGH · 128px atlas · 1× DPR`) | `prod-desktop-generated.png`, `phase4Renderer.spec.ts` #12 | **PASS** |
| Canvas2D fallback when WebGL2 unavailable | `phase4Renderer.spec.ts` #14 (`4.0s`) | **PASS** |
| Canvas2D live animated `fillText` cap (`≤ 2,500`) | `phase5Animation.spec.ts` #21 (`4.7s`) | **PASS** |
| WebGL2 context loss & automatic restoration (idle, playing, paused, repeated, removed-while-lost) | `phase4Renderer.spec.ts` #13, `phase6Performance.spec.ts` #22 (`14.8s`) | **PASS** |
| Shader compile failure honesty (no silent Canvas2D masking on locked canvas) | `phase4Renderer.spec.ts` #15 (`3.5s`) | **PASS** |
| P4/P9 dark-neutral glyph visibility & residual parity | `phase12b4DarkGlyphVisibility.test.ts`, `phase12b9ParityAndIntegrity.test.ts` | **PASS** |

---

## 2. All 6 Real Binary Exports Verified From Production `dist/`

Executed through the real Export Dialog UI against freshly built `dist/` (`classic-studio`, `7,524` glyphs, `HIGH`, `seed: 104729`, `residual: 0.15`, `errors: []`):

| Format | File Sample | Size (B) | Header Signature | Deep Decode / Playback Verification | Status |
|---|---|---:|---|---|---|
| **PNG** | [classic-studio.png](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/exports/classic-studio.png) | `949,462` | `89504e470d0a1a0a...` (`IHDR`) | `createImageBitmap`: `768×1024`; visually inspected | **PASS** |
| **JPEG** | [classic-studio.jpg](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/exports/classic-studio.jpg) | `243,430` | `ffd8ffe000104a464946` (`JFIF`) | `createImageBitmap`: `768×1024`; visually inspected | **PASS** |
| **SVG** | `classic-studio.svg` | `3,228,043` | `<svg xmlns="http://w` | `DOMParser`: `validXml: true`, `768×1024`, **`7,524` `<text>` elements** | **PASS** |
| **GIF** | `classic-studio.gif` | `16,028,899` | `GIF89a` | `createImageBitmap`: `768×1024` | **PASS** |
| **WebM** | `classic-studio.webm` | `3,965,203` | `1a45dfa3...` (EBML) | `<video>`: **`readyState: 4`**, `768×1024`, **`duration: 6.5 s`**, `errorCode: null` | **PASS** |
| **MP4** | `classic-studio.mp4` | `3,570,613` | `0000001c6674797069736f6d` (`ftypisom`) | `<video>`: **`readyState: 4`**, `768×1024`, **`duration: 6.5 s`**, `errorCode: null` | **PASS** |

*Note:* `classic-studio.png` and `classic-studio.jpg` were visually inspected directly — razor-sharp full-resolution typography, zero UI overlays, zero clipping, exact studio tones, smooth residual falloff. GIF, WebM, and MP4 were verified by binary header + browser decoder (`createImageBitmap` / `<video readyState: 4>`). Note also that animated `768×1024` GIF files are naturally large (`~16 MB`) due to uncompressed/256-color palette frames across `6.5 s`; users can pick WebM (`3.96 MB`) or MP4 (`3.57 MB`) for smaller animated sharing.
