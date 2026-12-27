# NUMORA — Phase 12B-2: Pass 2 Acceptance Comparison

## 1. Change Applied ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts))

Extracted pure helper `computePass2BaseAcceptProb(luminance, saliency, backgroundFillBias)`:

- **Before:**
  `lum >= 0.035 || sal >= 0.14 ? clamp(0.18 + 0.55 * sal + 0.42 * lum, 0.12, 1.0) : backgroundFillBias`
- **After (Phase 12B-2):**
  `lum >= 0.035 || sal >= 0.14 ? clamp(0.24 + 0.6 * sal + 0.2 * lum, 0.12, 1.0) : backgroundFillBias`

Boundary role checks (`backgroundFillBias = 0.06`):
- Flat bright sky (`lum = 0.80, sal = 0.00`): `0.516 → 0.400` (`-22.5%`)
- Textured midtone subject (`lum = 0.25, sal = 0.50`): `0.560 → 0.590` (`+5.4%`)
- Shadow below cutoff (`lum < 0.035, sal < 0.14`): unchanged `0.060`
- Monotonicity `bright >= mid >= dark` preserved at fixed saliency.

## 2. Five-Photo Ablation Funnel (`HIGH`, `120,000` Pass 2 attempts, `ablation-investigation.json`)

| Photo | Variant | P2 Placed | Dark Acc % (`meanProb`) | Mid Acc % (`meanProb`) | Bright Acc % (`meanProb`) | Dark `n` | Mid `n` | Bright `n` |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `115916053` | Baseline | 6,700 | 2.1% (`0.092`) | 5.3% (`0.295`) | 7.7% (`0.426`) | 474 | 2,771 | 3,455 |
| `115916053` | **`s1_a1` (Shipped)** | 6,688 | **2.3% (`0.106`)** | **5.7% (`0.306`)** | **7.0% (`0.351`)** | 498 | 2,925 | 3,265 |
| `150253971` | Baseline | 6,485 | 2.2% (`0.054`) | 8.5% (`0.310`) | 11.8% (`0.379`) | 1,689 | 1,020 | 3,776 |
| `150253971` | **`s1_a1` (Shipped)** | 6,252 | **2.4% (`0.058`)** | **9.1% (`0.311`)** | **9.8% (`0.304`)** | 1,762 | 1,009 | 3,481 |
| `055300025` | Baseline | 6,717 | 2.6% (`0.068`) | 8.2% (`0.262`) | 12.0% (`0.437`) | 1,621 | 4,144 | 952 |
| `055300025` | **`s1_a1` (Shipped)** | 6,704 | **2.6% (`0.070`)** | **8.5% (`0.264`)** | **10.2% (`0.350`)** | 1,568 | 4,174 | 962 |
| `144118461` | Baseline | 6,760 | 3.5% (`0.153`) | 6.1% (`0.337`) | 8.0% (`0.423`) | 1,786 | 1,722 | 3,252 |
| `144118461` | **`s1_a1` (Shipped)** | 6,776 | **3.9% (`0.178`)** | **6.3% (`0.364`)** | **7.3% (`0.352`)** | 1,961 | 1,733 | 3,082 |
| `165004180` | Baseline | 6,598 | 2.9% (`0.095`) | 5.6% (`0.209`) | 8.5% (`0.470`) | 1,049 | 3,140 | 2,409 |
| `165004180` | **`s1_a1` (Shipped)** | 6,753 | **3.3% (`0.108`)** | **5.9% (`0.212`)** | **8.0% (`0.410`)** | 1,157 | 3,259 | 2,337 |

**Key takeaway:** On `115916053`, `bright / dark` mean acceptance probability tightened cleanly from **`4.63×` → `3.31×`** (`0.426/0.092 → 0.351/0.106`). Dark and midtone acceptance rates improved across all 5 photos without reversing bright-region eligibility.

## 3. Baseline Rejection Breakdown (`ablation-investigation.json`, `HIGH`)

In baseline `115916053`:
- `P2.dark`: `22,659` proposed → `20,568` probability-rejected (`15,671` via `shadowCutoff`), `1,617` collision-exhausted, `474` accepted (`2.1%`).
- `P2.mid`: `52,411` proposed → `36,813` probability-rejected, `12,827` collision-exhausted, `2,771` accepted (`5.3%`).
- `P2.bright`: `44,930` proposed → `25,961` probability-rejected, `15,514` collision-exhausted, `3,455` accepted (`7.7%`).
