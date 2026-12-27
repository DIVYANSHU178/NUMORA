import { CANONICAL_ANIMATION_DURATION_MS } from '../../types/contracts';
import { clampAnimationTimeMs } from '../animation/animationTimeline';
import { evaluateParticleStateAtTime } from '../animation/particleAnimation';
import { resolveFontPresetByFamily } from '../typography/fontPresets';
import { prepareCroppedSourceTexture } from '../renderer/sourceTextureResource';
import {
  VIBRANCE_NEUTRAL,
  applyVibranceToRgbaInPlace,
  computeResidualVibrance,
  linearRgbToLuminance,
  normalizeVibrance,
  srgbNormToLinear,
} from '../image/colorMath';
import {
  applyDarkVisibilityToRgbaInPlace,
  computeDarkGlyphAlphaLift,
} from '../renderer/darkGlyphVisibility';
import {
  BACKGROUND_RESIDUAL_BLUR_PX,
  BACKGROUND_RESIDUAL_DEFAULT,
  BACKGROUND_RESIDUAL_MAX_EDGE_PX,
  computeResidualSurfaceDimensions,
  normalizeBackgroundResidualStrength,
} from '../renderer/backgroundResidual';
import {
  ExportError,
  type ExportCompositionInput,
  type ExportEncoderAdapter,
  type ExportRequest,
} from './exportTypes';

export const SVG_XML_NAMESPACE = 'http://www.w3.org/2000/svg' as const;
export const DEFAULT_SVG_PRECISION = 3 as const;
const SVG_CHUNK_SIZE = 4096;
const SVG_YIELD_BUDGET_MS = 12;
const VALID_SOLID_HEX_RE = /^#[0-9a-fA-F]{6}$/;

export interface SvgEncoderOptions {
  readonly chunkSize?: number | undefined;
}

export interface SvgCoordinateTransform {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly scalePxPerCanonical: number;
  readonly centerX: number;
  readonly centerY: number;
}

/**
 * Computes exact canonical portrait-space -> SVG viewBox coordinate transform.
 * Matches `computeExportViewportTransform(..., fitCoverage = 1.0)`:
 * - `scale = min(widthPx / widthNorm, heightPx / heightNorm)`
 * - `svgX = widthPx / 2 + targetX * scale`
 * - `svgY = heightPx / 2 + targetY * scale`
 */
export function computeSvgCoordinateTransform(input: {
  readonly widthNorm: number;
  readonly heightNorm: number;
  readonly widthPx: number;
  readonly heightPx: number;
}): SvgCoordinateTransform {
  if (
    !Number.isFinite(input.widthNorm) ||
    input.widthNorm <= 0 ||
    !Number.isFinite(input.heightNorm) ||
    input.heightNorm <= 0 ||
    !Number.isFinite(input.widthPx) ||
    input.widthPx <= 0 ||
    !Number.isFinite(input.heightPx) ||
    input.heightPx <= 0
  ) {
    throw new ExportError(
      'INVALID_REQUEST',
      'Portrait canonical bounds and SVG export dimensions must be positive finite numbers.',
    );
  }
  const scalePxPerCanonical = Math.min(
    input.widthPx / input.widthNorm,
    input.heightPx / input.heightNorm,
  );
  return {
    widthPx: input.widthPx,
    heightPx: input.heightPx,
    scalePxPerCanonical,
    centerX: input.widthPx * 0.5,
    centerY: input.heightPx * 0.5,
  };
}

/** Strips XML 1.0 invalid control bytes and replaces unpaired UTF-16 surrogates cleanly. */
export function sanitizeXmlString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);

    // Handle UTF-16 surrogate pairs carefully
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += raw.charAt(i) + raw.charAt(i + 1);
        i += 1;
      } else {
        out += '\uFFFD';
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\uFFFD';
      continue;
    }

    // XML 1.0 forbids 0x00-0x08, 0x0B, 0x0C, 0x0E-0x1F, and 0x7F
    const isValidXmlChar =
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code !== 0x7f && code !== 0xfffe && code !== 0xffff);
    if (isValidXmlChar) {
      out += raw.charAt(i);
    }
  }
  return out;
}

