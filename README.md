# NUMORA — Generative Typography Portrait Studio

<p align="left">
  <img src="./public/brand/numora-mark.svg" alt="NUMORA mark" width="44" height="44" />
</p>

**NUMORA** is a local-first web application that transforms photographs into recognizable, full-colour portraits constructed entirely from individually positioned, sized, rotated, and animated numbers or text characters.

Unlike ordinary image filters or static text overlays, every portrait is solved geometrically from scratch inside your browser: glyphs trace facial contours, avoid collisions via strict SAT checks, sample real local photograph colours, and animate live from curved Bézier particle trajectories into a finished composition.

---

## Core Concept & Key Features

- **Real Typographic Reconstruction:** Places thousands of non-overlapping glyphs (`LOW` to `ULTRA` up to `55,000` instances) using Sobel edge coherence, local contrast, DoG saliency, and tight-box `inkMass` tone matching.
- **Live 6.5 s Particle Assembly:** Six animation styles (default curved assembly, sequential drawing, wave formation, spiral formation, digital rain, and explosion convergence) with play, pause, resume, replay, speed (`0.5×–2×`), scrubbing, keyboard seeking, and `prefers-reduced-motion` support.
- **Local Face Detection & Adaptive Facial Detail:** Optional on-device localization via a vendored MIT Pico cascade (`public/models/facefinder`) paired with a per-face `p90`-normalized structural detail field — zero cloud APIs, zero facial recognition/identification.
- **Manual Focus Regions:** Draw up to `8` interactive priority regions independent of automatic face detection.
- **Full-Colour Fidelity Pipeline:** Linear-light Rec.709 luminance-preserving vibrance, exposure EV control, chroma-aware alpha, P4 dark-neutral visibility lift, and adjustable softly blurred Background Residual (`0–25%`, default `15%`).
- **Four Character Source Modes:** `Custom` and `Words` preserve exact reading order; `Letters` (`A–Z`) and `Numbers` (`0–9`) optimize tone-aware glyph selection.
- **Six Self-Hosted OFL Font Families:** `Inter`, `Lora`, `JetBrains Mono`, `Space Grotesk`, `Noto Sans Devanagari`, and `Noto Sans Arabic` (`400`, `600`, `700`).
- **Six Local Export Formats:** `PNG`, `JPEG`, `SVG`, `GIF`, `WebM`, and `MP4` — with memory estimation, aspect lock, MP4 even-dimension snapping, cancellation, and zero watermarks.
- **Deterministic & Reproducible:** Seeded PRNG + Lock Seed + validated local JSON configuration export/import.

---

## Privacy & Local-First Architecture

- **Zero uploads:** Uploaded photographs never leave your browser and are never sent to a NUMORA backend.
- **Zero cloud AI / zero telemetry / zero analytics:** No external network requests occur at runtime; fonts, sample portraits, and the Pico face-detection cascade are self-hosted.
- **Zero browser storage persistence:** Portraits and settings are held strictly in memory (`0` `localStorage`, `sessionStorage`, or `indexedDB` writes).
- **Defense-in-depth validation:** Magic-byte sniffing for uploads (`JPEG`/`PNG`/`WebP`, max `25 MiB`), `1 MiB` schema-validated config JSON import, DOMParser XML verification for SVG exports, and React error boundaries for safe local recovery.

---

## Technical Architecture & Stack

See [docs/architecture/ARCHITECTURE.md](./docs/architecture/ARCHITECTURE.md) for the complete implementation overview.

| Layer           | Technology                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------- |
| UI & State      | React `19.3`, TypeScript `7.0`, Tailwind CSS `4.3`, Context + Reducer                               |
| Build & Tooling | Vite `8.4`, Oxlint, ESLint, Prettier                                                                |
| Rendering       | WebGL2 instanced renderer + Canvas2D fallback                                                       |
| Background Work | ES-module Web Workers (`analysis.worker.ts`, `glyphRaster.worker.ts`)                               |
| Export Encoders | `OffscreenCanvas`, `gifenc 1.0.3`, `webm-muxer 5.1.4`, `mp4-muxer 5.2.2`, WebCodecs / MediaRecorder |
| Testing         | Vitest `5.1`, Playwright `1.65` (Chromium)                                                          |

---

## Getting Started

