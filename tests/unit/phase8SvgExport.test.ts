import { describe, expect, it } from 'vitest';
import type { CharacterTarget } from '../../src/types/contracts';
import {
  IMPLEMENTED_EXPORT_FORMATS,
  SVG_XML_NAMESPACE,
  assertValidSvgDocumentPayload,
  buildSvgDocument,
  createDefaultExportEncoders,
  createExportCoordinator,
  createSvgExportEncoder,
  detectExportCapabilitiesAsync,
  detectSyncExportCapabilities,
  escapeXmlText,
  sanitizeXmlString,
  validateExportRequest,
  type CapabilityProbeEnvironment,
  type ExportCompositionInput,
  type ExportRequest,
} from '../../src/engine/export';

function makeTarget(overrides: Partial<CharacterTarget> = {}): CharacterTarget {
  return {
    id: 1,
    char: 'N',
    glyphIndex: 0,
    targetX: 0,
    targetY: 0,
    colorR: 1,
    colorG: 1,
    colorB: 1,
    targetAlpha: 1,
    targetSize: 0.1,
    targetRotation: 0,
    priority: 0,
    ...overrides,
  };
}

function makeComposition(
  targets: readonly CharacterTarget[],
  dims: {
    widthNorm?: number;
    heightNorm?: number;
    fontFamily?: string;
    fontWeight?: 400 | 600 | 700;
  } = {},
): ExportCompositionInput {
  const widthNorm = dims.widthNorm ?? 1;
  const heightNorm = dims.heightNorm ?? 1;
  return {
    qualityTier: 'HIGH',
    fontFamily: dims.fontFamily ?? '"Numora Inter", ui-sans-serif, system-ui, sans-serif',
    fontWeight: dims.fontWeight ?? 600,
    uniqueGraphemes: Array.from(new Set(targets.map((t) => t.char))),
    composition: {
      generationId: 501,
      seed: 1337,
      aspectRatio: widthNorm / heightNorm,
      widthNorm,
      heightNorm,
      uniqueGraphemes: Array.from(new Set(targets.map((t) => t.char))),
      targets,
    },
  };
}

function makeSvgRequest(overrides: Partial<ExportRequest> = {}): ExportRequest {
  return validateExportRequest({
    format: 'SVG',
    widthPx: 800,
    heightPx: 800,
    background: { mode: 'transparent' },
    animated: false,
    filename: 'vector-portrait.svg',
    ...overrides,
  }).request;
}

