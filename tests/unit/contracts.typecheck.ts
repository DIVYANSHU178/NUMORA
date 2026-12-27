import type { CharacterTarget, PortraitComposition } from '../../src/types/contracts';

/**
 * Compile-time immutability checks for Contract A (`PortraitComposition` & `CharacterTarget`).
 * Verified by `tsc --noEmit`; if any mutation were permitted, TypeScript would fail with TS2578
 * ("Unused '@ts-expect-error' directive"). This function is never invoked at runtime.
 */
export function assertContractAImmutability(
  composition: PortraitComposition,
  target: CharacterTarget,
): void {
  // @ts-expect-error PortraitComposition.generationId is readonly
  composition.generationId = 2;
  // @ts-expect-error PortraitComposition.seed is readonly
  composition.seed = 42;
  // @ts-expect-error PortraitComposition.aspectRatio is readonly
  composition.aspectRatio = 1.5;
  // @ts-expect-error PortraitComposition.widthNorm is readonly
  composition.widthNorm = 0.5;
  // @ts-expect-error PortraitComposition.heightNorm is readonly
  composition.heightNorm = 0.5;
  // @ts-expect-error PortraitComposition.uniqueGraphemes cannot be reassigned
  composition.uniqueGraphemes = ['A'];
  // @ts-expect-error PortraitComposition.uniqueGraphemes is a readonly array
  composition.uniqueGraphemes.push('A');
  // @ts-expect-error PortraitComposition.targets cannot be reassigned
  composition.targets = [target];
  // @ts-expect-error PortraitComposition.targets is a readonly array
  composition.targets.push(target);
  // @ts-expect-error PortraitComposition.targets elements cannot be overwritten by index
  composition.targets[0] = target;

  const firstTarget = composition.targets[0];
  if (firstTarget) {
    // @ts-expect-error Nested CharacterTarget inside PortraitComposition.targets is readonly
    firstTarget.targetX = 0.2;
  }

  // @ts-expect-error CharacterTarget.id is readonly
  target.id = 1;
  // @ts-expect-error CharacterTarget.char is readonly
  target.char = 'B';
  // @ts-expect-error CharacterTarget.glyphIndex is readonly
  target.glyphIndex = 1;
  // @ts-expect-error CharacterTarget.targetX is readonly
  target.targetX = 0.1;
  // @ts-expect-error CharacterTarget.targetY is readonly
  target.targetY = 0.1;
  // @ts-expect-error CharacterTarget.colorR is readonly
  target.colorR = 0.5;
  // @ts-expect-error CharacterTarget.colorG is readonly
  target.colorG = 0.5;
  // @ts-expect-error CharacterTarget.colorB is readonly
  target.colorB = 0.5;
  // @ts-expect-error CharacterTarget.targetAlpha is readonly
  target.targetAlpha = 0.5;
  // @ts-expect-error CharacterTarget.targetSize is readonly
  target.targetSize = 0.02;
  // @ts-expect-error CharacterTarget.targetRotation is readonly
  target.targetRotation = 0.2;
  // @ts-expect-error CharacterTarget.priority is readonly
  target.priority = 1;
}
