# NUMORA — Phase 12B-3: Visual & Mode Summary

## 1. Visual Sheets Inspected
- [phase12b3-5-photos-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/comparison-sheets/phase12b3-5-photos-before-after.png)
- [phase12b3-tone-modes-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/comparison-sheets/phase12b3-tone-modes-before-after.png)
- [phase12b3-crops-before-after.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12b-3/regional-crops/phase12b3-crops-before-after.png)

## 2. Visual Observations
- **Tone-aware modes (`letters A–Z`, `numbers 0–9`):** Noticeably denser, smoother coverage across sky, clouds, beige wall, ochre ledge, and facial perimeter (`Letters Face`: `214 → 233`, `EyesGlasses`: `43 → 47`, `SkyClouds`: `2,814 → 3,146`), with crisp zero-overlap glyph spacing.
- **Custom mode (`DIVYANSHU`):** Exact cyclic reading order preserved verbatim (`100.0%`), zero crowding or overlap, modest visible lift across all 5 demo photos (`ink05 +0.5% to +1.1%`, `vis0 +0.3% to +0.7%`).
- **Remaining visual gaps (out of scope for P3):** `DarkShirt` interior remains pitch black (**P4**), `GreenTree` still consumes the largest Pass 1 anchor share (**P5**), and fine eye/glasses detail on full-frame portraits still warrants **P5/P6** focus prioritization.
- *Note:* All three sheets on disk were regenerated after the final `[28k, 32k, 28k]` caps and `OccupancyGrid.findGaps()` $O(N^2)$ fix (`CMP=0`), matching the shipped quantitative tables exactly. Initial visual inspection via `read_file` was performed on the `[40k, 60k, 80k]` capture immediately prior to tightening the caps.
