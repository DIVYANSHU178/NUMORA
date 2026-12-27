import { describe, expect, it } from 'vitest';
import { ParticleAnimationController } from '../../src/engine/animation/particleAnimationController';
import { createManualAnimationScheduler } from '../../src/engine/animation/animationScheduler';
import type { GlyphAtlas, PortraitComposition } from '../../src/types/contracts';

const atlas: GlyphAtlas = {
  fontFamily: 'sans-serif',
  fontWeight: 600,
  textureWidth: 1,
  textureHeight: 1,
  cellSizePx: 1,
  gutterPx: 0,
  maxMipLevel: 0,
  maxGlyphAspectRatio: 1,
  entries: new Map(),
  indexedEntries: [],
};

const composition: PortraitComposition = {
  generationId: 1,
  seed: 1,
  aspectRatio: 1,
  widthNorm: 1,
  heightNorm: 1,
  uniqueGraphemes: [],
  targets: [],
};

describe('P6-F011 pause() on COMPLETED', () => {
  it('does not set PAUSE intent; COMPLETED keeps STOP', () => {
    const controller = new ParticleAnimationController({
      scheduler: createManualAnimationScheduler(),
    });
    controller.initialize({
      composition,
      atlas,
      qualityTier: 'MEDIUM',
      viewport: { cssWidthPx: 100, cssHeightPx: 100 },
      startAtEnd: true,
    });
    expect(controller.getState()).toBe('COMPLETED');
    expect(controller.getTelemetry().userPlaybackIntent).toBe('STOP');
    controller.pause();
    expect(controller.getState()).toBe('COMPLETED');
    expect(controller.getTelemetry().userPlaybackIntent).toBe('STOP');
    controller.dispose();
  });
});
