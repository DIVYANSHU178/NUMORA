export interface CuratedDemoPortrait {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly fileName: string;
  readonly assetUrl: string;
  readonly mimeType: 'image/webp';
}

/**
 * Curated local-only synthetic studio portraits bundled under `public/samples/`.
 * Every sample passes through the same local File validation, EXIF-safe decode,
 * crop, and Web Worker analysis pipeline as user-uploaded photographs.
 */
export const CURATED_DEMO_PORTRAITS: readonly CuratedDemoPortrait[] = [
  {
    id: 'classic-studio',
    label: 'Classic Studio',
    subtitle: 'Balanced neutral',
    fileName: 'classic-studio.webp',
    assetUrl: '/samples/classic-studio.webp',
    mimeType: 'image/webp',
  },
  {
    id: 'dramatic-lighting',
    label: 'Dramatic Lighting',
    subtitle: 'Low-key rim',
    fileName: 'dramatic-lighting.webp',
    assetUrl: '/samples/dramatic-lighting.webp',
    mimeType: 'image/webp',
  },
  {
    id: 'natural-portrait',
    label: 'Natural Portrait',
    subtitle: 'Soft daylight',
    fileName: 'natural-portrait.webp',
    assetUrl: '/samples/natural-portrait.webp',
    mimeType: 'image/webp',
  },
  {
    id: 'artistic-colour',
    label: 'Artistic Colour',
    subtitle: 'Dual-tone gels',
    fileName: 'artistic-colour.webp',
    assetUrl: '/samples/artistic-colour.webp',
    mimeType: 'image/webp',
  },
] as const;
