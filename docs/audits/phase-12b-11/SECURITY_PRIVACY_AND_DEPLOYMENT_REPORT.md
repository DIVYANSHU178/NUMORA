# Phase 12B-11 — Security, Privacy and Deployment Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-11

---

## 1. Local-First Privacy Verification

| Check | Evidence | Status |
|---|---|---|
| Runtime external network requests | `prod-e2e-audit.json` (`externalRequests: []`) + `phase11DemoSamples`, `phase12b8FaceDetection`, `studio` E2E | **PASS (`0`)** |
| External URLs in `src/` | Static scan: only SVG XML namespace `http://www.w3.org/2000/svg` & `fontLoader.ts` rejector guarding against `http://`, `https://`, `data:` | **PASS** |
| `fetch()` call sites | Strictly local: `faceDetection.ts` (`/models/facefinder`), `uploadCoordinator.ts` (`/samples/*.webp`), `generationCoordinator.ts` (`blob:`), `sourceTextureResource.ts` (`blob:`) | **PASS** |
| Browser storage (`localStorage`, `sessionStorage`, `indexedDB`) | Static scan (`0` hits) + `phase10QaWorkflow.spec.ts` #3 | **PASS** |
| Analytics / telemetry / third-party scripts | None present in `index.html`, `package.json`, or `src/` | **PASS** |
| Self-hosted fonts & model licenses | `public/fonts/LICENSES.md` (`6` SIL OFL-1.1) + `public/models/LICENSE-PICO-MIT.txt` (MIT) copied into `dist/` | **PASS** |

---

## 2. Security Audit

| Check | Evidence | Status |
|---|---|---|
| Dependency vulnerabilities (`npm audit --json`) | `0` info, `0` low, `0` moderate, `0` high, `0` critical across `291` dependencies (`9` prod, `283` dev) | **PASS** |
| XSS / code injection sinks (`innerHTML`, `dangerouslySetInnerHTML`, `eval`, `new Function`, `document.write`) | Static scan across `src/` (`0` hits) | **PASS** |
| Build-time secrets / env leaks (`import.meta.env`, `process.env`) | Static scan across `src/` (`0` hits) | **PASS** |
| Production source maps (`.map`) | `dist/` listing (`0` `.map` files) | **PASS** |
| Upload validation | `imageValidation.ts`: strict extension + MIME + magic-byte sniffing (`JPEG`, `PNG`, `WEBP`) + `25 MiB` cap | **PASS** |
| SVG XML validation | `svgEncoder.ts` DOMParser check & escaping + `phase10QaHardening.test.ts` | **PASS** |
| Config JSON import validation | `Phase7Controls.tsx` `1 MiB` ceiling + atomic schema validation (`phase7Config.ts`) | **PASS** |
| Uncaught UI crash safety | Added `ErrorBoundary.tsx` wrapping `<StudioPage />` & lazy modals (`DEF-11-02`) | **PASS** |

---

## 3. Deployment Verification (`dist/`) vs Hosting-Provider Responsibilities

### Verified inside NUMORA Application / Build (`dist/`)
- `dist/index.html` (`0.61 kB`), `dist/assets/*.js` & `.css`, ES-module workers (`analysis.worker-*.js`, `glyphRaster.worker-*.js`), `dist/fonts/*.woff2`, `dist/models/facefinder` (`239,632 B`), `dist/samples/*.webp` (`4` files).
- Relative asset resolution under root base path `/` and SPA fallback tested (`GET /studio/deep-link-check` → `200`, contains `<div id="root"></div>`).
- Zero development-only configuration or `.map` files in `dist/`.
- Zero external runtime dependencies.

### Must Be Configured by Hosting Provider (NOT implemented inside static bundle)
1. **Content Security Policy (CSP):** e.g., `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`. *(Test before enforcing `unsafe-inline` removal if inline style attributes are used for dynamic timeline progress/colors.)*
2. **Security Response Headers:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Strict-Transport-Security` (HTTPS only).
3. **MIME Types:** Ensure `.js`/`.mjs` → `text/javascript`, `.wasm` → `application/wasm`, `.woff2` → `font/woff2`, `.webp` → `image/webp`.
4. **SPA Fallback Routing:** Serve `index.html` for unknown extension-less paths (`200`).
5. **Caching Policy:** `Cache-Control: public, max-age=31536000, immutable` for hashed `dist/assets/*` & versioned fonts; `no-cache` / short TTL for `index.html`.
6. **Subpath Hosting (if not hosted at `/`):** Rebuild with matching Vite `base` config (currently assumes root `/`).
7. **HTTPS Required:** WebCodecs / secure-context browser APIs require HTTPS (or `localhost` during dev).
