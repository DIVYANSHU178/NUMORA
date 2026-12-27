import { GLSL_VIBRANCE_HELPER_SOURCE } from '../image/colorMath';
import { GLSL_DARK_VISIBILITY_HELPER_SOURCE } from './darkGlyphVisibility';
import { RendererError } from './rendererTypes';

export const PORTRAIT_VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 aQuadCorner;
layout(location = 1) in vec2 aSpawnPos;
layout(location = 2) in vec2 aControlPos;
layout(location = 3) in vec2 aTargetPos;
layout(location = 4) in vec4 aGlyphUV;
layout(location = 5) in vec4 aTransformParams;
layout(location = 6) in vec4 aTargetColor;
layout(location = 7) in vec4 aSpawnTintAndAspect;
layout(location = 8) in vec2 aTiming;

uniform vec2 uViewportScale;
uniform vec2 uViewportOffset;
uniform float uElapsedMs;
uniform float uFinishingIntensity;
uniform float uFinishingSweepOffset;
uniform vec2 uPortraitSize;

out vec2 vUV;
out vec2 vSourceUV;
out vec4 vColor;

void main() {
  bool isAnimated = aTiming.y > 0.001;
  float u = isAnimated
    ? (uElapsedMs >= 6500.0 ? 1.0 : clamp((uElapsedMs - aTiming.x) / aTiming.y, 0.0, 1.0))
    : 1.0;

  float alphaFade = (isAnimated && u < 1.0) ? smoothstep(0.0, 0.25, u) : 1.0;
  float finalAlpha = aTargetColor.a * alphaFade;
  if (finalAlpha <= 0.001) {
    // Discard unlaunched or invisible quads cleanly before trig, Bezier, or fragment rasterization
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUV = vec2(0.0);
    vColor = vec4(0.0);
    return;
  }

  vec2 centerPos;
  float glyphScale;
  float rotation;
  vec3 baseRgb;

  if (!isAnimated || u >= 1.0) {
    centerPos = aTargetPos;
    glyphScale = isAnimated ? 1.0 : max(0.0, aTransformParams.z);
    rotation = aTransformParams.y;
    baseRgb = aTargetColor.rgb;
  } else {
    float invU = 1.0 - u;
    float p = 1.0 - invU * invU * invU * invU;
    float invP = 1.0 - p;
    centerPos = invP * invP * aSpawnPos + 2.0 * invP * p * aControlPos + p * p * aTargetPos;
    glyphScale = mix(max(0.0, aTransformParams.z), 1.0, p);
    rotation = mix(aTransformParams.x, aTransformParams.y, smoothstep(0.0, 0.92, u));
    baseRgb = mix(aSpawnTintAndAspect.rgb, aTargetColor.rgb, smoothstep(0.35, 0.98, u));
  }

  float glyphHeight = aTransformParams.w * glyphScale;
  float glyphWidth = glyphHeight * max(0.01, aSpawnTintAndAspect.w);

  vec2 localPos = vec2(aQuadCorner.x * glyphWidth, aQuadCorner.y * glyphHeight);
  float cosTheta = cos(rotation);
  float sinTheta = sin(rotation);
  vec2 rotated = vec2(
    localPos.x * cosTheta - localPos.y * sinTheta,
    localPos.x * sinTheta + localPos.y * cosTheta
  );

  // Canonical portrait coordinates have +Y downward; GL clip space has +Y upward.
  vec2 portraitPos = centerPos + rotated;
  gl_Position = vec4(
    portraitPos.x * uViewportScale.x + uViewportOffset.x,
    -portraitPos.y * uViewportScale.y + uViewportOffset.y,
    0.0,
    1.0
  );

  vec2 uvLerp = aQuadCorner + vec2(0.5);
  vUV = vec2(
    mix(aGlyphUV.x, aGlyphUV.z, uvLerp.x),
    mix(aGlyphUV.y, aGlyphUV.w, uvLerp.y)
  );
  vSourceUV = vec2(
    clamp(portraitPos.x / uPortraitSize.x + 0.5, 0.0, 1.0),
    clamp(portraitPos.y / uPortraitSize.y + 0.5, 0.0, 1.0)
  );

  vec3 finalRgb = baseRgb;
  if (uFinishingIntensity > 0.0) {
    float dDiag = 0.7071 * (centerPos.x + centerPos.y);
    float dDiff = dDiag - uFinishingSweepOffset;
    float sweepGauss = exp(-(dDiff * dDiff) / (2.0 * 0.16 * 0.16));
    float sweepEnvelope = sweepGauss * uFinishingIntensity * 0.28;
    finalRgb = min(baseRgb * (1.0 + sweepEnvelope) + vec3(0.20 * sweepEnvelope), vec3(1.0));
  }

  vColor = vec4(finalRgb, finalAlpha);
}
`;

export const PORTRAIT_FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

uniform sampler2D uGlyphAtlas;
uniform sampler2D uSourceTexture;
uniform float uUseSourceTexture;
uniform float uVibrance;

in vec2 vUV;
in vec2 vSourceUV;
in vec4 vColor;

out vec4 fragColor;
${GLSL_VIBRANCE_HELPER_SOURCE}
${GLSL_DARK_VISIBILITY_HELPER_SOURCE}
void main() {
  float maskAlpha = texture(uGlyphAtlas, vUV).a;
  if (maskAlpha <= 0.001) {
    discard;
  }
  if (uUseSourceTexture > 0.5) {
    vec4 source = texture(uSourceTexture, vSourceUV);
    float baseGlyphAlpha = clamp(vColor.a * source.a, 0.0, 1.0);
    if (baseGlyphAlpha <= 0.001) {
      discard;
    }
    vec3 rgb = numoraApplyVibranceSrgb(source.rgb, uVibrance);
    vec4 lifted = numoraApplyDarkGlyphVisibilitySrgb(rgb, baseGlyphAlpha);
    float outAlpha = clamp(lifted.a * maskAlpha, 0.0, 1.0);
    if (outAlpha <= 0.001) {
      discard;
    }
    fragColor = vec4(lifted.rgb * outAlpha, outAlpha);
  } else {
    float outAlpha = clamp(vColor.a * maskAlpha, 0.0, 1.0);
    if (outAlpha <= 0.001) {
      discard;
    }
    fragColor = vec4(vColor.rgb * outAlpha, outAlpha);
  }
}
`;

