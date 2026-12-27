import {
  GPU_INSTANCE_ATTRIBUTES,
  GPU_INSTANCE_ATTRIBUTE_COUNT,
  GPU_INSTANCE_BYTES_PER_INSTANCE,
  GPU_INSTANCE_FLOATS_PER_INSTANCE,
  type CharacterTarget,
  type GPUInstanceBufferMetadata,
  type GlyphAtlas,
  type GlyphUVEntry,
  type PortraitComposition,
} from '../../types/contracts';
import type { ParticleTrajectoryParams } from '../animation/animationTypes';
import { RendererError } from './rendererTypes';

export interface BuiltContractCBuffer {
  readonly data: Float32Array;
  readonly metadata: GPUInstanceBufferMetadata;
  readonly maxGlyphSizeNorm: number;
  readonly retainedTargets: readonly CharacterTarget[];
  readonly retainedIndices: readonly number[];
  readonly omittedTargetCount: number;
}

export interface BuildContractCOptions {
  readonly omittedGraphemes?: readonly string[] | undefined;
  readonly trajectories?: readonly ParticleTrajectoryParams[] | undefined;
}

function lookupGlyphEntry(
  atlas: GlyphAtlas,
  char: string,
  glyphIndex: number,
): GlyphUVEntry | null {
  const byChar = atlas.entries.get(char);
  if (byChar) {
    return byChar;
  }
  const byIndex = atlas.indexedEntries[glyphIndex];
  if (byIndex && byIndex.char === char) {
    return byIndex;
  }
  return null;
}

/**
 * Builds the frozen 96-byte (24 float32) per-instance GPUInstanceBuffer (Contract C)
 * from a completed PortraitComposition (Contract A) and single-page GlyphAtlas.
 * Phase 4 renders static completed portraits (`spawn = control = target`, `scale = 1`, `timing = 0,0`).
 * Explicitly omitted overflow graphemes from single-page atlas capping are filtered safely so Contract C
 * never references missing UVs, while unknown unmapped glyphs throw INVALID_ATLAS.
 */
