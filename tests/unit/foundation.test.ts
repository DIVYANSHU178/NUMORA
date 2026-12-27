import { describe, expect, it } from 'vitest';
import {
  CANONICAL_ANIMATION_DURATION_MS,
  CANONICAL_STAGE_BOUNDARIES_MS,
  DEFAULT_SPACING_FACTOR,
  GPU_BASE_VERTEX_ATTRIBUTE_COUNT,
  GPU_INSTANCED_ATTRIBUTE_COUNT,
  GPU_INSTANCE_ATTRIBUTES,
  GPU_INSTANCE_ATTRIBUTE_COUNT,
  GPU_INSTANCE_BYTES_PER_INSTANCE,
  GPU_INSTANCE_FLOATS_PER_INSTANCE,
  MIN_SPACING_FACTOR,
  QUALITY_TIERS,
  QUALITY_TIER_PROFILES,
  WORKER_TRANSFER_BYTES_PER_TARGET,
  WORKER_TRANSFER_FLOATS_PER_TARGET,
} from '../../src/types/contracts';

describe('NUMORA Phase 1 Canonical Foundation Contracts', () => {
  it('defines Contract B worker transfer stride as 10 float32 values / 40 bytes', () => {
    expect(WORKER_TRANSFER_FLOATS_PER_TARGET).toBe(10);
    expect(WORKER_TRANSFER_BYTES_PER_TARGET).toBe(40);
    expect(WORKER_TRANSFER_BYTES_PER_TARGET).toBe(WORKER_TRANSFER_FLOATS_PER_TARGET * 4);
  });

  it('defines Contract C GPU instance stride as 24 float32 values / 96 bytes', () => {
    expect(GPU_INSTANCE_FLOATS_PER_INSTANCE).toBe(24);
    expect(GPU_INSTANCE_BYTES_PER_INSTANCE).toBe(96);
    expect(GPU_INSTANCE_BYTES_PER_INSTANCE).toBe(GPU_INSTANCE_FLOATS_PER_INSTANCE * 4);

    const floatSum = GPU_INSTANCE_ATTRIBUTES.reduce((acc, attr) => acc + attr.floatCount, 0);
    const byteSum = GPU_INSTANCE_ATTRIBUTES.reduce((acc, attr) => acc + attr.byteSize, 0);
    expect(floatSum).toBe(GPU_INSTANCE_FLOATS_PER_INSTANCE);
    expect(byteSum).toBe(GPU_INSTANCE_BYTES_PER_INSTANCE);
  });

  it('defines 9 total GPU vertex attributes (1 base quad + 8 instanced)', () => {
    expect(GPU_BASE_VERTEX_ATTRIBUTE_COUNT).toBe(1);
    expect(GPU_INSTANCED_ATTRIBUTE_COUNT).toBe(8);
    expect(GPU_INSTANCE_ATTRIBUTE_COUNT).toBe(9);
    expect(GPU_INSTANCE_ATTRIBUTES).toHaveLength(GPU_INSTANCED_ATTRIBUTE_COUNT);
    expect(GPU_BASE_VERTEX_ATTRIBUTE_COUNT + GPU_INSTANCE_ATTRIBUTES.length).toBe(
      GPU_INSTANCE_ATTRIBUTE_COUNT,
    );
  });

  it('defines all four canonical quality tiers (LOW, MEDIUM, HIGH, ULTRA)', () => {
    expect(QUALITY_TIERS).toEqual(['LOW', 'MEDIUM', 'HIGH', 'ULTRA']);
    for (const tier of QUALITY_TIERS) {
      expect(QUALITY_TIER_PROFILES[tier].tier).toBe(tier);
      expect(QUALITY_TIER_PROFILES[tier].maxParticles).toBeGreaterThan(0);
    }
  });

  it('defines canonical animation duration as 6500ms with Stage 7 at 5750ms..6500ms', () => {
    expect(CANONICAL_ANIMATION_DURATION_MS).toBe(6500);
    expect(CANONICAL_STAGE_BOUNDARIES_MS.FINISHING_EFFECT_START).toBe(5750);
    expect(CANONICAL_STAGE_BOUNDARIES_MS.COMPLETED).toBe(6500);
  });

  it('enforces strict geometric non-overlap spacing default >= 1.0', () => {
    expect(MIN_SPACING_FACTOR).toBeGreaterThanOrEqual(1.0);
    expect(DEFAULT_SPACING_FACTOR).toBeGreaterThanOrEqual(1.0);
  });
});
