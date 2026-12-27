# Phase 12B-11 — Regression Test Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-11

---

## 1. Executed Test & Verification Matrix

| Gate | Command | Result | Details |
|---|---|---|---|
| **Typecheck** | `npm run typecheck` | **PASS (`0`)** | `tsconfig.json` & `tsconfig.node.json` clean |
| **Unit & Integration** | `npm test` (inside `npm run verify`) | **PASS (`0`)** | **`57 / 57` files, `417 / 417` tests passed** in `21.34 s` |
| **Lint** | `npm run lint` (inside `npm run verify`) | **PASS (`0`)** | `0` errors, `3` pre-existing `no-underscore-dangle` warnings on `__numoraAnalysisRuntime` (`228` files) |
| **Prettier (modified files)** | `npx prettier --write src/components/ui/ErrorBoundary.tsx src/app/App.tsx src/pages/StudioPage.tsx README.md` | **PASS (`0`)** | All unchanged/compliant |
| **Prettier (whole repo)** | `npm run format:check` (inside `npm run verify`) | **WARN (`1`)** | Only `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs` and `.vscode/settings.json` flagged (`DEF-11-07`); `100%` of `src/`, `tests/`, `README.md` pass |
| **Production Build** | `npm run build` | **PASS (`0`)** | Built `133` modules cleanly in `1.22 s`; `1` Low chunk-size warning (`index-*.js` `500.64 kB` raw / `147.30 kB` gzip) |
| **Full Playwright E2E (pre-remediation)** | `npm run test:e2e` ([e2e-full-log.txt](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/e2e-full-log.txt)) | **`39 / 40` PASS** (`5.7m`) | Sole failure: expected historical `phase0FidelityBaseline.spec.ts` snapshot drift (`DEF-11-09`) |
| **Post-Remediation Playwright E2E** | `npx playwright test smoke.spec.ts studio.spec.ts remediation.spec.ts` | **PASS (`0`)** | **`6 / 6` passed** in `30.4 s` |
| **Live `dist/` Production Audit** | `node docs/audits/phase-12b-11/scripts/run-phase12b11-audit.mjs` | **PASS (`0`)** | `0` console errors, `0` page errors, `0` failed/external requests, SPA fallback `200`, model `200` (`239,632 B`), `3/3` viewports zero overflow |
| **6-Format Binary Export Verification** | `node docs/audits/phase-12b-11/scripts/verify-all-6-exports.mjs` | **PASS (`0`)** | **`6 / 6` real decoded outputs** (`PNG`, `JPEG`, `SVG` `7,524 <text>`, `GIF`, `WebM` `readyState: 4` `6.5s`, `MP4` `readyState: 4` `6.5s`), `errors: []` |
| **Dependency Security** | `npm audit --json` | **PASS (`0`)** | `0` vulnerabilities across `291` dependencies |
| **SHA-256 Integrity Diff** | [integrity-diff.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/integrity-diff.json) | **PASS** | `335 → 336` files (`3` modified, `1` added, `0` removed; zero engine/test/asset changes) |

---

## 2. Historical Exclusion Note

- `tests/e2e/phase0FidelityBaseline.spec.ts` is the sole failing spec in the 40-test E2E suite because its frozen Phase 0 baseline (`meanTargetAlpha: 0.1041`) predates the approved Phase 6B / CF-03 / CF-05B / P1–P10 colour, alpha, and placement improvements (`meanTargetAlpha: 0.3228`). Per phase rules, it was **not modified or rebaselined**.
