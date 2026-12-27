# Phase 12B-9 Security & Privacy Report

## 1. Local-First Verification
- **Runtime network isolation:** Verified `0` external requests during portrait generation (`phase3.spec.ts`), sample browsing (`phase11DemoSamples.spec.ts`), and local face detection (`phase12b8FaceDetection.spec.ts`).
- **Source URL audit (`src/`):** `0` external `http://` / `https://` endpoints anywhere in production code (only the XML namespace `http://www.w3.org/2000/svg` and explicit external URL rejection in `fontLoader.ts` and `faceDetection.ts`).
- **Browser storage:** Verified zero unexpected persistence (`phase10QaWorkflow.spec.ts`).
- **Object URL lifecycle:** Revoked cleanly on image replacement, removal, and provider unmount (`StudioContext.tsx`, `uploadLifecycle.test.ts`).

## 2. Dependency & Supply-Chain Audit
- **`npm audit --omit=dev`:** **`0` vulnerabilities** (info/low/moderate/high/critical = `0`; saved at [`data/npm-audit-prod.json`](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-9/data/npm-audit-prod.json)).
- **`npm audit` (all incl. devDependencies):** **`0` vulnerabilities** (saved at [`data/npm-audit-all.json`](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-9/data/npm-audit-all.json)).

## 3. Code & Markup Safety
- **`dangerouslySetInnerHTML` / `innerHTML` / `eval` / `new Function` in `src/`:** **`0`** occurrences.
- **SVG export sanitization (`svgEncoder.ts`):** Rejects `<script>`, `<foreignObject>`, `<iframe>`, `<embed>`, `<object>`, `DOCTYPE`/`ENTITY`, inline `on*` handlers, and `http(s):`/`javascript:`/`data:text` URLs; escapes XML text/attributes cleanly (`phase12b9ParityAndIntegrity.test.ts`, `phase8SvgExport.spec.ts`).
- **Asset provenance & licenses:**
  - `public/fonts/`: 6 SIL OFL-1.1 self-hosted families (`LICENSES.md` + individual license files).
  - `public/models/facefinder`: MIT License (`nenadmarkus/pico` commit `6ed0feb156a66965b0383fa0e1f5cf2573239567`, SHA-256 `d8014993e7298c7b1865d1f8b855d6dbf4ec5c808bf879e2091ab6837abf90cd`, `LICENSE-PICO-MIT.txt`).

## 4. Production Deployment Note
- No CSP header is bundled inside `index.html` (static Vite SPA); hosting deployments should serve a restrictive same-origin CSP (`default-src 'self'; img-src 'self' blob: data:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline';`).