export function buildContractCBuffer(
  composition: PortraitComposition,
  atlas: GlyphAtlas,
  options?: BuildContractCOptions,
): BuiltContractCBuffer {
  const omittedSet =
    options?.omittedGraphemes && options.omittedGraphemes.length > 0
      ? new Set(options.omittedGraphemes)
      : null;

  const retainedTargets: CharacterTarget[] = [];
  const retainedIndices: number[] = [];
  const resolvedEntries: GlyphUVEntry[] = [];
  let omittedTargetCount = 0;

  for (let i = 0; i < composition.targets.length; i += 1) {
    const target = composition.targets[i]!;
    const uv = lookupGlyphEntry(atlas, target.char, target.glyphIndex);
    if (!uv) {
      if (omittedSet?.has(target.char)) {
        omittedTargetCount += 1;
        continue;
      }
      throw new RendererError(
        'INVALID_ATLAS',
        `Glyph "${target.char}" (index ${target.glyphIndex}) was missing from the compiled GlyphAtlas.`,
        {
          char: target.char,
          glyphIndex: target.glyphIndex,
          atlasSize: atlas.indexedEntries.length,
        },
      );
    }

    if (
      !Number.isFinite(target.targetX) ||
      !Number.isFinite(target.targetY) ||
      !Number.isFinite(target.targetSize) ||
      target.targetSize <= 0 ||
      !Number.isFinite(target.targetRotation) ||
      !Number.isFinite(target.colorR) ||
      !Number.isFinite(target.colorG) ||
      !Number.isFinite(target.colorB) ||
      !Number.isFinite(target.targetAlpha)
    ) {
      throw new RendererError(
        'INVALID_CONTRACT_C_BUFFER',
        `Target at index ${i} contains non-finite or non-positive geometry/color values.`,
        { index: i },
      );
    }

    retainedTargets.push(target);
    retainedIndices.push(i);
    resolvedEntries.push(uv);
  }

  const trajectories = options?.trajectories;
  const instanceCount = retainedTargets.length;
  const data = new Float32Array(instanceCount * GPU_INSTANCE_FLOATS_PER_INSTANCE);
  let maxGlyphSizeNorm = 0;

  for (let i = 0; i < instanceCount; i += 1) {
    const target = retainedTargets[i]!;
    const sourceIndex = retainedIndices[i]!;
    const uv = resolvedEntries[i]!;
    const traj =
      trajectories && sourceIndex < trajectories.length ? trajectories[sourceIndex] : undefined;

    if (target.targetSize > maxGlyphSizeNorm) {
      maxGlyphSizeNorm = target.targetSize;
    }

    const base = i * GPU_INSTANCE_FLOATS_PER_INSTANCE;

    // loc 1: aSpawnPos (vec2, floatOffset 0)
    data[base + 0] = traj ? traj.spawnX : target.targetX;
    data[base + 1] = traj ? traj.spawnY : target.targetY;

    // loc 2: aControlPos (vec2, floatOffset 2)
    data[base + 2] = traj ? traj.controlX : target.targetX;
    data[base + 3] = traj ? traj.controlY : target.targetY;

    // loc 3: aTargetPos (vec2, floatOffset 4)
    data[base + 4] = target.targetX;
    data[base + 5] = target.targetY;

    // loc 4: aGlyphUV (vec4, floatOffset 6)
    data[base + 6] = uv.u0;
    data[base + 7] = uv.v0;
    data[base + 8] = uv.u1;
    data[base + 9] = uv.v1;

    // loc 5: aTransformParams (vec4: startRot, targetRot, scale, targetSize, floatOffset 10)
    data[base + 10] = traj ? traj.spawnRotation : target.targetRotation;
    data[base + 11] = target.targetRotation;
    data[base + 12] = traj ? traj.spawnScale : 1.0;
    data[base + 13] = target.targetSize;

    // loc 6: aTargetColor (vec4: r, g, b, alpha, floatOffset 14)
    data[base + 14] = target.colorR;
    data[base + 15] = target.colorG;
    data[base + 16] = target.colorB;
    data[base + 17] = target.targetAlpha;

    // loc 7: aSpawnTintAndAspect (vec4: r, g, b, aspectRatio, floatOffset 18)
    data[base + 18] = traj ? traj.spawnTintR : target.colorR;
    data[base + 19] = traj ? traj.spawnTintG : target.colorG;
    data[base + 20] = traj ? traj.spawnTintB : target.colorB;
    data[base + 21] = uv.aspectRatio;

    // loc 8: aTiming (vec2: startMs, durationMs, floatOffset 22)
    data[base + 22] = traj ? traj.startTimeMs : 0;
    data[base + 23] = traj ? traj.durationMs : 0;
  }

  return {
    data,
    metadata: {
      instanceCount,
      floatsPerInstance: GPU_INSTANCE_FLOATS_PER_INSTANCE,
      bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
      attributeCount: GPU_INSTANCE_ATTRIBUTE_COUNT,
      byteLength: data.byteLength,
    },
    maxGlyphSizeNorm: maxGlyphSizeNorm > 0 ? maxGlyphSizeNorm : 0.026,
    retainedTargets,
    retainedIndices,
    omittedTargetCount,
  };
}

/**
 * Updates animation trajectory attributes in an existing Contract C buffer in place
 * (used when container resize alters off-viewport spawn geometry without rebuilding the atlas).
 */
export function applyContractCTrajectories(
  contractC: BuiltContractCBuffer,
  trajectories: readonly ParticleTrajectoryParams[],
): void {
  const { data, retainedIndices, retainedTargets } = contractC;
  for (let i = 0; i < retainedTargets.length; i += 1) {
    const sourceIndex = retainedIndices[i] ?? i;
    const traj = sourceIndex < trajectories.length ? trajectories[sourceIndex] : undefined;
    if (!traj) {
      continue;
    }
    if (
      !Number.isFinite(traj.spawnX) ||
      !Number.isFinite(traj.spawnY) ||
      !Number.isFinite(traj.controlX) ||
      !Number.isFinite(traj.controlY) ||
      !Number.isFinite(traj.spawnRotation) ||
      !Number.isFinite(traj.spawnScale) ||
      !Number.isFinite(traj.startTimeMs) ||
      !Number.isFinite(traj.durationMs)
    ) {
      throw new RendererError(
        'INVALID_CONTRACT_C_BUFFER',
        `Trajectory at source index ${sourceIndex} contains non-finite values.`,
        { sourceIndex },
      );
    }

    const base = i * GPU_INSTANCE_FLOATS_PER_INSTANCE;
    data[base + 0] = traj.spawnX;
    data[base + 1] = traj.spawnY;
    data[base + 2] = traj.controlX;
    data[base + 3] = traj.controlY;
    data[base + 10] = traj.spawnRotation;
    data[base + 12] = traj.spawnScale;
    data[base + 18] = traj.spawnTintR;
    data[base + 19] = traj.spawnTintG;
    data[base + 20] = traj.spawnTintB;
    data[base + 22] = traj.startTimeMs;
    data[base + 23] = traj.durationMs;
  }
}

