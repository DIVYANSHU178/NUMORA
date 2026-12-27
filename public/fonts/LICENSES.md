# Self-Hosted Typography Assets — Provenance & Licensing

All typography files under `public/fonts/` are bundled locally inside NUMORA and served over same-origin static assets with zero runtime external requests.

| Preset ID         | Display Family                           | Upstream Package & Version               | License     | Bundled Subsets & Weights                                   | License File                           |
| ----------------- | ---------------------------------------- | ---------------------------------------- | ----------- | ----------------------------------------------------------- | -------------------------------------- |
| `system-ui`       | `Numora Inter` (Inter)                   | `@fontsource/inter@5.3.2`                | SIL OFL-1.1 | `latin`, `latin-ext`, `cyrillic`, `greek` · `400, 600, 700` | `LICENSE-INTER-OFL.txt`                |
| `editorial-serif` | `Numora Lora` (Lora)                     | `@fontsource/lora@5.3.1`                 | SIL OFL-1.1 | `latin`, `latin-ext`, `cyrillic` · `400, 600, 700`          | `LICENSE-LORA-OFL.txt`                 |
| `studio-mono`     | `Numora JetBrains Mono` (JetBrains Mono) | `@fontsource/jetbrains-mono@5.3.1`       | SIL OFL-1.1 | `latin`, `latin-ext`, `cyrillic`, `greek` · `400, 600, 700` | `LICENSE-JETBRAINS-MONO-OFL.txt`       |
| `bold-grotesk`    | `Numora Space Grotesk` (Space Grotesk)   | `@fontsource/space-grotesk@5.3.1`        | SIL OFL-1.1 | `latin`, `latin-ext` · `400, 600, 700`                      | `LICENSE-SPACE-GROTESK-OFL.txt`        |
| `devanagari-sans` | `Numora Noto Sans Devanagari`            | `@fontsource/noto-sans-devanagari@5.3.2` | SIL OFL-1.1 | `devanagari`, `latin`, `latin-ext` · `400, 600, 700`        | `LICENSE-NOTO-SANS-DEVANAGARI-OFL.txt` |
| `arabic-sans`     | `Numora Noto Sans Arabic`                | `@fontsource/noto-sans-arabic@5.3.1`     | SIL OFL-1.1 | `arabic`, `latin`, `latin-ext` · `400, 600, 700`            | `LICENSE-NOTO-SANS-ARABIC-OFL.txt`     |

Notes:

- Color emoji glyphs rely on platform system emoji rasterization where installed (`GlyphRasterRuntime` luminance mask fallback).
- Scripts not covered by the bundled font subsets (for example CJK unless provided by OS fallback) are detected cleanly via `.notdef` / zero-ink probing and omitted with explicit UI notice rather than silently substituted.
