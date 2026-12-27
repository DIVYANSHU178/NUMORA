# Phase 12B-8 Integration Analysis

## Coordinate System & Orientation Alignment

- All uploaded images are decoded via `createImageBitmap(blob, { imageOrientation: 'from-image' })`, guaranteeing EXIF-rotated upright pixels (validated on `IMG_20260915_115916053_HDR.jpg`, stored sideways in JPEG and decoded upright `3072×4096`).
- Inside `analysisRunner.ts`, `DETECT_FACES` invokes the exact same `extractCroppedRgbaFromBitmap(imageBitmap, crop, targetMaxEdge, { closeBitmap: false })` helper used by `ANALYZE_AND_GENERATE`, ensuring pixel-exact alignment with the active `CropRect` and upright portrait coordinate system.
- Owned `ImageBitmap` instances are closed **exactly once** in a `finally` block (matching P6-F003 ownership guarantees).

## Strict Separation from Manual Focus Regions

- `GenerationConfig` gains two optional fields (`src/types/contracts.ts`):
  - `detectedFaces?: readonly DetectedFace[] | undefined`
  - `faceAwareEnabled?: boolean | undefined`
- `StudioState` stores `faceDetection: StudioFaceDetectionState` separately from `config.focusRegions`.
- Inside `solvePortraitTargets()` (`src/engine/portrait/portraitGenerator.ts`):
  - `manualFocusField = buildFocusRegionWeightField(width, height, config.focusRegions)`
  - `autoFaceField = config.faceAwareEnabled === false ? null : buildFocusRegionWeightField(width, height, faceDetectionsToFocusRegions(config.detectedFaces))`
  - If both are non-null, they merge cellwise via **`Math.max(manual[i], auto[i])`**.
- **Guarantees:**
  1. Manual focus regions are **never** overwritten, modified, or evicted (even when all `MAX_FOCUS_REGIONS = 8` manual slots are full).
  2. When `detectedFaces` is empty/undefined or `faceAwareEnabled === false`, `autoFaceField` is `null`, yielding **bit-exact identical Contract B buffers** vs baseline.
  3. Multiple faces map to equal confidence-tiered priorities (`>= 0.50 → 'high'`, `>= 0.25 → 'medium'`, `< 0.25 → 'low'`) and combine via `max` so no face multiplies/stacks boost uncontrollably or starves another face.
  4. `faceDetectionsToFocusRegions()` pads each face bounding box slightly (`1.12×` horizontal, `1.22×` vertical, clamped to `[FOCUS_REGION_MIN_RADIUS, FOCUS_REGION_MAX_RADIUS]`) without fabricating anatomical eye/nose/mouth coordinates.

## Worker Execution, Cancellation & Stale-State Invalidation

- `analysis.worker.ts` / `analysisRunner.ts` execute `DETECT_FACES` off the main thread with cooperative `AbortController` cancellation (`CANCEL_FACE_DETECTION`).
- `generationCoordinator.ts` gates responses via monotonic `requestId` so superseded results never overwrite newer detections.
- `studioReducer.ts` automatically clears `faceDetection` and `config.detectedFaces` / `config.faceAwareEnabled` on:
  - `SET_IMAGE_SOURCE`
  - `REMOVE_IMAGE_SOURCE`
  - `APPLY_IMAGE_CROP`
  - `RESET_STUDIO_DEFAULTS`
- Changing detection state or toggling `SET_FACE_AWARE_ENABLED` when faces exist creates a new `config` object, triggering the existing `staleSinceEdit: true` ("Regenerate Portrait") flow cleanly.

## UI & Export Isolation

- [`FaceDetectionPanel.tsx`](file:///C:/TOOLS/NUMORA/src/components/upload/FaceDetectionPanel.tsx) exposes **Detect Faces**, **Cancel** (while running), **Clear**, explicit status badges (`Not Run`, `Detecting…`, `N Face(s)`, `No Faces`, `Unavailable`, `Failed`, `Cancelled`), **Face Prioritization** toggle, per-face confidence readout, and inference timing.
- [`FocusRegionPanel.tsx`](file:///C:/TOOLS/NUMORA/src/components/upload/FocusRegionPanel.tsx) renders detected faces as **non-interactive (`pointer-events-none`) emerald solid rounded rectangles (`F1`, `F2`, …)** directly over `CroppedImageSurface`, visually distinct from manual **dashed purple/amber/blue circles/ellipses**.
- Export pipelines (`PNG`/`JPEG`/`SVG`/`WebM`/`MP4`/`GIF`) render exclusively from Contract B / WebGL2 / Canvas2D and are untouched, guaranteeing **zero** detection overlays ever appear in exported portraits.