export interface CompiledPortraitProgram {
  readonly program: WebGLProgram;
  readonly uniforms: {
    readonly uViewportScale: WebGLUniformLocation;
    readonly uViewportOffset: WebGLUniformLocation;
    readonly uGlyphAtlas: WebGLUniformLocation;
    readonly uSourceTexture: WebGLUniformLocation;
    readonly uUseSourceTexture: WebGLUniformLocation;
    readonly uVibrance: WebGLUniformLocation | null;
    readonly uPortraitSize: WebGLUniformLocation;
    readonly uElapsedMs: WebGLUniformLocation | null;
    readonly uFinishingIntensity: WebGLUniformLocation | null;
    readonly uFinishingSweepOffset: WebGLUniformLocation | null;
  };
}

const KHR_COMPLETION_STATUS = 0x91b1;

async function yieldShaderMacroTask(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function beginSingleShaderCompile(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  stageLabel: 'vertex' | 'fragment',
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new RendererError(
      'SHADER_COMPILE_FAILED',
      `WebGL2 failed to allocate ${stageLabel} shader object.`,
    );
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

function verifySingleShaderCompiled(
  gl: WebGL2RenderingContext,
  shader: WebGLShader,
  stageLabel: 'vertex' | 'fragment',
): void {
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const infoLog = gl.getShaderInfoLog(shader) ?? 'No shader compilation log returned.';
    throw new RendererError(
      'SHADER_COMPILE_FAILED',
      `Failed to compile ${stageLabel} shader: ${infoLog}`,
      { stage: stageLabel, infoLog },
    );
  }
}

function compileSingleShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  stageLabel: 'vertex' | 'fragment',
): WebGLShader {
  const shader = beginSingleShaderCompile(gl, type, source, stageLabel);
  try {
    verifySingleShaderCompiled(gl, shader, stageLabel);
    return shader;
  } catch (error) {
    gl.deleteShader(shader);
    throw error;
  }
}

async function waitForParallelCompletion(
  hasParallelCompile: boolean,
  isComplete: () => boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  await yieldShaderMacroTask();
  if (signal?.aborted) {
    return false;
  }
  if (!hasParallelCompile) {
    return true;
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (isComplete()) {
      return true;
    }
    await yieldShaderMacroTask();
    if (signal?.aborted) {
      return false;
    }
  }
  return true;
}

function finalizeLinkedProgram(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
): CompiledPortraitProgram {
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const infoLog = gl.getProgramInfoLog(program) ?? 'No program link log returned.';
    throw new RendererError(
      'PROGRAM_LINK_FAILED',
      `Failed to link portrait shader program: ${infoLog}`,
      { infoLog },
    );
  }

  const uViewportScale = gl.getUniformLocation(program, 'uViewportScale');
  const uViewportOffset = gl.getUniformLocation(program, 'uViewportOffset');
  const uGlyphAtlas = gl.getUniformLocation(program, 'uGlyphAtlas');
  const uSourceTexture = gl.getUniformLocation(program, 'uSourceTexture');
  const uUseSourceTexture = gl.getUniformLocation(program, 'uUseSourceTexture');
  const uVibrance = gl.getUniformLocation(program, 'uVibrance');
  const uPortraitSize = gl.getUniformLocation(program, 'uPortraitSize');
  const uElapsedMs = gl.getUniformLocation(program, 'uElapsedMs');
  const uFinishingIntensity = gl.getUniformLocation(program, 'uFinishingIntensity');
  const uFinishingSweepOffset = gl.getUniformLocation(program, 'uFinishingSweepOffset');

  if (
    !uViewportScale ||
    !uViewportOffset ||
    !uGlyphAtlas ||
    !uSourceTexture ||
    !uUseSourceTexture ||
    !uPortraitSize
  ) {
    throw new RendererError(
      'PROGRAM_LINK_FAILED',
      'Linked shader program is missing required uniform locations (uViewportScale, uViewportOffset, uGlyphAtlas).',
    );
  }

  return {
    program,
    uniforms: {
      uViewportScale,
      uViewportOffset,
      uGlyphAtlas,
      uSourceTexture,
      uUseSourceTexture,
      uVibrance,
      uPortraitSize,
      uElapsedMs,
      uFinishingIntensity,
      uFinishingSweepOffset,
    },
  };
}