```bash
# Install dependencies
npm ci

# Start local development server
npm run dev

# Typecheck, unit tests, lint, format check, and production build
npm run typecheck
npm test
npm run lint
npm run build

# Preview production build locally
npm run preview

# Run Playwright end-to-end suite
npm run test:e2e
```

---

## Supported Formats & Browser Requirements

- **Image Uploads:** `JPEG`, `PNG`, `WebP` (max `25 MiB`, EXIF orientation respected). `AVIF` is not currently supported.
- **Exports:** `PNG` (lossless, optional alpha), `JPEG` (solid background), `SVG` (native `<text>` XML referencing system/available fonts), `GIF` (`6.5 s` loop), `WebM` (`6.5 s` VP9/VP8 or MediaRecorder fallback), `MP4` (`6.5 s` H.264/AVC requiring even dimensions).
- **Browser Requirements:** Modern Chromium, Firefox, or Safari with WebGL2 (automatic Canvas2D fallback if unavailable). WebCodecs-based MP4/WebM export requires HTTPS (or `localhost`) and browser codec support.

---

## Project Structure

```text
index.html                  App shell, branding metadata, favicon & manifest links
vercel.json                 Static hosting rewrites, security headers & cache policy
public/
  brand/numora-mark.svg     Original NUMORA SVG brand mark
  favicon.svg / *.png       Favicon & Apple touch icons
  fonts/                    6 self-hosted SIL OFL-1.1 WOFF2 families + licenses
  models/                   Vendored MIT Pico facefinder cascade + license
  samples/                  4 curated local WebP demo portraits
src/
  app/                      App root, global CSS, self-hosted @font-face declarations
  components/               Studio UI (canvas, export, layout, playback, settings, typography, ui, upload)
  engine/                   image, portrait, typography, renderer, animation, export, performance
  hooks/                    React lifecycle hooks bridging UI, workers, renderer & export
  pages/                    Active StudioPage (lazy-loads CropEditor & ExportPanel)
  state/                    Context, reducer, defaults, presets, sample catalog & upload coordinator
  types/                    Contracts B/C, worker messages, encoder types
  utils/                    Magic-byte validation, crop math, seeded PRNG
  workers/                  analysis.worker.ts & glyphRaster.worker.ts
tests/
  unit/                     57 Vitest unit/integration suites
  e2e/                      Playwright end-to-end specs
  fixtures/                 Test images and historical baseline snapshots
docs/
  architecture/             ARCHITECTURE.md
  audits/                   Phase audit & verification Markdown reports (heavy binaries gitignored)
```

---

## Known Limitations

- Full-body portraits where the face occupies a small share of the frame are physically limited in micro-feature sharpness by glyph count; crop closer for fine eye/iris detail.
- No bundled real-world multi-face fixture (multi-face merge is verified via synthetic unit tests).
- No standalone `3:4` crop preset button (`3:4` sources remain `3:4` under `Free`).
- `SVG` exports reference font stacks rather than embedding WOFF2 binaries.
- `tests/e2e/phase0FidelityBaseline.spec.ts` compares against a frozen Phase 0 snapshot (`meanTargetAlpha: 0.104`) that predates approved colour/alpha improvements (`meanTargetAlpha: 0.323`); it is retained intentionally as historical evidence.

---

## Roadmap (Planned Next Release)

- **Undo / Redo History:** Command-stack undo/redo controls (intentionally hidden from the toolbar until connected).
- **Bundle Splitting:** Trim the main JS chunk below Vite's `500 kB` raw threshold (`147 kB` gzip today).
- **Crop & Format Polish:** Optional standalone `3:4` crop preset and AVIF upload support.

---

## License & Third-Party Assets

- **NUMORA original source code, documentation, and brand assets:** **All rights reserved — proprietary.** See [LICENSE](./LICENSE). Public visibility of this repository does not grant permission to reuse, redistribute, modify, or commercially exploit the project.
- **Third-party assets remain governed by their own licenses:**
  - Bundled typography in `public/fonts/` — **SIL Open Font License 1.1** ([public/fonts/LICENSES.md](./public/fonts/LICENSES.md)).
  - Face detection cascade `public/models/facefinder` — **MIT License** ([public/models/LICENSE-PICO-MIT.txt](./public/models/LICENSE-PICO-MIT.txt)).
  - Dependencies in `package-lock.json` — upstream package licenses.
