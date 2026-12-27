# NUMORA — Phase 12A: Quality Tier Scaling Analysis

## 1. Current Tier Definitions vs. Actual Delivered Output

From [contracts.ts](file:///C:/TOOLS/NUMORA/src/types/contracts.ts#L19-L60) and [studioConfig.ts](file:///C:/TOOLS/NUMORA/src/state/studioConfig.ts#L194-L202):

| Tier | `maxParticles` | `analysisMaxEdgePx` | `minGlyphSize` | `maxGlyphSize` | `glyphCellSizePx` |
|---|---:|---:|---:|---:|---:|
| **LOW** | 6,000 | 384 | 0.008 | 0.024 | 64 |
| **MEDIUM** | 15,000 | 512 | 0.006 | 0.020 | 96 |
| **HIGH** | 30,000 | 640 | 0.005 | 0.017 | 128 |
| **ULTRA** | 55,000 | 768 | 0.004 | 0.015 | 128 |

### Delivered Budget Fill Across All 5 Demo Photos

| Photo | LOW (`6k`) | MEDIUM (`15k`) | HIGH (`30k`) | ULTRA (`55k`) |
|---|---:|---:|---:|---:|
| `115916053` | 4,382 (**73.0%**) | 7,289 (**48.6%**) | 10,172 (**33.9%**) | 14,071 (**25.6%**) |
| `150253971` | 4,023 (67.1%) | 6,287 (41.9%) | 9,133 (30.4%) | 12,013 (21.8%) |
| `055300025` | 3,371 (56.2%) | 5,424 (36.2%) | 7,562 (25.2%) | 10,251 (18.6%) |
| `144118461` | 4,134 (68.9%) | 6,820 (45.5%) | 9,507 (31.7%) | 13,486 (24.5%) |
| `165004180` | 4,008 (66.8%) | 6,420 (42.8%) | 8,966 (29.9%) | 12,553 (22.8%) |

## 2. The Counter-Intuitive Regression: Higher Tiers *Decrease* Ink Coverage

Measured on `IMG_20260915_115916053_HDR.jpg` (`960 px` long edge):

| Tier | Placed | Mean Size (px) | BBox Union | **Raster Ink `>0.05`** | **Ink Mean α** | Vis0 `>0.02` | Gap0 | Largest CC % | Solve ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **LOW** | 4,382 | 9.6 px | 49.7% | **37.2%** | 18.7% | 24.8% | 59.6% | 54.4% | 426 |
| **MEDIUM** | 7,289 | 7.4 px | **50.7%** | 35.8% | **18.9%** | 25.9% | 56.9% | 35.9% | 685 |
| **HIGH** | 10,172 | 6.2 px | 50.6% | 33.7% | 18.8% | **26.3%** | 55.4% | 31.2% | 1,004 |
| **ULTRA** | 14,071 | 5.1 px | **48.5%** | **32.8%** | **17.9%** | **25.0%** | 54.5% | 17.0% | 1,200 |

**Same monotonic ink-coverage drop on ALL 5 photos:**
- `150253971`: `37.5% → 35.9% → 34.9% → 34.0%`
- `055300025`: `40.4% → 39.5% → 38.4% → 38.0%`
- `144118461`: `38.5% → 36.0% → 34.0% → 33.3%`
- `165004180`: `39.3% → 37.8% → 36.1% → 35.5%`

## 3. Why Higher Tiers Stall
1. **`maxParticles` scales `9.2×` (`6k → 55k`)**, while **`minGlyphSize` only shrinks `2.0×` (`0.008 → 0.004`)**, which supports at most **`~4×` area count** — and only if packing efficiency stayed constant.
2. **In practice, `Pass 2` + `Pass 3` exhaust early:** `maxPass2Attempts = min(requested * 4, 140_000)` is **hard-capped at `140,000`** for both `HIGH` (`120k`) and `ULTRA` (`140k`!), and `maxConsecutivePass2Rejects` caps at `12,000`.
3. **Pass 3 fails to rescue voids:** `pass3` places only **`271–594` glyphs** regardless of tier because `maxGaps` caps at `16,000`, `rotation` is hardcoded to `0`, and `sMin` footprints cannot tuck into angled voids left by Pass 1–2.
4. **Visual impact (`phase12a-4-tiers-115916053.png`):**
   - `LOW → MEDIUM` noticeably breaks up the largest connected gap (`54.4% → 35.9%`) and tightens the silhouette.
   - `MEDIUM → HIGH → ULTRA` shows **diminishing visual returns on the face** because the face still receives too few glyphs and dark-to-mid `D`/`H`/`N` characters dominate while `gap0` moves only `56.9% → 55.4% → 54.5%` (`-2.4 pp` across a `3.7×` particle budget increase!).
5. **Solver wall-time stays fast:** Even `ULTRA` finishes in `1.1–1.6 s` in headless Chromium — meaning **there is real compute headroom** to run a stronger multi-round gap-fill & feature-preserving Pass 3 without exceeding interactive budgets!
