import {
  WORKER_TRANSFER_BYTES_PER_TARGET,
  WORKER_TRANSFER_FLOATS_PER_TARGET,
  WORKER_TRANSFER_OFFSETS,
  type CharacterTarget,
  type GlyphPriority,
  type PortraitComposition,
} from '../../types/contracts';

export interface ContractBRawTarget {
  readonly targetX: number;
  readonly targetY: number;
  readonly colorR: number;
  readonly colorG: number;
  readonly colorB: number;
  readonly targetAlpha: number;
  readonly targetSize: number;
  readonly targetRotation: number;
  readonly glyphIndex: number;
  readonly priority: GlyphPriority;
}

export function isValidGlyphPriority(value: number): value is GlyphPriority {
  return value === 0 || value === 1 || value === 2;
}

/**
 * Writes a single validated target into Contract B Float32Array at the canonical 10-float stride.
 */
export function writeContractBTarget(
  buffer: Float32Array,
  index: number,
  target: ContractBRawTarget,
  uniqueGraphemeCount: number,
): void {
  const base = index * WORKER_TRANSFER_FLOATS_PER_TARGET;
  if (
    !Number.isFinite(target.targetX) ||
    !Number.isFinite(target.targetY) ||
    !Number.isFinite(target.colorR) ||
    !Number.isFinite(target.colorG) ||
    !Number.isFinite(target.colorB) ||
    !Number.isFinite(target.targetAlpha) ||
    !Number.isFinite(target.targetSize) ||
    !Number.isFinite(target.targetRotation) ||
    target.targetSize <= 0
  ) {
    throw new Error(
      `Invalid non-finite or non-positive Contract B target metrics at index ${index}.`,
    );
  }

  if (
    !Number.isInteger(target.glyphIndex) ||
    target.glyphIndex < 0 ||
    target.glyphIndex >= uniqueGraphemeCount
  ) {
    throw new Error(
      `Invalid glyphIndex ${target.glyphIndex} for uniqueGraphemeCount=${uniqueGraphemeCount} at index ${index}.`,
    );
  }

  if (!isValidGlyphPriority(target.priority)) {
    throw new Error(`Invalid priority ${String(target.priority)} at index ${index}.`);
  }

  buffer[base + WORKER_TRANSFER_OFFSETS.targetX] = target.targetX;
  buffer[base + WORKER_TRANSFER_OFFSETS.targetY] = target.targetY;
  buffer[base + WORKER_TRANSFER_OFFSETS.colorR] = target.colorR;
  buffer[base + WORKER_TRANSFER_OFFSETS.colorG] = target.colorG;
  buffer[base + WORKER_TRANSFER_OFFSETS.colorB] = target.colorB;
  buffer[base + WORKER_TRANSFER_OFFSETS.alpha] = target.targetAlpha;
  buffer[base + WORKER_TRANSFER_OFFSETS.size] = target.targetSize;
  buffer[base + WORKER_TRANSFER_OFFSETS.rotation] = target.targetRotation;
  buffer[base + WORKER_TRANSFER_OFFSETS.glyphIndex] = target.glyphIndex;
  buffer[base + WORKER_TRANSFER_OFFSETS.priority] = target.priority;
}

/**
 * Encodes raw targets into a transferable ArrayBuffer conforming strictly to Contract B.
 */
export function packContractBBuffer(
  targets: readonly ContractBRawTarget[],
  uniqueGraphemeCount: number,
): ArrayBuffer {
  const view = new Float32Array(targets.length * WORKER_TRANSFER_FLOATS_PER_TARGET);
  for (let i = 0; i < targets.length; i += 1) {
    writeContractBTarget(view, i, targets[i]!, uniqueGraphemeCount);
  }
  return view.buffer;
}

/**
 * Strictly validates a received Contract B ArrayBuffer before main-thread decoding.
 */
