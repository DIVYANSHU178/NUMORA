# Phase 12B-10 — Glyph Distribution Report

**Project:** NUMORA — Generative Typography Portrait Studio  
**Phase:** 12B-10  
**Data Sources:** [diagnosis-baseline.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-baseline.json), [diagnosis-after.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/diagnosis-after.json), [modes-sequence-verified.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/modes-sequence-verified.json)

---

## 1. Pass 1 / Pass 2 / Pass 3 Distribution (9 Local Fixtures)

| Group | Fixture | Total `n` (Before → After) | Pass 1 (Before → After) | Pass 2 (Before → After) | Pass 3 (Before → After) |
|---|---|---:|---:|---:|---:|
| canonical | `115916053` | 8,556 → **8,709** (+153) | 1,504 → 1,465 | 6,401 → 6,716 | 651 → 528 |
| canonical | `150253971` | 7,588 → **7,588** (0) | 845 → 845 | 6,117 → 6,117 | 626 → 626 |
| canonical | `055300025` | 7,259 → **7,259** (0) | 320 → 320 | 6,351 → 6,351 | 588 → 588 |
| canonical | `144118461` | 8,437 → **8,437** (0) | 1,337 → 1,337 | 6,546 → 6,546 | 554 → 554 |
| canonical | `165004180` | 8,136 → **8,136** (0) | 1,046 → 1,046 | 6,419 → 6,419 | 671 → 671 |
| supplemental | `artistic-colour.webp` | 6,726 → **6,788** (+62) | 1,368 → 1,398 | 4,867 → 4,910 | 491 → 480 |
| supplemental | `classic-studio.webp` | 7,299 → **7,482** (+183) | 1,257 → 1,261 | 5,382 → 5,539 | 660 → 682 |
| supplemental | `dramatic-lighting.webp` | 5,821 → **6,073** (+252) | 1,128 → 1,075 | 4,258 → 4,519 | 435 → 479 |
| supplemental | `natural-portrait.webp` | 8,049 → **8,310** (+261) | 1,289 → 1,412 | 6,070 → 6,237 | 690 → 661 |

---

## 2. Adaptive Sizing Distribution & PRNG Cascade Note

- **Tighter Sizing on High-Feature Pixels, Fuller Sizing on Smooth Planes:** On the 4 large-face portraits (`artistic-colour`, `classic-studio`, `dramatic-lighting`, `natural-portrait`), face glyph count grew by `+88` to `+100` while `meanSize` tightened slightly (`0.00596 → 0.00586`, `0.00598 → 0.00593`, `0.00591 → 0.00583`, `0.00619 → 0.00598`) because high-energy eyes, eyebrows, nostrils, lips, and rim-lit contours tighten smoothly toward `0.72×` while smooth planes hold fuller at `0.88×`.
- **Non-Face Bit-Exact Stability:** All 4 non-face canonical HDR landscapes (`150253971`, `055300025`, `144118461`, `165004180`) returned `facialDetailField = null`, producing **identical target counts, identical pass counts, and `p9DiffPx = 0` (`maxDelta = 0`)** against P9 renders.
- **Expected PRNG Cascade on `115916053`:** Because Pass 1/Pass 2 acceptance and Pass 3 sub-cell ordering change inside the detected face ellipse, subsequent background glyph proposals draw from the deterministic seeded PRNG in a shifted stream (`p9DiffWhole.diffPx = 163,408 / 307,200`). Aggregate regional coverage outside the face stays essentially unchanged: `SkyClouds` (`43.24% → 43.46%`), `GreenTree` (`40.11% → 39.66%`), `BeigeWall` (`47.39% → 46.76%`), `OchreLedge` (`45.97% → 46.40%`).

---

## 3. Four-Mode Distribution & Invariant Check (`IMG_20260915_115916053_HDR.jpg`)

Source: [modes-sequence-verified.json](file:///C:/TOOLS/NUMORA/docs/audits/phase-12b-10/data/modes-sequence-verified.json)

| Mode | Source Text | Target Count | Deterministic (2× byte-exact) | SAT Collisions | Corner OOB (`margin=0`) | Max Overshoot | Sequence Exact |
|---|---|---:|---|---:|---:|---:|---|
| `custom` | `DIVYANSHU` | 8,709 | `true` | 0 | 0 | `0` | `true` (`0` mismatches) |
| `words` | `NUMORA PORTRAIT LIGHT` | 7,799 | `true` | 0 | 0 | `0` | `true` (`0` mismatches) |
| `letters` | `A–Z` | 10,481 | `true` | 0 | 0 | `0` | N/A (tone-assigned) |
| `numbers` | `0–9` | 11,358 | `true` | 0 | 0 | `0` | N/A (tone-assigned) |

*Note:* Tone-assigned modes (`letters`, `numbers`) naturally pack more glyphs (`10,481` / `11,358`) than locked reading-order modes (`custom` `8,709` / `words` `7,799`) because they select glyph widths and ink mass dynamically per local luminance.