function linkPortraitProgram(
  gl: WebGL2RenderingContext,
  vertexShader: WebGLShader,
  fragmentShader: WebGLShader,
): CompiledPortraitProgram {
  let program: WebGLProgram | null = gl.createProgram();
  try {
    if (!program) {
      throw new RendererError(
        'PROGRAM_LINK_FAILED',
        'WebGL2 failed to allocate shader program object.',
      );
    }

    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    const compiled = finalizeLinkedProgram(gl, program);
    program = null;
    return compiled;
  } finally {
    if (program) {
      gl.deleteProgram(program);
    }
  }
}

export function createPortraitShaderProgram(gl: WebGL2RenderingContext): CompiledPortraitProgram {
  const vertexShader = compileSingleShader(
    gl,
    gl.VERTEX_SHADER,
    PORTRAIT_VERTEX_SHADER_SOURCE,
    'vertex',
  );
  let fragmentShader: WebGLShader | null = null;

  try {
    fragmentShader = compileSingleShader(
      gl,
      gl.FRAGMENT_SHADER,
      PORTRAIT_FRAGMENT_SHADER_SOURCE,
      'fragment',
    );
    return linkPortraitProgram(gl, vertexShader, fragmentShader);
  } finally {
    gl.deleteShader(vertexShader);
    if (fragmentShader) {
      gl.deleteShader(fragmentShader);
    }
  }
}

/**
 * Cooperatively compiles and links shaders using `KHR_parallel_shader_compile` + macro-task yields
 * so ANGLE background compilation does not block `CrRendererMain` synchronously during cold start.
 */
export async function createPortraitShaderProgramCooperative(
  gl: WebGL2RenderingContext,
  signal?: AbortSignal,
): Promise<CompiledPortraitProgram | null> {
  if (signal?.aborted) {
    return null;
  }

  const parallelExt =
    typeof gl.getExtension === 'function' ? gl.getExtension('KHR_parallel_shader_compile') : null;
  const hasParallelCompile = Boolean(parallelExt);

  const vertexShader = beginSingleShaderCompile(
    gl,
    gl.VERTEX_SHADER,
    PORTRAIT_VERTEX_SHADER_SOURCE,
    'vertex',
  );
  await yieldShaderMacroTask();
  if (signal?.aborted) {
    gl.deleteShader(vertexShader);
    return null;
  }
  let fragmentShader: WebGLShader | null = null;
  let program: WebGLProgram | null = null;

  try {
    fragmentShader = beginSingleShaderCompile(
      gl,
      gl.FRAGMENT_SHADER,
      PORTRAIT_FRAGMENT_SHADER_SOURCE,
      'fragment',
    );
    await yieldShaderMacroTask();
    if (signal?.aborted) {
      return null;
    }

    const shadersReady = await waitForParallelCompletion(
      hasParallelCompile,
      () =>
        Boolean(gl.getShaderParameter(vertexShader, KHR_COMPLETION_STATUS)) &&
        Boolean(fragmentShader && gl.getShaderParameter(fragmentShader, KHR_COMPLETION_STATUS)),
      signal,
    );
    if (!shadersReady || signal?.aborted) {
      return null;
    }

    verifySingleShaderCompiled(gl, vertexShader, 'vertex');
    await yieldShaderMacroTask();
    if (signal?.aborted) {
      return null;
    }
    verifySingleShaderCompiled(gl, fragmentShader, 'fragment');

    await yieldShaderMacroTask();
    if (signal?.aborted) {
      return null;
    }

    program = gl.createProgram();
    if (!program) {
      throw new RendererError(
        'PROGRAM_LINK_FAILED',
        'WebGL2 failed to allocate shader program object.',
      );
    }

    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    const linkedReady = await waitForParallelCompletion(
      hasParallelCompile,
      () => Boolean(program && gl.getProgramParameter(program, KHR_COMPLETION_STATUS)),
      signal,
    );
    if (!linkedReady || signal?.aborted) {
      return null;
    }

    await yieldShaderMacroTask();
    if (signal?.aborted) {
      return null;
    }

    const compiled = finalizeLinkedProgram(gl, program);
    program = null;
    return compiled;
  } finally {
    gl.deleteShader(vertexShader);
    if (fragmentShader) {
      gl.deleteShader(fragmentShader);
    }
    if (program) {
      gl.deleteProgram(program);
    }
  }
}