export function escapeXmlText(value: string): string {
  const safe = sanitizeXmlString(value);
  return safe
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function escapeXmlAttribute(value: string): string {
  return escapeXmlText(value);
}

export function formatSvgNumber(value: number, precision: number): string {
  const fixed = Number(value.toFixed(precision));
  if (Object.is(fixed, -0) || fixed === 0) {
    return '0';
  }
  return String(fixed);
}

export function normalizedColorToHex(r: number, g: number, b: number): string {
  const channels = [r, g, b];
  let hex = '#';
  for (const ch of channels) {
    if (!Number.isFinite(ch) || ch < 0 || ch > 1) {
      throw new ExportError(
        'INVALID_REQUEST',
        `SVG glyph RGB channels must be finite values in [0, 1]; received ${String(ch)}.`,
      );
    }
    const byte = Math.max(0, Math.min(255, Math.round(ch * 255)));
    hex += byte.toString(16).padStart(2, '0').toUpperCase();
  }
  return hex;
}

/**
 * Resolves the active NUMORA typography preset stack cleanly using single quotes
 * so CSS font stacks serialize safely inside double-quoted XML attributes.
 */
export function resolveSvgFontFamilyStack(fontFamily: string): string {
  const trimmed = sanitizeXmlString(fontFamily).trim();
  const preset = trimmed.length > 0 ? resolveFontPresetByFamily(trimmed) : null;
  if (preset && (trimmed === preset.family || trimmed.includes(preset.cssFamilyName))) {
    return preset.family.replaceAll('"', "'");
  }
  if (trimmed.length === 0) {
    return "'Numora Inter', ui-sans-serif, system-ui, sans-serif";
  }
  const normalized = trimmed.replaceAll('"', "'");
  if (normalized.includes(',')) {
    return normalized;
  }
  return `'${normalized.replaceAll("'", '')}', ui-sans-serif, system-ui, sans-serif`;
}

/**
 * Validates that an SVG document payload is well-formed XML rooted at `<svg xmlns="http://www.w3.org/2000/svg">`
 * with zero script elements, foreignObject/iframe/object/embed tags, inline event handlers, or external URLs.
 */
export function assertValidSvgDocumentPayload(svgText: string): void {
  const trimmed = svgText.trim();
  if (trimmed.length === 0 || !trimmed.includes('<svg') || !trimmed.endsWith('</svg>')) {
    throw new ExportError(
      'ENCODING_FAILED',
      'SVG encoder output is empty or missing a closing </svg> root.',
    );
  }
  if (
    !trimmed.includes(`xmlns="${SVG_XML_NAMESPACE}"`) &&
    !trimmed.includes(`xmlns='${SVG_XML_NAMESPACE}'`)
  ) {
    throw new ExportError(
      'ENCODING_FAILED',
      'SVG root element must declare the http://www.w3.org/2000/svg namespace.',
    );
  }

  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(trimmed.slice(0, Math.min(trimmed.length, 4096)))) {
    throw new ExportError('ENCODING_FAILED', 'Disallowed DOCTYPE or ENTITY declaration in SVG.');
  }

  if (typeof DOMParser === 'function') {
    const doc = new DOMParser().parseFromString(trimmed, 'image/svg+xml');
    const parseError = doc.querySelector('parsererror');
    if (parseError) {
      throw new ExportError(
        'ENCODING_FAILED',
        `Malformed SVG XML output: ${parseError.textContent?.slice(0, 120) ?? 'parse error'}.`,
      );
    }
    const root = doc.documentElement;
    if (!root || root.localName !== 'svg' || root.namespaceURI !== SVG_XML_NAMESPACE) {
      throw new ExportError('ENCODING_FAILED', 'Parsed XML root element is not a valid <svg>.');
    }
    const elements = doc.getElementsByTagName('*');
    for (let i = 0; i < elements.length; i += 1) {
      const el = elements.item(i);
      if (!el) continue;
      const tag = el.localName.toLowerCase();
      if (
        tag === 'script' ||
        tag === 'foreignobject' ||
        tag === 'iframe' ||
        tag === 'embed' ||
        tag === 'object'
      ) {
        throw new ExportError('ENCODING_FAILED', `Disallowed <${tag}> element in SVG document.`);
      }
      for (let a = 0; a < el.attributes.length; a += 1) {
        const attr = el.attributes.item(a);
        if (!attr) continue;
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (name.startsWith('on')) {
          throw new ExportError(
            'ENCODING_FAILED',
            `Disallowed event handler attribute "${attr.name}" in SVG.`,
          );
        }
        if (
          (name === 'href' || name === 'xlink:href' || name === 'src') &&
          /^https?:|^data:text|^javascript:/i.test(val)
        ) {
          throw new ExportError(
            'ENCODING_FAILED',
            `Disallowed external/script URL in SVG attribute "${attr.name}".`,
          );
        }
      }
    }
    return;
  }

  // Headless structural markup check: ignore text nodes and properly quoted attribute values.
  const markupOnly = trimmed.replace(/>[^<]*</g, '><');
  const attrsAndTagsOnly = markupOnly.replace(/"[^"]*"|'[^']*'/g, '=""');
  if (/<\s*(script|foreignobject|iframe|embed|object)\b/i.test(attrsAndTagsOnly)) {
    throw new ExportError('ENCODING_FAILED', 'Disallowed script/embedded element detected in SVG.');
  }
  if (/\son[a-z]+\s*=/i.test(attrsAndTagsOnly)) {
    throw new ExportError('ENCODING_FAILED', 'Disallowed event handler attribute detected in SVG.');
  }
  if (
    /(?:^|\s)(?:xlink:href|href|src)\s*=\s*(?:"\s*(?:https?:|data:text|javascript:)|'\s*(?:https?:|data:text|javascript:))/i.test(
      markupOnly,
    )
  ) {
    throw new ExportError(
      'ENCODING_FAILED',
      'Disallowed external/script URL detected in SVG attribute.',
    );
  }
}

