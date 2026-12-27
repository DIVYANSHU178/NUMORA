# NUMORA — Phase 12A: Facial Recognisability Analysis

## 1. Visual & Quantitative Evidence (`IMG_20260915_115916053_HDR.jpg`)

Only **1 of the 5** canonical demo photographs contains a human face (`IMG_20260915_115916053_HDR.jpg`, upright `3072×4096`).

Exact upright normalized region measurements at **`HIGH` quality** (`960 px` long edge, `10,172` placed targets):

| Region | Area Share | Targets | Target Share | Alloc Ratio | Pass `[1, 2, 3]` | Mean Size (px @ 960) | Mean Orig Lum | Mean Alpha | Saliency | SubjectWeight | Gap0 |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|
| **`Face`** | **1.9%** | **205** | 2.0% | 1.08× | `[105, 98, 2]` | 5.8 px | 0.277 | 0.756 | 0.197 | 0.417 | **64.0%** |
| **`EyesGlasses`** | **0.5%** | **44** | 0.4% | **0.88×** | `[17, 26, 1]` | **6.4 px** | 0.142 | 0.666 | 0.147 | 0.372 | **62.1%** |
| **`Hair`** | **0.7%** | **72** | 0.7% | 1.05× | `[42, 29, 1]` | 5.8 px | 0.343 | 0.713 | 0.207 | 0.446 | **66.6%** |
| `DarkShirt` | 11.4% | 1,158 | 11.4% | 1.00× | `[254, 872, 32]` | 5.8 px | 0.075 | 0.230 | 0.073 | 0.177 | **89.0%** |
| `SkyClouds` | 22.5% | 2,289 | 22.5% | 1.00× | `[440, 1796, 53]` | 6.4 px | 0.569 | 0.959 | 0.145 | 0.326 | 69.5% |
| `GreenTree` | 24.0% | **2,777** | **27.3%** | **1.14×** | **`[1437, 1298, 42]`** | 5.7 px | 0.293 | 0.792 | **0.206** | **0.507** | 66.9% |

### What Visual Inspection of the Crops Shows
Inspect [phase12a-115916053-face-and-dark-crops.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/regional-crops/phase12a-115916053-face-and-dark-crops.png) rows 1–2:
1. **`EyesGlasses` crop:** Both eyes, both eyebrows, both glasses rims, and the nose bridge are represented by roughly **44 glyphs total** (many straddling the crop edge) with **`meanSize = 6.4 px`** — actually *larger* than the `5.8 px` average! A single giant letter **`D`** covers nearly half of the left glasses lens! Pupils, irises, and brow lines cannot physically be resolved at `44` glyphs.
2. **`Face` crop:** The outer silhouette of the head/ears gets a tight halo of bright `S`, `Y`, `V` glyphs (from high background-to-hair contrast in Pass 1), while the **entire face interior** (eyes, nose, cheeks, mustache, mouth) drops into dark `D`/`H`/`N` characters surrounded by **`64.0%` black gap**!
3. **`LOW → MEDIUM → HIGH → ULTRA` comparison** ([phase12a-4-tiers-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/comparison-sheets/phase12a-4-tiers-115916053.png)): Even at `ULTRA` (`55,000` requested budget!), the face still collapses into coarse `D`/`H`/`N` blobs because `ULTRA` only places `14,071` glyphs total across the whole frame.
4. **Controlled `Face Crop` probe (`28%×26%` crop, `HIGH`):** Look at the bottom-right panel of [phase12a-probes-115916053.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/comparison-sheets/phase12a-probes-115916053.png). **With zero code changes**, once the face occupies most of the frame and receives ~10,000 glyphs instead of ~205, the **eyes, glasses rims, eyebrows, nose, mustache, smiling lips, and collar become immediately and sharply recognizable!**

> **Proof:** NUMORA's source-textured glyph renderer **can** represent a crisp, recognizable human face — the failure in full-frame portraits is **insufficient local glyph resolution and zero facial-feature priority**, not lack of shader fidelity.

---

## 2. Why Generic Heuristics (`Saliency` & `SubjectWeightMap`) Fail on Faces

