# NUMORA — Phase 12B-1: `characterSourceMode` Verification

## 1. Mode Semantics Enforced ([portraitGenerator.ts](file:///C:/TOOLS/NUMORA/src/engine/portrait/portraitGenerator.ts))

```ts
export function isToneAwareAssignmentEnabled(
  mode: GenerationConfig['characterSourceMode'],
): boolean {
  return mode !== 'custom' && mode !== 'words';
}
```

| `characterSourceMode` | Tone Assignment Enabled? | Behavior |
|---|---|---|
| `'custom'` | **No (`false`)** | Exact user reading sequence cycled verbatim; zero luminance reassignment |
| `'words'` | **No (`false`)** | Exact word sequence preserved (with existing `preserveWordSpaces` pause logic) |
| `'letters'` | **Yes (`true`)** | Tone-aware assignment with dark-background polarity |
| `'numbers'` | **Yes (`true`)** | Tone-aware assignment with dark-background polarity |
| `undefined` (legacy) | **Yes (`true`)** | Backward compatibility for callers omitting `characterSourceMode` |

To prevent Pass 4 sequence swaps/drops under strict rotated-rectangle SAT collision checking, sequence-preserving modes reserve the active pool's `sequenceMaxAspect` (clamped by `aMax`) during placement, then shrink each footprint in place to the exact reading-order character's aspect ratio in Pass 4.

## 2. Live Browser Verification (`115916053 @ HIGH`)

| Mode | Source | Before First 27 Emitted Chars | After First 27 Emitted Chars | Seq Match (B → A) | SAT Collisions |
|---|---|---|---|---:|---:|
| **`custom`** | `DIVYANSHU` | `AUAVSVSVSAVSVSVSAHHHHUAVAVS` | **`DIVYANSHUDIVYANSHUDIVYANSHU`** | 11.2% → **`100.0%`** | **0** |
| **`words`** | `NUMORA PORTRAIT LIGHT` | `OGOGOGRHUHGRHRUHUHGNOGNNOPT` | **`NUMORAPORTRAITLIGHTNUMORAPO`** | 7.2% → **`100.0%`** | **0** |
| **`letters`** | `A–Z` | `ODODBHRUKRBRGBGHUGRHGDOQDBG` | `MNMBENEEBEBEBMKFWRDRNRRDPNB` | 3.6% → 3.8% (tone-driven) | **0** |
| **`numbers`** | `0–9` | `423242353535353535356243434` | `434343434323232323234347433` | 10.0% → 10.2% (tone-driven) | **0** |

### Exact Character Balance (`DIVYANSHU`, `115916053 @ HIGH`, After)

| Char | Count | Share | Mean Source Lum |
|---|---:|---:|---:|
| `D` | 985 | 11.1% | 0.374 |
| `I` | 985 | 11.1% | 0.373 |
| `V` | 984 | 11.1% | 0.367 |
| `Y` | 984 | 11.1% | 0.372 |
| `A` | 984 | 11.1% | 0.379 |
| `N` | 984 | 11.1% | 0.379 |
| `S` | 984 | 11.1% | 0.369 |
| `H` | 984 | 11.1% | 0.376 |
| `U` | 984 | 11.1% | 0.371 |

Every character appears in exact cyclic reading order with virtually identical mean source luminance (`0.367–0.379`, Pearson `r = 0.003`).

## 3. Unit Test Coverage ([phase12b1GlyphToneAndMode.test.ts](file:///C:/TOOLS/NUMORA/tests/unit/phase12b1GlyphToneAndMode.test.ts))
- `DIVYANSHU` (`custom`) — exact sequence, byte-identical determinism, 0 SAT collisions.
- Short word (`HI`) — exact cycling, determinism, 0 SAT collisions.
- Repeated characters (`AABBAA`) — exact sequence, determinism, 0 SAT collisions.
- Mixed case (`AbCdEf`) — exact sequence, determinism, 0 SAT collisions.
- Digits and punctuation (`42!?`) — exact sequence, determinism, 0 SAT collisions.
- Words (`NUMORA LIGHT`, `preserveWordSpaces: true`) — exact non-space word order, 0 SAT collisions.
- Tone-aware modes (`letters`, `numbers`) — positive Pearson correlation `> 0.5`.
