# NUMORA — Phase 12B-2: Visual Quality Review

## 1. Evidence Inspected
- [phase12b2-5-photos-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/comparison-sheets/phase12b2-5-photos-before-after.png)
- [phase12b2-crops-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-2/regional-crops/phase12b2-crops-before-after.png)

## 2. Observed Visual Impact (Separated from Quantitative Metrics)
- **Overall 5-photo appearance:** Crisp, stable, **zero regressions** across all 5 photos. No clustering artifacts, no broken sequences (`DIVYANSHU` reads cleanly everywhere), no collapsed sky or lost clouds.
- **`SkyClouds` (`115916053`):** Slightly calmer/less crowded (`1,923 → 1,817`, `-5.5%`), keeping blue sky & white clouds cleanly legible while preserving full `DIVYANSHU` readability.
- **`DarkShirt` (`115916053`):** Target count rose slightly (`1,024 → 1,070`, `+4.5%`), yet **visually the shirt interior remains nearly pitch black** because its dark neutral charcoal colour × low CF-03 alpha collapses over `#07080B` (requires **P4** shader legibility investigation, deferred).
- **`Face` & `EyesGlasses` (`115916053`):** Visually comparable to before (still ~42–45 glyphs across both eyes/glasses lenses, `Face` `198 → 176` due to single-seed PRNG shift). Resolving fine eye/brow/lip structure requires **P3** (density/gap packing) and **P5/P6** (Pass 1 foliage quota / subject focus region), all intentionally deferred.
- **`GreenTree` (`115916053`):** Virtually unchanged (`2,484 → 2,495`, `+0.4%`); still holds the largest Pass 1 anchor share (deferred to **P5**).
- **Non-portrait landscapes (`150253971`, `055300025`, `144118461`, `165004180`):** Stable sky/horizon/foliage balance (`vis0` delta within `±0.1 pp`).

## 3. Honest Summary
Phase 12B-2 cleanly removes an objectively measured mathematical bias (`+0.10 * lum` contributing `19–40%` of saliency + `0.42 * lum` double-counting in Pass 2) with zero visual regressions and slightly faster solve runtime. **It does NOT by itself solve portrait recognisability or pitch-black clothing/foliage voids**, which are governed by **P3, P4, and P5**.
