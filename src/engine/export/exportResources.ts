import type { ExportResourceTracker } from './exportTypes';

export interface ExportResourceCounts {
  readonly canvases: number;
  readonly webglContexts: number;
  readonly webglTextures: number;
  readonly webglBuffers: number;
  readonly webglVertexArrays: number;
  readonly webglFramebuffers: number;
  readonly webglPrograms: number;
  readonly imageBitmaps: number;
  readonly objectUrls: number;
  readonly customDisposers: number;
  readonly releasedCount: number;
}

/**
 * Deterministic LIFO resource ownership registry for isolated export jobs.
 * Guarantees idempotent disposal of WebGL resources, canvas dimensions,
 * ImageBitmaps, ObjectURLs, and custom disposers even when earlier steps throw.
 */
export class ExportResourceRegistry implements ExportResourceTracker {
  private readonly cleanupStack: Array<() => void> = [];
  private released = false;
  private counts = {
    canvases: 0,
    webglContexts: 0,
    webglTextures: 0,
    webglBuffers: 0,
    webglVertexArrays: 0,
    webglFramebuffers: 0,
    webglPrograms: 0,
    imageBitmaps: 0,
    objectUrls: 0,
    customDisposers: 0,
    releasedCount: 0,
  };

  private pushCleanup(fn: () => void): void {
    if (this.released) {
      // Immediately release resources registered after registry closure
      try {
        fn();
      } catch {
        // Ignore secondary post-release errors
      }
      return;
    }
    this.cleanupStack.push(fn);
  }

  registerCanvas(canvas: HTMLCanvasElement | OffscreenCanvas): void {
    this.counts.canvases += 1;
    this.pushCleanup(() => {
      canvas.width = 0;
      canvas.height = 0;
      if ('remove' in canvas && typeof canvas.remove === 'function') {
        canvas.remove();
      }
    });
  }

  registerWebGLContext(gl: WebGL2RenderingContext): void {
    this.counts.webglContexts += 1;
    this.pushCleanup(() => {
      if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
        return;
      }
      const loseExt = gl.getExtension?.('WEBGL_lose_context') as
        { loseContext?: () => void } | null | undefined;
      loseExt?.loseContext?.();
    });
  }

  registerWebGLTexture(gl: WebGL2RenderingContext, texture: WebGLTexture): void {
    this.counts.webglTextures += 1;
    this.pushCleanup(() => {
      if (!gl.isContextLost()) {
        gl.deleteTexture(texture);
      }
    });
  }

  registerWebGLBuffer(gl: WebGL2RenderingContext, buffer: WebGLBuffer): void {
    this.counts.webglBuffers += 1;
    this.pushCleanup(() => {
      if (!gl.isContextLost()) {
        gl.deleteBuffer(buffer);
      }
    });
  }

  registerWebGLVertexArray(gl: WebGL2RenderingContext, vao: WebGLVertexArrayObject): void {
    this.counts.webglVertexArrays += 1;
    this.pushCleanup(() => {
      if (!gl.isContextLost()) {
        gl.deleteVertexArray(vao);
      }
    });
  }

  registerWebGLFramebuffer(gl: WebGL2RenderingContext, framebuffer: WebGLFramebuffer): void {
    this.counts.webglFramebuffers += 1;
    this.pushCleanup(() => {
      if (!gl.isContextLost()) {
        gl.deleteFramebuffer(framebuffer);
      }
    });
  }

  registerWebGLProgram(gl: WebGL2RenderingContext, program: WebGLProgram): void {
    this.counts.webglPrograms += 1;
    this.pushCleanup(() => {
      if (!gl.isContextLost()) {
        gl.deleteProgram(program);
      }
    });
  }

  registerImageBitmap(bitmap: ImageBitmap): void {
    this.counts.imageBitmaps += 1;
    this.pushCleanup(() => {
      if (typeof bitmap.close === 'function') {
        bitmap.close();
      }
    });
  }

  registerObjectUrl(url: string): void {
    this.counts.objectUrls += 1;
    this.pushCleanup(() => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    });
  }

  registerDisposer(disposer: () => void): void {
    this.counts.customDisposers += 1;
    this.pushCleanup(disposer);
  }

  getResourceCounts(): ExportResourceCounts {
    return { ...this.counts };
  }

  isReleased(): boolean {
    return this.released;
  }

  /**
   * Releases all registered resources in reverse order of acquisition.
   * Always idempotent and runs remaining disposers even if one throws.
   */
  releaseAll(): void {
    if (this.released) {
      return;
    }
    this.released = true;

    let firstError: unknown = null;
    for (let i = this.cleanupStack.length - 1; i >= 0; i -= 1) {
      const cleanup = this.cleanupStack[i];
      if (!cleanup) {
        continue;
      }
      try {
        cleanup();
        this.counts.releasedCount += 1;
      } catch (error) {
        if (firstError === null) {
          firstError = error;
        }
      }
    }
    this.cleanupStack.length = 0;

    if (firstError !== null) {
      throw firstError;
    }
  }
}