In [phase12a-115916053-signals.png](file:///C:/TOOLS/NUMORA/docs/audits/portrait-quality/phase-12a/comparison-sheets/phase12a-115916053-signals.png):
- `SubjectWeightMap` (`0.45 * edge + 0.30 * localContrast + 0.25 * dog`) treats **high-frequency tree leaves (`0.507`), building corners, and lanyard stripes** as far more important than the **entire face (`0.417` — mostly outer hairline/ear rim)**, **`EyesGlasses` (`0.372`)**, or **`DarkShirt` (`0.177`)**.
- Smooth cheeks, forehead, chin, and dark clothing interiors appear **near-black** in both `Saliency` and `SubjectWeightMap`.
- Consequently, **only 17 Pass 1 anchors land in `EyesGlasses` vs. 1,437 in the background tree (`84.5×` more!)**.

---

## 3. Evaluation of Five Subject-Detection & Prioritisation Approaches

> **Constraint:** No ML model was downloaded or integrated in Phase 12A. Any external model metric that could not be locally verified is explicitly marked **unverified**.

| Approach | Offline? | Model Size | Browser / Worker Compat | License | Memory & Perf | Multi-Face / Profile | Failure Fallback | Verdict |
|---|---|---|---|---|---|---|---|---|
| **1. Existing generic heuristics** (`edge + contrast + DoG`) | Yes | 0 B | All / Worker-safe | N/A | ~2 ms | Poor (prefers trees/walls) | Neutral `0.5` | **Insufficient alone** for full-frame portraits |
| **2. Facial-region-aware heuristic weighting** (no ML: elliptical skin/symmetry/eye-pair dark-band cues) | Yes | 0 B | All / Worker-safe | N/A | ~3–6 ms | Weak on profiles, occlusion, dark skin, varied lighting | Neutral `0.5` | **High false-positive risk** — fragile across skin tones & artistic images |
| **3. Feature-preservation multi-scale weighting** (local DoG/contrast inside small dark-in-bright pockets + non-tree texture suppression) | Yes | 0 B | All / Worker-safe | N/A | ~3–5 ms | Works on *all* subjects (faces, animals, buildings, landscapes) | Neutral `0.5` | **Good Phase 12B non-ML baseline** — improves detail *everywhere*, zero skin-tone bias |
| **4. Hybrid: feature weighting + optional manual user "Focal Region" box/pin** | Yes | 0 B | All / Worker-safe | N/A | `<1 ms` | Exact for any subject (human, pet, product, multi-subject!) | Unpinned = feature weighting | **Best zero-dependency, 100% reliable, offline option** |
| **5. Optional local face detection** (e.g., bundled WASM Haar/LBP cascade or MediaPipe BlazeFace/YuNet ONNX) | Yes (once bundled) | BlazeFace/YuNet: ~0.2–2 MB *(exact bundle size incl. runtime **unverified**; WASM runtime adds several MB)* | Chromium/FF/Safari; Worker requires WebAssembly/WebGL *(`unverified` per browser matrix)* | Apache 2.0 / MIT *(verify exact chosen checkpoint license before bundling — **unverified**)* | Needs separate init, WASM heap, CPU/GPU latency *(**unverified**)* | Good frontal; variable on heavy occlusion / extreme profiles | Fall back cleanly to #3/#4 | **Optional Phase 13+ opt-in plugin only** — do NOT force into core offline bundle yet |

### Recommendation on Semantic Face Detection
Do **not** bundle a mandatory ML face detector in Phase 12B. Instead:
1. First fix the **fundamental packing wall, dark-region visibility, Pass 1 tree hijacking, and multi-scale detail sizing** (benefits ALL 5 photos, zero external dependencies).
2. Add a **lightweight, deterministic, optional "Focus Region" / crop-boost** capability or adaptive micro-glyph pass so users can explicitly prioritize faces/subjects with 100% accuracy and zero false positives or privacy concerns.
3. Re-evaluate an *optional lazy-loaded local face detector* (with strict graceful fallback) only after measuring real portraits post-Phase 12B.