function yieldMacroTask(): Promise<void> {
  if (typeof setTimeout === 'function') {
    return new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
  return Promise.resolve();
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ExportError('CANCELLED', 'SVG export cancelled.');
  }
}

export interface BuildSvgDocumentOptions {
  readonly request: ExportRequest;
  readonly compositionInput: ExportCompositionInput;
  readonly signal?: AbortSignal | undefined;
  readonly chunkSize?: number | undefined;
  readonly onProgress?: ((completed: number, total: number, text: string) => void) | undefined;
}

/**
 * Deterministically builds a pure vector SVG document from canonical NUMORA portrait targets.
 * Runs asynchronously in bounded batches to support cooperative AbortSignal cancellation
 * across large/ULTRA target counts without blocking or creating hidden DOM nodes.
 */
export async function buildSvgDocument(options: BuildSvgDocumentOptions): Promise<string> {
  const { request, compositionInput, signal, onProgress } = options;
  throwIfAborted(signal);

  if (request.format !== 'SVG') {
    throw new ExportError('INVALID_REQUEST', `SVG encoder received "${request.format}" request.`);
  }
  if (request.animated) {
    throw new ExportError('INVALID_REQUEST', 'SVG export does not support animated timelines.');
  }
  if (!compositionInput || !compositionInput.composition) {
    throw new ExportError(
      'MISSING_COMPOSITION',
      'Portrait composition is required for SVG export.',
    );
  }

  const { composition, fontFamily, fontWeight, qualityTier } = compositionInput;
  const targets = composition.targets;
  if (targets.length === 0) {
    throw new ExportError('MISSING_COMPOSITION', 'Portrait composition contains zero targets.');
  }
  if (!Number.isFinite(composition.aspectRatio) || composition.aspectRatio <= 0) {
    throw new ExportError('INVALID_REQUEST', 'Portrait aspect ratio must be finite and positive.');
  }

  const precision = request.formatOptions?.svg?.precision ?? DEFAULT_SVG_PRECISION;
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) {
    throw new ExportError('INVALID_REQUEST', 'SVG precision must be an integer between 0 and 6.');
  }
  const includeMetadata = request.formatOptions?.svg?.includeMetadata !== false;

  const transform = computeSvgCoordinateTransform({
    widthNorm: composition.widthNorm,
    heightNorm: composition.heightNorm,
    widthPx: request.widthPx,
    heightPx: request.heightPx,
  });

  const residualStrength = normalizeBackgroundResidualStrength(
    compositionInput.backgroundResidualStrength,
    BACKGROUND_RESIDUAL_DEFAULT,
  );
  const colorVibrance = normalizeVibrance(compositionInput.colorVibrance, VIBRANCE_NEUTRAL);
  const residualVibrance = computeResidualVibrance(colorVibrance);
  // Phase 12B-9: Keep residual image separate from the glyph source image whenever residual is
  // enabled so P4 dark-glyph RGB lift affects glyphs ONLY (matching WebGL2 & Canvas2D).
  const needsSeparateResidualSource = request.background.mode === 'solid' && residualStrength > 0;

  let sourceDataUrl: string | null = null;
  let residualSourceDataUrl: string | null = null;
  let sourceRect: { x: number; y: number; width: number; height: number } | null = null;
  if (
    compositionInput.sourceObjectUrl &&
    compositionInput.sourceCrop &&
    compositionInput.sourceNaturalWidthPx &&
    compositionInput.sourceNaturalHeightPx
  ) {
    const source = await prepareCroppedSourceTexture({
      objectUrl: compositionInput.sourceObjectUrl,
      crop: compositionInput.sourceCrop,
      naturalWidthPx: compositionInput.sourceNaturalWidthPx,
      naturalHeightPx: compositionInput.sourceNaturalHeightPx,
      maxTextureSizePx: 2048,
      exposureEV: compositionInput.exposureEV ?? 0,
      revision: composition.generationId,
      signal,
    });
    try {
      // CF-05B: Build damped residual image from exposure-only source before glyph vibrance
      // so exposure and vibrance are each applied exactly once.
      if (needsSeparateResidualSource && typeof document !== 'undefined') {
        const resDims = computeResidualSurfaceDimensions(source.widthPx, source.heightPx);
        const resCanvas = document.createElement('canvas');
        resCanvas.width = resDims.widthPx;
        resCanvas.height = resDims.heightPx;
        const resCtx = resCanvas.getContext('2d', { willReadFrequently: true });
        if (resCtx) {
          resCtx.drawImage(source.canvas, 0, 0, resDims.widthPx, resDims.heightPx);
          const resImg = resCtx.getImageData(0, 0, resDims.widthPx, resDims.heightPx);
          applyVibranceToRgbaInPlace(resImg.data, residualVibrance);
          resCtx.putImageData(resImg, 0, 0);
          residualSourceDataUrl = resCanvas.toDataURL('image/png');
        }
        resCanvas.width = 0;
        resCanvas.height = 0;
      }
      if (typeof document !== 'undefined') {
        const glyphCanvas = document.createElement('canvas');
        glyphCanvas.width = source.widthPx;
        glyphCanvas.height = source.heightPx;
        const glyphCtx = glyphCanvas.getContext('2d', { willReadFrequently: true });
        if (glyphCtx) {
          glyphCtx.drawImage(source.canvas, 0, 0);
          const glyphImg = glyphCtx.getImageData(0, 0, glyphCanvas.width, glyphCanvas.height);
          applyVibranceToRgbaInPlace(glyphImg.data, colorVibrance);
          applyDarkVisibilityToRgbaInPlace(glyphImg.data);
          glyphCtx.putImageData(glyphImg, 0, 0);
          sourceDataUrl = glyphCanvas.toDataURL('image/png');
        } else {
          sourceDataUrl = source.canvas.toDataURL('image/png');
        }
        glyphCanvas.width = 0;
        glyphCanvas.height = 0;
      } else {
        sourceDataUrl = source.canvas.toDataURL('image/png');
      }
      sourceRect = {
        x: transform.centerX - composition.widthNorm * 0.5 * transform.scalePxPerCanonical,
        y: transform.centerY - composition.heightNorm * 0.5 * transform.scalePxPerCanonical,
        width: composition.widthNorm * transform.scalePxPerCanonical,
        height: composition.heightNorm * transform.scalePxPerCanonical,
      };
    } finally {
      source.close();
    }
  }

  if (request.background.mode === 'solid') {
    if (!VALID_SOLID_HEX_RE.test(request.background.hexColor.trim())) {
      throw new ExportError(
        'INVALID_REQUEST',
        'SVG solid background requires a valid #RRGGBB hex color.',
      );
    }
  } else if (request.background.mode !== 'transparent') {
    throw new ExportError('INVALID_REQUEST', 'Unknown SVG export background mode.');
  }

  const totalTargets = targets.length;
  const chunkSize = Math.max(256, Math.floor(options.chunkSize ?? SVG_CHUNK_SIZE));
  const safeWeight = fontWeight === 400 || fontWeight === 700 ? fontWeight : 600;
  const safeFontStack = escapeXmlAttribute(resolveSvgFontFamilyStack(fontFamily));
  const radToDeg = 180 / Math.PI;

  const hasAnimatedEval =
    request.elapsedMs !== undefined &&
    request.elapsedMs < CANONICAL_ANIMATION_DURATION_MS &&
    Array.isArray(compositionInput.trajectories) &&
    compositionInput.trajectories.length === totalTargets;
  const safeElapsedMs =
    request.elapsedMs !== undefined
      ? clampAnimationTimeMs(request.elapsedMs)
      : CANONICAL_ANIMATION_DURATION_MS;

  const parts: string[] = [
    `<svg xmlns="${SVG_XML_NAMESPACE}" width="${transform.widthPx}" height="${transform.heightPx}" viewBox="0 0 ${transform.widthPx} ${transform.heightPx}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="NUMORA typographic portrait">`,
  ];

  if (includeMetadata) {
    parts.push(
      `  <title>NUMORA Typographic Portrait</title>`,
      `  <desc>Deterministic vector portrait (${totalTargets} glyphs, tier ${escapeXmlText(qualityTier)}, seed ${composition.seed})</desc>`,
    );
  }

  if (request.background.mode === 'solid') {
    const bgHex = request.background.hexColor.trim().toUpperCase();
    parts.push(
      `  <rect x="0" y="0" width="${transform.widthPx}" height="${transform.heightPx}" fill="${bgHex}"/>`,
    );
  }

  const emitResidual =
    request.background.mode === 'solid' &&
    residualStrength > 0 &&
    Boolean(sourceDataUrl && sourceRect);

  if (sourceDataUrl && sourceRect) {
    parts.push(`  <defs>`);
    parts.push(
      `    <image id="numora-source" href="${sourceDataUrl}" x="${formatSvgNumber(sourceRect.x, precision)}" y="${formatSvgNumber(sourceRect.y, precision)}" width="${formatSvgNumber(sourceRect.width, precision)}" height="${formatSvgNumber(sourceRect.height, precision)}" preserveAspectRatio="xMidYMid meet"/>`,
    );
    if (emitResidual && residualSourceDataUrl) {
      parts.push(
        `    <image id="numora-residual-source" href="${residualSourceDataUrl}" x="${formatSvgNumber(sourceRect.x, precision)}" y="${formatSvgNumber(sourceRect.y, precision)}" width="${formatSvgNumber(sourceRect.width, precision)}" height="${formatSvgNumber(sourceRect.height, precision)}" preserveAspectRatio="xMidYMid meet"/>`,
      );
    }
    if (emitResidual) {
      const stdDev =
        BACKGROUND_RESIDUAL_BLUR_PX *
        (Math.max(sourceRect.width, sourceRect.height) / BACKGROUND_RESIDUAL_MAX_EDGE_PX);
      // CF-04B: E1 blur + highlight damping (table approximates 1 - 0.42 * smoothstep(0.30, 0.90, luma))
      parts.push(
        `    <filter id="numora-residual-filter" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB">`,
        `      <feGaussianBlur in="SourceGraphic" stdDeviation="${formatSvgNumber(stdDev, precision)}" edgeMode="duplicate" result="blurred"/>`,
        `      <feColorMatrix in="blurred" type="luminanceToAlpha" result="luma"/>`,
        `      <feComponentTransfer in="luma" result="damp">`,
        `        <feFuncA type="table" tableValues="1 1 1 1 0.97 0.89 0.79 0.69 0.61 0.58 0.58"/>`,
        `      </feComponentTransfer>`,
        `      <feComposite in="blurred" in2="damp" operator="in"/>`,
        `    </filter>`,
      );
    }
    parts.push(`  </defs>`);
  }

  if (emitResidual) {
    const residualHref = residualSourceDataUrl ? '#numora-residual-source' : '#numora-source';
    parts.push(
      `  <use id="numora-background-residual" href="${residualHref}" filter="url(#numora-residual-filter)" opacity="${formatSvgNumber(residualStrength, precision)}"/>`,
    );
  }

  parts.push(
    `  <g id="numora-glyphs" font-family="${safeFontStack}" font-weight="${safeWeight}" text-anchor="middle" dominant-baseline="central">`,
  );

  onProgress?.(0, totalTargets, 'Building SVG vector glyphs...');

  let lastYieldMs = typeof performance !== 'undefined' ? performance.now() : 0;
  for (let i = 0; i < totalTargets; i += 1) {
    if (i > 0 && i % chunkSize === 0) {
      throwIfAborted(signal);
      onProgress?.(i, totalTargets, `Encoding SVG glyphs (${i}/${totalTargets})...`);
      const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
      if (nowMs - lastYieldMs >= SVG_YIELD_BUDGET_MS) {
        await yieldMacroTask();
        throwIfAborted(signal);
        lastYieldMs = typeof performance !== 'undefined' ? performance.now() : 0;
      }
    }

    const t = targets[i]!;
    if (typeof t.char !== 'string') {
      throw new ExportError('INVALID_REQUEST', `Target ${i} is missing character string.`);
    }

    let x = t.targetX;
    let y = t.targetY;
    let size = t.targetSize;
    let rotation = t.targetRotation;
    let alpha = t.targetAlpha;
    let colorR = t.colorR;
    let colorG = t.colorG;
    let colorB = t.colorB;

    if (hasAnimatedEval) {
      const traj = compositionInput.trajectories![i]!;
      const evaluated = evaluateParticleStateAtTime(t, traj, safeElapsedMs);
      x = evaluated.x;
      y = evaluated.y;
      size = evaluated.size;
      rotation = evaluated.rotation;
      alpha = evaluated.alpha;
      colorR = evaluated.colorR;
      colorG = evaluated.colorG;
      colorB = evaluated.colorB;
    }

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new ExportError('INVALID_REQUEST', `Target ${i} has non-finite coordinates.`);
    }
    if (!Number.isFinite(size) || size < 0) {
      throw new ExportError(
        'INVALID_REQUEST',
        `Target ${i} has invalid glyph size ${String(size)}.`,
      );
    }
    if (!Number.isFinite(rotation)) {
      throw new ExportError('INVALID_REQUEST', `Target ${i} has non-finite rotation.`);
    }
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
      throw new ExportError('INVALID_REQUEST', `Target ${i} has invalid opacity ${String(alpha)}.`);
    }

    const svgX = formatSvgNumber(transform.centerX + x * transform.scalePxPerCanonical, precision);
    const svgY = formatSvgNumber(transform.centerY + y * transform.scalePxPerCanonical, precision);
    const fontSize = formatSvgNumber(size * transform.scalePxPerCanonical, precision);
    const fillHex = normalizedColorToHex(colorR, colorG, colorB);
    const alphaStr = formatSvgNumber(alpha, Math.min(4, Math.max(precision, 3)));
    const opacityAttr = alphaStr === '1' ? '' : ` fill-opacity="${alphaStr}"`;

    let transformAttr = '';
    if (rotation !== 0) {
      const degStr = formatSvgNumber(rotation * radToDeg, precision);
      if (degStr !== '0') {
        transformAttr = ` transform="rotate(${degStr} ${svgX} ${svgY})"`;
      }
    }

    const escapedChar = escapeXmlText(t.char);
    if (sourceDataUrl) {
      const clipId = `numora-glyph-${i}`;
      const glyphLuma = linearRgbToLuminance(
        srgbNormToLinear(colorR),
        srgbNormToLinear(colorG),
        srgbNormToLinear(colorB),
      );
      const liftedAlpha = computeDarkGlyphAlphaLift(glyphLuma, alpha);
      parts.push(
        `    <clipPath id="${clipId}"><text x="${svgX}" y="${svgY}" font-size="${fontSize}"${transformAttr}>${escapedChar}</text></clipPath>`,
        `    <g clip-path="url(#${clipId})" opacity="${formatSvgNumber(liftedAlpha, Math.min(4, Math.max(precision, 3)))}"><use href="#numora-source"/></g>`,
      );
    } else {
      parts.push(
        `    <text x="${svgX}" y="${svgY}" font-size="${fontSize}" fill="${fillHex}"${opacityAttr}${transformAttr}>${escapedChar}</text>`,
      );
    }
  }

  throwIfAborted(signal);
  parts.push('  </g>', '</svg>');
  const svgDocument = parts.join('\n');
  assertValidSvgDocumentPayload(svgDocument);
  onProgress?.(totalTargets, totalTargets, 'SVG vector document ready.');
  return svgDocument;
}

/**
 * Pure vector SVG ExportEncoderAdapter integrated with ExportCoordinator.
 * Generates scalable standalone `.svg` documents directly from canonical portrait targets
 * without rasterization, preview DOM reads, or external network resources.
 */
export function createSvgExportEncoder(options: SvgEncoderOptions = {}): ExportEncoderAdapter {
  return {
    format: 'SVG',
    async encode(context) {
      const { request, compositionInput, signal, onProgress } = context;
      throwIfAborted(signal);

      if (typeof Blob !== 'function') {
        throw new ExportError(
          'ENCODING_FAILED',
          'Browser Blob constructor is unavailable for SVG export.',
        );
      }

      const svgText = await buildSvgDocument({
        request,
        compositionInput,
        signal,
        chunkSize: options.chunkSize,
        onProgress,
      });

      throwIfAborted(signal);
      const blob = new Blob([svgText], { type: 'image/svg+xml' });
      if (blob.size <= 0) {
        throw new ExportError('ENCODING_FAILED', 'SVG encoder generated an empty Blob.');
      }

      return {
        blob,
        mimeType: 'image/svg+xml',
        filename: request.filename,
      };
    },
  };
}
