# Phase 12B-4 — SHA-256 Integrity Report

Compared against baseline snapshot `data/integrity-before.json` (**240 files**).

| Status | Count |
| --- | ---: |
| Baseline files | 240 |
| Unchanged (exact SHA-256 match) | 238 |
| Modified | 2 |
| Missing | 0 |
| Added | 2 |

## Modified Files

| Path | Before SHA-256 | After SHA-256 |
| --- | --- | --- |
| `src/engine/renderer/canvas2dFallbackRenderer.ts` | `82d0b68b0951736ccb3f78de266a518f303ee8e794719cc7c45dce9ebac6108d` | `a307d5afed97fd8fb3adf0230f6f5c5b04dfb2cc2db0924594dbe65bbeba4fd0` |
| `src/engine/renderer/shaders.ts` | `181cbe050bd62a3f291d5b22324734823a6fa786868be2e56a05ca5385857a56` | `7d3b8b3d4ff3c57529c96003b112dc8c65c4cd114d0d6ec46cc7863359ae2e23` |

## Added Files

| Path | SHA-256 |
| --- | --- |
| `src/engine/renderer/darkGlyphVisibility.ts` | `a9a5228bea9e242ab0a51478c3af8b84bad4fb9a58e972c864a230c529f966d0` |
| `tests/unit/phase12b4DarkGlyphVisibility.test.ts` | `24d158b5771d8f09928ed33ef4c7ecff6d80a6e6fb7d318658fd57f6ea111f37` |
