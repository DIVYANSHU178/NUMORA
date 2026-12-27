# Phase 12B-11 — Defect Register

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-11

| ID | Severity | Affected Feature | Root Cause / Description | Status | Verification / Impact |
|---|---|---|---|---|---|
| `DEF-11-01` | **Low** | `README.md` | Pasted internal conversation/session IDs (`agy --conversation=...`, `opencode -s ...`) appeared in the top 4 lines of `README.md`. | **FIXED** | Replaced with clean public-ready documentation; verified via Prettier + SHA-256 diff. |
| `DEF-11-02` | **Medium** | App & lazy modal error recovery (`App.tsx`, `StudioPage.tsx`) | No React `ErrorBoundary` wrapped `<StudioPage />` or lazy-loaded `CropEditor` / `ExportPanel`; a chunk-load failure or render exception would crash to a blank screen. | **FIXED** | Added [ErrorBoundary.tsx](file:///C:/TOOLS/NUMORA/src/components/ui/ErrorBoundary.tsx) with accessible `role="alert"` recovery UI (`Try Again`, `Reload Studio`, `Close & Recover`). Verified via typecheck, build, lint, unit tests, and E2E. |
| `DEF-11-03` | **Low** | User-facing UI copy (`GenerationSettings.tsx`, `ExportStatusFooter.tsx`) | Internal phase labels (`"Phase 3 Target Layout Ready"`, `"Phase 3 analysis worker..."`, `"via Phase 8 encoders"`) visible in Studio UI. | **OPEN (Non-blocking)** | Intentionally deferred because `7` existing E2E specs assert `"Phase 3 Target Layout Ready"`; zero functional impact. |
| `DEF-11-04` | **Low** | Unused file `src/pages/LandingPage.tsx` & root `debug.log` | Retained Phase 1 foundation placeholder page (`LandingPage.tsx`) is unreachable; `debug.log` (`7,440 B`) is an old Chromium ANGLE/DNS log. | **OPEN (Non-blocking)** | Zero runtime impact; intentionally not deleted unrequested. Clean `debug.log` before public packaging. |
| `DEF-11-05` | **Low** | Production build bundle size (`vite build`) | `dist/assets/index-*.js` is `500.64 kB` (`147.30 kB` gzip), `0.64 kB` over Vite's default `500 kB` warning threshold. | **OPEN (Non-blocking)** | Gzip payload is compact (`147.3 kB`); optional code-splitting improvement for post-release polish. |
| `DEF-11-06` | **Low** | Cold WebGL2 upload long tasks | `98–200 ms` main-thread tasks during cold GPU atlas/shader upload (`prod-e2e-audit.json`). | **OPEN (Non-blocking)** | One-time cold upload cost; UI remains responsive afterward with `33.47 MB` heap. |
| `DEF-11-07` | **Low** | Tool metadata formatting (`npm run verify`) | `prettier --check .` flags `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs` and `.vscode/settings.json` (external tool metadata). | **OPEN (Non-blocking)** | `100%` of `src/`, `tests/`, and `README.md` pass Prettier cleanly. |
| `DEF-11-08` | **Low** | Pre-existing `oxlint` warnings | `3` `no-underscore-dangle` warnings on `__numoraAnalysisRuntime` (`analysis.worker.ts`, `workerShutdown.spec.ts`). | **OPEN (Non-blocking)** | Audit-only worker runtime hook; `0` lint errors. |
| `DEF-11-09` | **Low** | Historical Phase 0 E2E snapshot drift | `tests/e2e/phase0FidelityBaseline.spec.ts` fails comparing against pre-Phase-6B `meanTargetAlpha: 0.1041` (current: `0.3228`). | **OPEN (Historical)** | Intentionally preserved; P10 is the authoritative baseline. |
| `DEF-11-10` | **Low** | No real-world multi-face bundled fixture / no standalone `3:4` crop preset / AVIF unsupported | Carried forward honestly: multi-face merge tested synthetically; `3:4` preserved via `Free`; `imageValidation.ts` intentionally accepts JPEG/PNG/WebP only. | **OPEN (Documented)** | Clearly communicated in UI (`JPEG, PNG, or WebP · Max 25 MB`). |

**Summary:** `0` Critical, `0` High, `1` Medium (**FIXED**), `9` Low (`1` **FIXED**, `8` documented non-blocking/historical).
