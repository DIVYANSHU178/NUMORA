# Phase 12B-11 — Portrait Regression Report & P10 Metric Reconciliation

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-11  
**Authoritative Baseline:** Phase 12B-10 ([diagnosis-after.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-after.json), [visual-comparison.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/visual-comparison.json))

---

## 1. Zero Modifications to Portrait Engine

SHA-256 verification ([integrity-diff.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-11/data/integrity-diff.json)) confirms **zero bytes changed** across all `src/engine/portrait/*`, `src/engine/image/*`, `src/engine/typography/*`, `src/engine/renderer/*`, `src/engine/export/*`, `demo/*`, `public/models/*`, and `public/samples/*` files between approved P10 and Phase 12B-11.

Therefore, every P1–P10 metric, rendered pixel, colour statistic, and invariant (`SAT = 0`, `cOOB = 0`, `cornerOOB = 0`, `custom`/`words` sequence exact, determinism byte-exact, 4/4 non-face HDR photos bit-exact identical to P9) is **100% preserved** and re-verified by `npm test` (`57/57` files, `417/417` tests — including `phase12b1` through `phase12b10`).

---

## 2. Explicit P10 Reporting Reconciliation (`IMG_20260915_115916053_HDR.jpg`)

Section 8 of the Phase 12B-11 mandate asked us to trace why P10 reported two different face coverage percentages (`41.89%` vs `42.35%`) and two different face glyph counts (`139` vs `195`, baseline `200 → 195`).

Tracing the exact implementation in [run-diagnosis.mjs](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/scripts/run-diagnosis.mjs#L168-L220), [diagnosis-after.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-after.json), and [verified-regions.json](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/data/verified-regions.json) resolves both numbers completely — **there is no data error**:

| Metric Name | Source Box Definition | Coordinates (`x, y, w, h`) | Normalized Box Area | Before P10 (`cnt` / `meanSize` / `geomPct`) | After P10 (`cnt` / `meanSize` / `geomPct`) |
|---|---|---|---:|---|---|
| **`detFaceStats`** | Dynamic Pico detector output (`detFaces[0]`) | `0.2262, 0.3746, 0.1338, 0.1003` | `0.01342` (`1.34%` of frame) | `147` / `0.00582` / `37.01%` | **`139`** / `0.00612` / **`41.89%`** (`+4.88 pp`) |
| **`regSummary.Face`** | Manual Phase 12A reference box (`verified-regions.json["Face"]`) | `0.2200, 0.3600, 0.1400, 0.1300` | `0.01820` (`1.82%` of frame, **+35.6% larger**) | **`200`** / `0.00580` / `37.01%` | **`195`** / `0.00594` / **`42.35%`** (`+5.34 pp`) |

### Exact Counting Definitions
- **`cnt` (both metrics):** Number of placed glyphs whose **center** `(targetX, targetY)` falls inside the box (`u >= box.x && u <= box.x + box.w && v >= box.y && v <= box.y + box.h`).
- **`geomPct` (both metrics):** Fraction of rasterized pixels inside that box covered by at least one **rotated rectangular glyph footprint** (`alpha >= 128`).
- **Why `cnt` dropped slightly (`147 → 139`, `200 → 195`) while `geomPct` jumped sharply (`+4.88 pp`, `+5.34 pp`):** Inside smooth forehead/cheek planes, P10 relaxed P8's blind uniform `0.74×` shrink to `0.88×`, increasing `meanSize` (`0.00582 → 0.00612` inside `detFaces[0]`) so slightly fewer, cleaner, larger glyphs cover substantially more visible facial area with zero overlap.
- **Why `regSummary.Face` holds more glyphs than `detFaceStats`:** `verified-regions.json["Face"]` is `35.6%` larger — extending upward to the hairline (`y: 0.3600` vs `0.3746`) and downward across the chin/jaw/neck (`y+h: 0.4900` vs `0.4749`).

---

## 3. Historical Phase 0 Baseline Note

`tests/e2e/phase0FidelityBaseline.spec.ts` remains the sole failing test in the 40-test E2E run because its frozen Phase 0 JSON snapshot (`meanTargetAlpha: 0.1041`) predates the approved Phase 6B, CF-03, CF-05B, and P1–P10 colour/alpha/placement improvements (`meanTargetAlpha: 0.3228`). Per phase rules, it is **preserved untouched** as historical evidence and is **not** the authoritative current baseline.