export function validateContractCBuffer(
  data: Float32Array,
  expectedInstanceCount: number,
): GPUInstanceBufferMetadata {
  if (!Number.isInteger(expectedInstanceCount) || expectedInstanceCount < 0) {
    throw new RendererError(
      'INVALID_CONTRACT_C_BUFFER',
      `Invalid expectedInstanceCount: ${expectedInstanceCount}.`,
    );
  }

  const expectedFloats = expectedInstanceCount * GPU_INSTANCE_FLOATS_PER_INSTANCE;
  if (data.length !== expectedFloats) {
    throw new RendererError(
      'INVALID_CONTRACT_C_BUFFER',
      `Contract C Float32Array length ${data.length} does not match expected ${expectedFloats} (${expectedInstanceCount} instances * ${GPU_INSTANCE_FLOATS_PER_INSTANCE} floats).`,
      { actualLength: data.length, expectedFloats, expectedInstanceCount },
    );
  }

  for (let i = 0; i < data.length; i += 1) {
    if (!Number.isFinite(data[i])) {
      throw new RendererError(
        'INVALID_CONTRACT_C_BUFFER',
        `Contract C buffer contains non-finite float at element index ${i}.`,
        { elementIndex: i },
      );
    }
  }

  for (let i = 0; i < expectedInstanceCount; i += 1) {
    const base = i * GPU_INSTANCE_FLOATS_PER_INSTANCE;
    const u0 = data[base + 6]!;
    const v0 = data[base + 7]!;
    const u1 = data[base + 8]!;
    const v1 = data[base + 9]!;
    const size = data[base + 13]!;
    const alpha = data[base + 17]!;
    const aspect = data[base + 21]!;
    if (
      u0 < 0 ||
      v0 < 0 ||
      u1 > 1 ||
      v1 > 1 ||
      u1 <= u0 ||
      v1 <= v0 ||
      size <= 0 ||
      alpha < 0 ||
      alpha > 1 ||
      aspect <= 0
    ) {
      throw new RendererError(
        'INVALID_CONTRACT_C_BUFFER',
        `Contract C instance ${i} failed geometry/UV/alpha range validation.`,
        { instanceIndex: i },
      );
    }
  }

  const totalBytesFromTable = GPU_INSTANCE_ATTRIBUTES.reduce((sum, attr) => sum + attr.byteSize, 0);
  if (totalBytesFromTable !== GPU_INSTANCE_BYTES_PER_INSTANCE) {
    throw new RendererError(
      'INVALID_CONTRACT_C_BUFFER',
      `Frozen GPU_INSTANCE_ATTRIBUTES byte sum (${totalBytesFromTable}) differs from stride (${GPU_INSTANCE_BYTES_PER_INSTANCE}).`,
    );
  }

  return {
    instanceCount: expectedInstanceCount,
    floatsPerInstance: GPU_INSTANCE_FLOATS_PER_INSTANCE,
    bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
    attributeCount: GPU_INSTANCE_ATTRIBUTE_COUNT,
    byteLength: data.byteLength,
  };
}

/**
 * Cooperative macro-task build of Contract C buffer so 30k-55k HIGH/ULTRA packing never exceeds 50ms.
 */
