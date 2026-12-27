import { GPU_INSTANCE_ATTRIBUTES, GPU_INSTANCE_BYTES_PER_INSTANCE } from '../../types/contracts';
import { RendererError } from './rendererTypes';

const BASE_QUAD_CORNERS = new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]);
const BASE_QUAD_INDICES = new Uint16Array([0, 1, 2, 0, 2, 3]);

/**
 * Manages the WebGL2 VAO, static quad vertex/index buffers, and 96-byte Contract C instanced VBO.
 */
export class GPUInstanceBufferManager {
  private vao: WebGLVertexArrayObject | null = null;
  private baseVertexBuffer: WebGLBuffer | null = null;
  private indexBuffer: WebGLBuffer | null = null;
  private instanceBuffer: WebGLBuffer | null = null;
  private allocatedByteCapacity = 0;
  private instanceCount = 0;
  private reallocationCount = 0;
  private subDataUpdateCount = 0;

  initialize(gl: WebGL2RenderingContext): void {
    this.dispose(gl);

    const vao = gl.createVertexArray();
    const baseVertexBuffer = gl.createBuffer();
    const indexBuffer = gl.createBuffer();
    const instanceBuffer = gl.createBuffer();

    if (!vao || !baseVertexBuffer || !indexBuffer || !instanceBuffer) {
      if (vao) gl.deleteVertexArray(vao);
      if (baseVertexBuffer) gl.deleteBuffer(baseVertexBuffer);
      if (indexBuffer) gl.deleteBuffer(indexBuffer);
      if (instanceBuffer) gl.deleteBuffer(instanceBuffer);
      throw new RendererError(
        'RESOURCE_ALLOCATION_FAILED',
        'WebGL2 failed to allocate VAO or vertex/instance buffers.',
      );
    }

    this.vao = vao;
    this.baseVertexBuffer = baseVertexBuffer;
    this.indexBuffer = indexBuffer;
    this.instanceBuffer = instanceBuffer;

    gl.bindVertexArray(vao);

    // Attribute 0: shared base unit quad corners [-0.5, +0.5]^2
    gl.bindBuffer(gl.ARRAY_BUFFER, baseVertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, BASE_QUAD_CORNERS, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, BASE_QUAD_INDICES, gl.STATIC_DRAW);

    // Attributes 1..8: frozen Contract C 96-byte interleaved instanced attributes
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    for (const attr of GPU_INSTANCE_ATTRIBUTES) {
      gl.enableVertexAttribArray(attr.location);
      gl.vertexAttribPointer(
        attr.location,
        attr.floatCount,
        gl.FLOAT,
        false,
        GPU_INSTANCE_BYTES_PER_INSTANCE,
        attr.byteOffset,
      );
      gl.vertexAttribDivisor(attr.location, 1);
    }

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  uploadInstances(gl: WebGL2RenderingContext, data: Float32Array, count: number): void {
    if (!this.instanceBuffer) {
      throw new RendererError(
        'RESOURCE_ALLOCATION_FAILED',
        'GPUInstanceBufferManager has not been initialized before buffer upload.',
      );
    }

    this.instanceCount = Math.max(0, count);
    if (this.instanceCount === 0 || data.byteLength === 0) {
      return;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    if (data.byteLength <= this.allocatedByteCapacity) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
      this.subDataUpdateCount += 1;
    } else {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      this.allocatedByteCapacity = data.byteLength;
      this.reallocationCount += 1;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  bindVao(gl: WebGL2RenderingContext): void {
    gl.bindVertexArray(this.vao);
  }

  getInstanceCount(): number {
    return this.instanceCount;
  }

  getAllocatedByteCapacity(): number {
    return this.allocatedByteCapacity;
  }

  getUploadStats(): {
    readonly allocatedByteCapacity: number;
    readonly reallocationCount: number;
    readonly subDataUpdateCount: number;
  } {
    return {
      allocatedByteCapacity: this.allocatedByteCapacity,
      reallocationCount: this.reallocationCount,
      subDataUpdateCount: this.subDataUpdateCount,
    };
  }

  dispose(gl: WebGL2RenderingContext | null): void {
    if (gl) {
      if (this.vao) gl.deleteVertexArray(this.vao);
      if (this.baseVertexBuffer) gl.deleteBuffer(this.baseVertexBuffer);
      if (this.indexBuffer) gl.deleteBuffer(this.indexBuffer);
      if (this.instanceBuffer) gl.deleteBuffer(this.instanceBuffer);
    }
    this.vao = null;
    this.baseVertexBuffer = null;
    this.indexBuffer = null;
    this.instanceBuffer = null;
    this.allocatedByteCapacity = 0;
    this.instanceCount = 0;
  }
}
