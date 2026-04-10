/**
 * framebuffers.ts — WebGL2 Texture and Framebuffer Utilities
 *
 * Creates the GPU memory structures for the Navier-Stokes ping-pong pipeline:
 *   - DoubleBuffer: two framebuffers that swap each step (read ↔ write)
 *   - SingleBuffer: one framebuffer for intermediate results
 *
 * Texture format: RGBA16F (half-float), requires EXT_color_buffer_float.
 * Linear filtering: supported natively in WebGL2 for half-float textures.
 *
 * Field layout:
 *   velocity  → RG16F   (vx in R, vy in G)
 *   pressure  → R16F    (packed into RGBA16F, using R only)
 *   divergence → R16F   (same)
 *   curl      → R16F    (same)
 *   dye       → RGBA16F (warm in R, cool in G, BA unused)
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export interface GLBuffer {
  texture: WebGLTexture;
  fbo: WebGLFramebuffer;
  width: number;
  height: number;
}

export interface DoubleBuffer {
  read: GLBuffer;
  write: GLBuffer;
  /** Swap read ↔ write pointers. Call after each simulation pass. */
  swap(): void;
  width: number;
  height: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Creates one RGBA16F texture + framebuffer pair.
 * Uses CLAMP_TO_EDGE + LINEAR for smooth bilinear advection sampling.
 */
export function createGLBuffer(
  gl: WebGL2RenderingContext,
  width: number,
  height: number
): GLBuffer {
  const texture = gl.createTexture();
  if (!texture) throw new Error('[Fluid] gl.createTexture failed');

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  // Allocate RGBA16F storage — float precision for velocity/pressure
  gl.texImage2D(
    gl.TEXTURE_2D, 0,
    gl.RGBA16F,
    width, height, 0,
    gl.RGBA, gl.HALF_FLOAT,
    null
  );
  gl.bindTexture(gl.TEXTURE_2D, null);

  const fbo = gl.createFramebuffer();
  if (!fbo) throw new Error('[Fluid] gl.createFramebuffer failed');

  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D, texture, 0
  );
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`[Fluid] Framebuffer incomplete: 0x${status.toString(16)}`);
  }

  return { texture, fbo, width, height };
}

/**
 * Creates a double-buffered pair for ping-pong simulation passes.
 * Call swap() after writing to ensure the next pass reads the new data.
 */
export function createDoubleBuffer(
  gl: WebGL2RenderingContext,
  width: number,
  height: number
): DoubleBuffer {
  let readBuf = createGLBuffer(gl, width, height);
  let writeBuf = createGLBuffer(gl, width, height);

  return {
    get read()  { return readBuf; },
    get write() { return writeBuf; },
    swap() {
      [readBuf, writeBuf] = [writeBuf, readBuf];
    },
    width,
    height,
  };
}

/**
 * Checks whether the GPU supports float render targets (RGBA16F FBOs).
 * Returns true if EXT_color_buffer_float is available.
 */
export function checkFloatRenderTargetSupport(gl: WebGL2RenderingContext): boolean {
  const ext = gl.getExtension('EXT_color_buffer_float');
  return ext !== null;
}

/**
 * Destroys a single GLBuffer, freeing GPU memory.
 */
export function destroyGLBuffer(gl: WebGL2RenderingContext, buf: GLBuffer): void {
  gl.deleteTexture(buf.texture);
  gl.deleteFramebuffer(buf.fbo);
}

/**
 * Destroys both buffers in a DoubleBuffer pair.
 */
export function destroyDoubleBuffer(
  gl: WebGL2RenderingContext,
  db: DoubleBuffer
): void {
  destroyGLBuffer(gl, db.read);
  destroyGLBuffer(gl, db.write);
}

/**
 * Clears a GLBuffer to all-zero (black).
 * Used to zero pressure / divergence / dye on reset.
 */
export function clearGLBuffer(
  gl: WebGL2RenderingContext,
  buf: GLBuffer
): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, buf.fbo);
  gl.viewport(0, 0, buf.width, buf.height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