export async function buildContractCBufferCooperative(
  composition: PortraitComposition,
  atlas: GlyphAtlas,
  options?: BuildContractCOptions & {
    readonly signal?: AbortSignal | undefined;
    readonly chunkSize?: number | undefined;
  },
): Promise<BuiltContractCBuffer | null> {
  if (options?.signal?.aborted) {
    return null;
  }
  const targets = composition.targets;
  const chunkSize = Math.max(2000, options?.chunkSize ?? 8000);
  if (targets.length <= chunkSize) {
    return buildContractCBuffer(composition, atlas, options);
  }

  const omittedSet =
    options?.omittedGraphemes && options.omittedGraphemes.length > 0
      ? new Set(options.omittedGraphemes)
      : null;

  const retainedTargets: CharacterTarget[] = [];
  const retainedIndices: number[] = [];
  const resolvedEntries: GlyphUVEntry[] = [];
  let omittedTargetCount = 0;

  for (let start = 0; start < targets.length; start += chunkSize) {
    const end = Math.min(targets.length, start + chunkSize);
    for (let i = start; i < end; i += 1) {
      const target = targets[i]!;
      const uv = lookupGlyphEntry(atlas, target.char, target.glyphIndex);
      if (!uv) {
        if (omittedSet?.has(target.char)) {
          omittedTargetCount += 1;
          continue;
        }
        throw new RendererError(
          'INVALID_ATLAS',
          `Glyph "${target.char}" (index ${target.glyphIndex}) was missing from the compiled GlyphAtlas.`,
          {
            char: target.char,
            glyphIndex: target.glyphIndex,
            atlasSize: atlas.indexedEntries.length,
          },
        );
      }

      if (
        !Number.isFinite(target.targetX) ||
        !Number.isFinite(target.targetY) ||
        !Number.isFinite(target.targetSize) ||
        target.targetSize <= 0 ||
        !Number.isFinite(target.targetRotation) ||
        !Number.isFinite(target.colorR) ||
        !Number.isFinite(target.colorG) ||
        !Number.isFinite(target.colorB) ||
        !Number.isFinite(target.targetAlpha)
      ) {
        throw new RendererError(
          'INVALID_CONTRACT_C_BUFFER',
          `Target at index ${i} contains non-finite or non-positive geometry/color values.`,
          { index: i },
        );
      }

      retainedTargets.push(target);
      retainedIndices.push(i);
      resolvedEntries.push(uv);
    }

    if (end < targets.length) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      if (options?.signal?.aborted) {
        return null;
      }
    }
  }

  const trajectories = options?.trajectories;
  const instanceCount = retainedTargets.length;
  const data = new Float32Array(instanceCount * GPU_INSTANCE_FLOATS_PER_INSTANCE);
  let maxGlyphSizeNorm = 0;

  for (let start = 0; start < instanceCount; start += chunkSize) {
    const end = Math.min(instanceCount, start + chunkSize);
    for (let i = start; i < end; i += 1) {
      const target = retainedTargets[i]!;
      const sourceIndex = retainedIndices[i]!;
      const uv = resolvedEntries[i]!;
      const traj =
        trajectories && sourceIndex < trajectories.length ? trajectories[sourceIndex] : undefined;

      if (target.targetSize > maxGlyphSizeNorm) {
        maxGlyphSizeNorm = target.targetSize;
      }

      const base = i * GPU_INSTANCE_FLOATS_PER_INSTANCE;
      data[base + 0] = traj ? traj.spawnX : target.targetX;
      data[base + 1] = traj ? traj.spawnY : target.targetY;
      data[base + 2] = traj ? traj.controlX : target.targetX;
      data[base + 3] = traj ? traj.controlY : target.targetY;
      data[base + 4] = target.targetX;
      data[base + 5] = target.targetY;
      data[base + 6] = uv.u0;
      data[base + 7] = uv.v0;
      data[base + 8] = uv.u1;
      data[base + 9] = uv.v1;
      data[base + 10] = traj ? traj.spawnRotation : target.targetRotation;
      data[base + 11] = target.targetRotation;
      data[base + 12] = traj ? traj.spawnScale : 1.0;
      data[base + 13] = target.targetSize;
      data[base + 14] = target.colorR;
      data[base + 15] = target.colorG;
      data[base + 16] = target.colorB;
      data[base + 17] = target.targetAlpha;
      data[base + 18] = traj ? traj.spawnTintR : target.colorR;
      data[base + 19] = traj ? traj.spawnTintG : target.colorG;
      data[base + 20] = traj ? traj.spawnTintB : target.colorB;
      data[base + 21] = uv.aspectRatio;
      data[base + 22] = traj ? traj.startTimeMs : 0;
      data[base + 23] = traj ? traj.durationMs : 0;
    }

    if (end < instanceCount) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      if (options?.signal?.aborted) {
        return null;
      }
    }
  }

  return {
    data,
    metadata: {
      instanceCount,
      floatsPerInstance: GPU_INSTANCE_FLOATS_PER_INSTANCE,
      bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
      attributeCount: GPU_INSTANCE_ATTRIBUTE_COUNT,
      byteLength: data.byteLength,
    },
    maxGlyphSizeNorm: maxGlyphSizeNorm > 0 ? maxGlyphSizeNorm : 0.026,
    retainedTargets,
    retainedIndices,
    omittedTargetCount,
  };
}