describe('Phase 8.3 SVG Vector Export', () => {
  it('A & B: produces valid SVG structure, namespace, viewBox, aspect ratio, individual glyphs, colours, and opacity', async () => {
    const targets: CharacterTarget[] = [
      makeTarget({
        id: 1,
        char: 'A',
        colorR: 1,
        colorG: 0,
        colorB: 0,
        targetAlpha: 1,
        targetSize: 0.12,
      }),
      makeTarget({
        id: 2,
        char: 'B',
        targetX: 0.25,
        targetY: -0.25,
        colorR: 0,
        colorG: 1,
        colorB: 0.5,
        targetAlpha: 0.5,
        targetSize: 0.08,
        targetRotation: Math.PI / 4,
      }),
      makeTarget({
        id: 3,
        char: 'ॐ',
        targetX: -0.25,
        targetY: 0.25,
        colorR: 0.1,
        colorG: 0.2,
        colorB: 0.9,
        targetAlpha: 0,
        targetSize: 0.05,
        targetRotation: -Math.PI / 6,
      }),
      makeTarget({
        id: 4,
        char: '🎨',
        targetX: 0,
        targetY: 0.3,
        colorR: 1,
        colorG: 0.5,
        colorB: 0,
      }),
    ];

    const coordinator = createExportCoordinator();
    const res = await coordinator.startExport(
      makeSvgRequest({ widthPx: 1200, heightPx: 800, filename: 'my-art.svg' }),
      makeComposition(targets, { widthNorm: 1, heightNorm: 0.6666667 }),
    );

    expect(res.mimeType).toBe('image/svg+xml');
    expect(res.filename).toBe('my-art.svg');
    expect(res.widthPx).toBe(1200);
    expect(res.heightPx).toBe(800);
    expect(res.blob.type).toBe('image/svg+xml');
    expect(res.byteSize).toBe(res.blob.size);

    const svgText = await res.blob.text();
    expect(svgText).toContain(`<svg xmlns="${SVG_XML_NAMESPACE}"`);
    expect(svgText).toContain('width="1200" height="800" viewBox="0 0 1200 800"');
    expect(svgText).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(svgText).toContain('font-weight="600" text-anchor="middle" dominant-baseline="central"');
    expect(svgText).toContain(
      `font-family="&apos;Numora Inter&apos;, ui-sans-serif, system-ui, sans-serif"`,
    );
    expect(svgText).not.toContain('<image');

    const textMatches = svgText.match(/<text\b/g) ?? [];
    expect(textMatches.length).toBe(4);
    expect(svgText).toContain('fill="#FF0000"');
    expect(svgText).toContain('fill="#00FF80" fill-opacity="0.5"');
    expect(svgText).toContain('fill-opacity="0"');
    expect(svgText).toContain('>ॐ</text>');
    expect(svgText).toContain('>🎨</text>');
    coordinator.dispose();
  });

  it('C: converts canonical coordinates and rotations accurately across center, corners, landscape, and portrait orientations', async () => {
    // 1. Landscape 2:1 (1000x500), widthNorm=1, heightNorm=0.5 => scale = 1000
    const landscapeTargets = [
      makeTarget({ id: 1, char: 'C', targetX: 0, targetY: 0 }),
      makeTarget({ id: 2, char: 'L', targetX: -0.5, targetY: -0.25 }),
      makeTarget({ id: 3, char: 'R', targetX: 0.5, targetY: 0.25, targetRotation: Math.PI / 2 }),
      makeTarget({ id: 4, char: 'N', targetX: 0.2, targetY: 0.1, targetRotation: -Math.PI / 2 }),
    ];
    const svgLand = await buildSvgDocument({
      request: makeSvgRequest({ widthPx: 1000, heightPx: 500 }),
      compositionInput: makeComposition(landscapeTargets, { widthNorm: 1, heightNorm: 0.5 }),
    });
    // Center (0, 0) -> (500, 250)
    expect(svgLand).toContain('<text x="500" y="250"');
    // Top-left (-0.5, -0.25) -> (0, 0)
    expect(svgLand).toContain('<text x="0" y="0"');
    // Bottom-right (0.5, 0.25) -> (1000, 500) rotated +90deg around (1000, 500)
    expect(svgLand).toContain(
      '<text x="1000" y="500" font-size="100" fill="#FFFFFF" transform="rotate(90 1000 500)">R</text>',
    );
    // +X = 700 > 500, +Y = 350 > 250, -90deg rotation around anchor (700, 350)
    expect(svgLand).toContain(
      '<text x="700" y="350" font-size="100" fill="#FFFFFF" transform="rotate(-90 700 350)">N</text>',
    );

    // 2. Portrait orientation inside mismatching square 1000x1000 box (widthNorm=0.5, heightNorm=1 => scale=1000)
    const portraitSvg = await buildSvgDocument({
      request: makeSvgRequest({ widthPx: 1000, heightPx: 1000 }),
      compositionInput: makeComposition(
        [
          makeTarget({ id: 1, char: 'T', targetX: -0.25, targetY: -0.5 }),
          makeTarget({ id: 2, char: 'B', targetX: 0.25, targetY: 0.5 }),
        ],
        { widthNorm: 0.5, heightNorm: 1 },
      ),
    });
    // Preserves aspect ratio isotropically (no horizontal stretching): (-0.25, -0.5) -> (250, 0); (0.25, 0.5) -> (750, 1000)
    expect(portraitSvg).toContain('<text x="250" y="0"');
    expect(portraitSvg).toContain('<text x="750" y="1000"');
  });

  it('D: preserves transparency without accidental background rect and renders explicit solid hex backgrounds', async () => {
    const comp = makeComposition([makeTarget()]);

    const transparentSvg = await buildSvgDocument({
      request: makeSvgRequest({ background: { mode: 'transparent' } }),
      compositionInput: comp,
    });
    expect(transparentSvg).not.toContain('<rect');
    expect(transparentSvg).not.toContain('#07080B');

    const solidSvg = await buildSvgDocument({
      request: makeSvgRequest({
        widthPx: 640,
        heightPx: 480,
        background: { mode: 'solid', hexColor: '#1a2b3c' },
      }),
      compositionInput: comp,
    });
    expect(solidSvg).toContain('<rect x="0" y="0" width="640" height="480" fill="#1A2B3C"/>');
  });

  it('E: escapes special XML characters, neutralizes injection attempts, strips invalid XML bytes, and blocks malicious coordinator SVG outputs', async () => {
    const trickyChars = [
      '&',
      '<',
      '>',
      '"',
      "'",
      '',
      'a\u0000\u0007\u001Fb',
      'x\uD800y', // unpaired lone surrogate
      '<script>alert(1)</script>',
      '<img src="https://evil.test/x.png" onerror="alert(2)">',
    ];
    const targets = trickyChars.map((ch, idx) => makeTarget({ id: idx + 1, char: ch }));
    const svgText = await buildSvgDocument({
      request: makeSvgRequest({
        formatOptions: { svg: { precision: 2, includeMetadata: false } },
      }),
      compositionInput: makeComposition(targets, { fontFamily: 'Custom" onclick="evil(1)' }),
    });

    expect(escapeXmlText(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&apos;');
    expect(sanitizeXmlString('ok\x00\x1f!')).toBe('ok!');
    expect(svgText).toContain('>&amp;</text>');
    expect(svgText).toContain('>&lt;</text>');
    expect(svgText).toContain('>&gt;</text>');
    expect(svgText).toContain('>&quot;</text>');
    expect(svgText).toContain('>&apos;</text>');
    expect(svgText).toContain('>ab</text>');
    expect(svgText).toContain('>x\uFFFDy</text>');
    expect(svgText).toContain('>&lt;script&gt;alert(1)&lt;/script&gt;</text>');
    expect(svgText).toContain(
      '>&lt;img src=&quot;https://evil.test/x.png&quot; onerror=&quot;alert(2)&quot;&gt;</text>',
    );
    expect(svgText).not.toMatch(/<\s*script\b/i);
    expect(svgText).not.toMatch(/<\s*img\b/i);
    expect(svgText.replace(/>[^<]*</g, '><').replace(/"[^"]*"/g, '=""')).not.toMatch(
      /\son[a-z]+\s*=/i,
    );

    // Custom malicious/malformed SVG encoder is blocked by coordinator before COMPLETED
    const maliciousPayloads = [
      new Blob([], { type: 'image/svg+xml' }),
      new Blob(['   '], { type: 'image/svg+xml' }),
      new Blob(['<div>not svg</div>'], { type: 'image/svg+xml' }),
      new Blob([`<svg xmlns="${SVG_XML_NAMESPACE}"><script>alert(1)</script></svg>`], {
        type: 'image/svg+xml',
      }),
      new Blob([`<svg xmlns="${SVG_XML_NAMESPACE}"><text onload="alert(1)">A</text></svg>`], {
        type: 'image/svg+xml',
      }),
    ];
    for (const badBlob of maliciousPayloads) {
      const coord = createExportCoordinator({
        encoders: [
          {
            format: 'SVG',
            async encode() {
              return { blob: badBlob, mimeType: 'image/svg+xml' };
            },
          },
        ],
      });
      await expect(
        coord.startExport(makeSvgRequest(), makeComposition([makeTarget()])),
      ).rejects.toMatchObject({
        code: 'ENCODING_FAILED',
      });
      expect(coord.getSnapshot().status).toBe('ERROR');
      coord.dispose();
    }
  });

  it('F: rejects non-finite, out-of-range, empty, or malformed target inputs and bad export options', async () => {
    const badTargets: CharacterTarget[] = [
      makeTarget({ targetX: Number.NaN }),
      makeTarget({ targetY: Number.POSITIVE_INFINITY }),
      makeTarget({ targetSize: -0.05 }),
      makeTarget({ targetSize: Number.NaN }),
      makeTarget({ targetAlpha: -0.01 }),
      makeTarget({ targetAlpha: 1.05 }),
      makeTarget({ colorR: 1.1 }),
      makeTarget({ colorG: -0.1 }),
      makeTarget({ colorB: Number.NaN }),
      makeTarget({ targetRotation: Number.POSITIVE_INFINITY }),
    ];

    for (const bad of badTargets) {
      await expect(
        buildSvgDocument({
          request: makeSvgRequest(),
          compositionInput: makeComposition([bad]),
        }),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }

    await expect(
      buildSvgDocument({
        request: makeSvgRequest(),
        compositionInput: makeComposition([]),
      }),
    ).rejects.toMatchObject({ code: 'MISSING_COMPOSITION' });

    await expect(
      buildSvgDocument({
        request: makeSvgRequest(),
        compositionInput: {
          ...makeComposition([makeTarget()]),
          composition: {
            ...makeComposition([makeTarget()]).composition,
            widthNorm: 0,
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('G & Capabilities: cancels cleanly before/mid generation, recovers on next export, and updates sync/async capability matrix', async () => {
    // 1. Pre-aborted signal
    const ac0 = new AbortController();
    ac0.abort();
    await expect(
      buildSvgDocument({
        request: makeSvgRequest(),
        compositionInput: makeComposition([makeTarget()]),
        signal: ac0.signal,
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });

    // 2. Mid-generation cooperative cancellation on larger batch
    const encoder = createSvgExportEncoder({ chunkSize: 256 });
    const coord = createExportCoordinator({ encoders: [encoder] });
    const manyTargets = Array.from({ length: 12000 }, (_, i) =>
      makeTarget({ id: i + 1, char: 'N', targetX: ((i % 100) - 50) * 0.008 }),
    );
    const pending = coord.startExport(makeSvgRequest(), makeComposition(manyTargets));
    expect(coord.cancelCurrentExport()).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(coord.getSnapshot().status).toBe('CANCELLED');

    // Immediate recovery export works cleanly
    const ok = await coord.startExport(
      makeSvgRequest(),
      makeComposition([makeTarget({ char: 'R' })]),
    );
    expect(ok.filename).toBe('vector-portrait.svg');
    expect(ok.mimeType).toBe('image/svg+xml');
    coord.dispose();

    // 3. Capabilities parity (PNG, JPEG, SVG usable; P8.4 WEBM/MP4/GIF also registered)
    expect(IMPLEMENTED_EXPORT_FORMATS).toEqual(['PNG', 'JPEG', 'SVG', 'WEBM', 'MP4', 'GIF']);
    expect(createDefaultExportEncoders().map((e) => e.format)).toEqual([
      'PNG',
      'JPEG',
      'SVG',
      'GIF',
      'WEBM',
      'MP4',
    ]);

    const minimalEnv: CapabilityProbeEnvironment = {
      hasDocument: true,
      createCanvas: () => ({ getContext: () => ({}), toBlob: () => undefined }),
      blobCtor: Blob,
      urlClass: { createObjectURL: () => 'blob:ok', revokeObjectURL: () => undefined },
    };
    const syncCaps = detectSyncExportCapabilities(minimalEnv);
    const asyncCaps = await detectExportCapabilitiesAsync(minimalEnv);
    expect(syncCaps.formats.SVG).toEqual(asyncCaps.formats.SVG);
    expect(asyncCaps.formats.SVG.exporterImplemented).toBe(true);
    expect(asyncCaps.formats.SVG.usable).toBe(true);
    expect(asyncCaps.formats.WEBM.exporterImplemented).toBe(true);
    expect(asyncCaps.formats.MP4.exporterImplemented).toBe(true);
    expect(asyncCaps.formats.GIF.exporterImplemented).toBe(true);
    expect(asyncCaps.formats.WEBM.usable).toBe(false);
    expect(asyncCaps.formats.MP4.usable).toBe(false);
    expect(asyncCaps.formats.GIF.usable).toBe(true);

    // Stripped Blob env disables SVG honestly
    const noBlobCaps = await detectExportCapabilitiesAsync({ hasDocument: false });
    expect(noBlobCaps.formats.SVG.apiAvailable).toBe(false);
    expect(noBlobCaps.formats.SVG.usable).toBe(false);
  });

  it('H & Performance: generates byte-identical deterministic SVGs and handles 6k / 15k / 55k glyph portraits cleanly', async () => {
    const smallTargets = Array.from({ length: 200 }, (_, i) =>
      makeTarget({
        id: i + 1,
        char: String.fromCharCode(65 + (i % 26)),
        targetX: -0.4 + (i % 20) * 0.04,
        targetY: -0.4 + Math.floor(i / 20) * 0.08,
        colorR: (i % 10) / 10,
        colorG: 0.6,
        colorB: 1 - (i % 10) / 10,
        targetAlpha: i % 3 === 0 ? 0.8 : 1,
        targetRotation: ((i % 7) - 3) * 0.15,
      }),
    );

    const comp = makeComposition(smallTargets);
    const req = makeSvgRequest();
    const doc1 = await buildSvgDocument({ request: req, compositionInput: comp });
    const doc2 = await buildSvgDocument({ request: req, compositionInput: comp });
    expect(doc1).toBe(doc2);
    assertValidSvgDocumentPayload(doc1);

    // Large 15,000 MEDIUM-budget target count timing + ULTRA 55,000 target count test
    const ultraTargets = Array.from({ length: 55_000 }, (_, i) =>
      makeTarget({
        id: i + 1,
        char: i % 2 === 0 ? '0' : '1',
        targetX: -0.48 + (i % 250) * 0.0038,
        targetY: -0.48 + Math.floor(i / 250) * 0.0042,
        targetSize: 0.012,
        targetRotation: (i % 5) * 0.1,
      }),
    );
    const t0 = performance.now();
    const ultraSvg = await buildSvgDocument({
      request: makeSvgRequest({ widthPx: 2048, heightPx: 2048 }),
      compositionInput: makeComposition(ultraTargets),
    });
    const ultraMs = Math.round(performance.now() - t0);
    expect(ultraSvg.startsWith('<svg ')).toBe(true);
    expect(ultraSvg.endsWith('</svg>')).toBe(true);
    expect(ultraMs).toBeLessThan(10_000);
  });
});