export function validateContractBBuffer(
  buffer: ArrayBuffer,
  targetCount: number,
  uniqueGraphemeCount: number,
  widthNorm: number,
  heightNorm: number,
): void {
  if (!Number.isInteger(targetCount) || targetCount < 0) {
    throw new Error(`Invalid Contract B targetCount: ${String(targetCount)}.`);
  }
  const expectedBytes = targetCount * WORKER_TRANSFER_BYTES_PER_TARGET;
  if (buffer.byteLength !== expectedBytes) {
    throw new Error(
      `Contract B byteLength mismatch: expected ${expectedBytes} bytes, received ${buffer.byteLength}.`,
    );
  }
  if (
    !Number.isFinite(widthNorm) ||
    !Number.isFinite(heightNorm) ||
    widthNorm <= 0 ||
    heightNorm <= 0
  ) {
    throw new Error(`Invalid canonical bounds ${String(widthNorm)} x ${String(heightNorm)}.`);
  }
  if (targetCount > 0 && (!Number.isInteger(uniqueGraphemeCount) || uniqueGraphemeCount <= 0)) {
    throw new Error(`Contract B has ${targetCount} targets but zero unique graphemes.`);
  }

  const view = new Float32Array(buffer);
  const halfW = widthNorm * 0.5 + 1e-5;
  const halfH = heightNorm * 0.5 + 1e-5;

  for (let i = 0; i < targetCount; i += 1) {
    const base = i * WORKER_TRANSFER_FLOATS_PER_TARGET;
    const x = view[base + WORKER_TRANSFER_OFFSETS.targetX]!;
    const y = view[base + WORKER_TRANSFER_OFFSETS.targetY]!;
    const r = view[base + WORKER_TRANSFER_OFFSETS.colorR]!;
    const g = view[base + WORKER_TRANSFER_OFFSETS.colorG]!;
    const b = view[base + WORKER_TRANSFER_OFFSETS.colorB]!;
    const a = view[base + WORKER_TRANSFER_OFFSETS.alpha]!;
    const size = view[base + WORKER_TRANSFER_OFFSETS.size]!;
    const rot = view[base + WORKER_TRANSFER_OFFSETS.rotation]!;
    const gIdx = view[base + WORKER_TRANSFER_OFFSETS.glyphIndex]!;
    const prio = view[base + WORKER_TRANSFER_OFFSETS.priority]!;

    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(r) ||
      !Number.isFinite(g) ||
      !Number.isFinite(b) ||
      !Number.isFinite(a) ||
      !Number.isFinite(size) ||
      !Number.isFinite(rot)
    ) {
      throw new Error(`Non-finite Float32 slot detected in Contract B at target index ${i}.`);
    }

    if (Math.abs(x) > halfW || Math.abs(y) > halfH) {
      throw new Error(
        `Out-of-bounds target coordinate (${x}, ${y}) at index ${i} for bounds ±(${halfW}, ${halfH}).`,
      );
    }

    if (r < 0 || r > 1 || g < 0 || g > 1 || b < 0 || b > 1 || a < 0 || a > 1) {
      throw new Error(`Out-of-range normalized color/alpha in Contract B at index ${i}.`);
    }

    if (size <= 0) {
      throw new Error(`Non-positive targetSize ${size} in Contract B at index ${i}.`);
    }

    if (!Number.isInteger(gIdx) || gIdx < 0 || gIdx >= uniqueGraphemeCount) {
      throw new Error(`Invalid glyphIndex ${gIdx} in Contract B at index ${i}.`);
    }

    if (!isValidGlyphPriority(prio)) {
      throw new Error(`Invalid priority ${prio} in Contract B at index ${i}.`);
    }
  }
}

/**
 * Decodes and validates a Contract B ArrayBuffer into an immutable Contract A PortraitComposition.
 */
export function decodeContractBToComposition(params: {
  readonly generationId: number;
  readonly seed: number;
  readonly aspectRatio: number;
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly uniqueGraphemes: readonly string[];
  readonly targetCount: number;
  readonly packedTargetsBuffer: ArrayBuffer;
}): PortraitComposition {
  validateContractBBuffer(
    params.packedTargetsBuffer,
    params.targetCount,
    params.uniqueGraphemes.length,
    params.widthNorm,
    params.heightNorm,
  );

  const view = new Float32Array(params.packedTargetsBuffer);
  const targets: CharacterTarget[] = new Array(params.targetCount);

  for (let i = 0; i < params.targetCount; i += 1) {
    const base = i * WORKER_TRANSFER_FLOATS_PER_TARGET;
    const glyphIndex = view[base + WORKER_TRANSFER_OFFSETS.glyphIndex]!;
    const priority = view[base + WORKER_TRANSFER_OFFSETS.priority]! as GlyphPriority;
    const char = params.uniqueGraphemes[glyphIndex]!;

    targets[i] = {
      id: i,
      char,
      glyphIndex,
      targetX: view[base + WORKER_TRANSFER_OFFSETS.targetX]!,
      targetY: view[base + WORKER_TRANSFER_OFFSETS.targetY]!,
      colorR: view[base + WORKER_TRANSFER_OFFSETS.colorR]!,
      colorG: view[base + WORKER_TRANSFER_OFFSETS.colorG]!,
      colorB: view[base + WORKER_TRANSFER_OFFSETS.colorB]!,
      targetAlpha: view[base + WORKER_TRANSFER_OFFSETS.alpha]!,
      targetSize: view[base + WORKER_TRANSFER_OFFSETS.size]!,
      targetRotation: view[base + WORKER_TRANSFER_OFFSETS.rotation]!,
      priority,
    };
  }

  return {
    generationId: params.generationId,
    seed: params.seed,
    aspectRatio: params.aspectRatio,
    widthNorm: params.widthNorm,
    heightNorm: params.heightNorm,
    uniqueGraphemes: [...params.uniqueGraphemes],
    targets,
  };
}