/**
 * Cooperative macro-task validation of Contract C buffer across large particle counts.
 */
export async function validateContractCBufferCooperative(
  data: Float32Array,
  expectedInstanceCount: number,
  options?: { readonly signal?: AbortSignal | undefined; readonly chunkSize?: number | undefined },
): Promise<GPUInstanceBufferMetadata | null> {
  if (options?.signal?.aborted) {
    return null;
  }
  const chunkSize = Math.max(2000, options?.chunkSize ?? 8000);
  if (expectedInstanceCount <= chunkSize) {
    return validateContractCBuffer(data, expectedInstanceCount);
  }
  if (!Number.isInteger(expectedInstanceCount) || expectedInstanceCount < 0) {
    throw new RendererError(
      'INVALID_CONTRACT_C_BUFFER',
      `Invalid expectedInstanceCount: ${expectedInstanceCount}.`,
    );
  }
  const expectedFloats = expectedInstanceCount * GPU_INSTANCE_FLOATS_PER_INSTANCE;
  if (data.length !== expectedFloats) {
    throw new RendererError(
      'INVALID_CONTRACT_C_BUFFER',
      `Contract C Float32Array length ${data.length} does not match expected ${expectedFloats} (${expectedInstanceCount} instances * ${GPU_INSTANCE_FLOATS_PER_INSTANCE} floats).`,
      { actualLength: data.length, expectedFloats, expectedInstanceCount },
    );
  }

  for (let start = 0; start < expectedInstanceCount; start += chunkSize) {
    const end = Math.min(expectedInstanceCount, start + chunkSize);
    for (let i = start; i < end; i += 1) {
      const base = i * GPU_INSTANCE_FLOATS_PER_INSTANCE;
      for (let f = 0; f < GPU_INSTANCE_FLOATS_PER_INSTANCE; f += 1) {
        if (!Number.isFinite(data[base + f])) {
          throw new RendererError(
            'INVALID_CONTRACT_C_BUFFER',
            `Contract C buffer contains non-finite float at element index ${base + f}.`,
            { elementIndex: base + f },
          );
        }
      }
      const u0 = data[base + 6]!;
      const v0 = data[base + 7]!;
      const u1 = data[base + 8]!;
      const v1 = data[base + 9]!;
      const size = data[base + 13]!;
      const alpha = data[base + 17]!;
      const aspect = data[base + 21]!;
      if (
        u0 < 0 ||
        v0 < 0 ||
        u1 > 1 ||
        v1 > 1 ||
        u1 <= u0 ||
        v1 <= v0 ||
        size <= 0 ||
        alpha < 0 ||
        alpha > 1 ||
        aspect <= 0
      ) {
        throw new RendererError(
          'INVALID_CONTRACT_C_BUFFER',
          `Contract C instance ${i} failed geometry/UV/alpha range validation.`,
          { instanceIndex: i },
        );
      }
    }
    if (end < expectedInstanceCount) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      if (options?.signal?.aborted) {
        return null;
      }
    }
  }

  const totalBytesFromTable = GPU_INSTANCE_ATTRIBUTES.reduce((sum, attr) => sum + attr.byteSize, 0);
  if (totalBytesFromTable !== GPU_INSTANCE_BYTES_PER_INSTANCE) {
    throw new RendererError(
      'INVALID_CONTRACT_C_BUFFER',
      `Frozen GPU_INSTANCE_ATTRIBUTES byte sum (${totalBytesFromTable}) differs from stride (${GPU_INSTANCE_BYTES_PER_INSTANCE}).`,
    );
  }

  return {
    instanceCount: expectedInstanceCount,
    floatsPerInstance: GPU_INSTANCE_FLOATS_PER_INSTANCE,
    bytesPerInstance: GPU_INSTANCE_BYTES_PER_INSTANCE,
    attributeCount: GPU_INSTANCE_ATTRIBUTE_COUNT,
    byteLength: data.byteLength,
  };
}
