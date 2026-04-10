/**
 * pingPong.ts — Ping-pong framebuffer infrastructure for Gray-Scott simulation
 *
 * Creates two RGBA32F textures and two framebuffers. Each simulation step:
 *   1. Bind write FBO
 *   2. Sample read texture in shader
 *   3. Compute one Gray-Scott integration step
 *   4. Call swap() — flips read/write pointers
 *
 * Texture layout (per texel):
 *   R = U concentration  (food/activator,  0.0–1.0)
 *   G = V concentration  (catalyst/inhibitor, 0.0–1.0)
 *   B = 0.0              (reserved for per-pixel F/k variation in future)
 *   A = 1.0              (unused, present for RGBA alignment)
 *
 * WebGL2 notes:
 *   - RGBA32F requires EXT_color_buffer_float to be renderable.
 *   - Bilinear filtering on float textures requires OES_texture_float_linear;
 *     we default to NEAREST which is universally supported.
 *   - The simulation texture dimensions are fixed at SIM_WIDTH × SIM_HEIGHT
 *     (independent of screen resolution). The display shader upscales to
 *     full-screen with bilinear interpolation — no quality loss.
 */

import { generateInitialState, SIM_WIDTH, SIM_HEIGHT } from "../reaction-diffusion/seeds";

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * A single render target: a texture + the framebuffer that writes into it.
 */
export interface RenderTarget {
  /** RGBA32F texture holding simulation state. */
  texture: WebGLTexture;
  /** Framebuffer with this texture attached as COLOR_ATTACHMENT0. */
  fbo: WebGLFramebuffer;
}

/**
 * The full ping-pong state: two render targets plus the current index.
 *
 * `readIndex` always points to the target that was written LAST
 * (i.e. the one to SAMPLE from). The other index is the write target.
 *
 * After swap(): readIndex flips, so what was just written is now readable.
 */
export interface PingPongState {
  /** Two render targets — index 0 and 1. */
  targets: [RenderTarget, RenderTarget];
  /**
   * Index (0 or 1) of the target to READ from during the next sim step.
   * The complementary index (1 - readIndex) is the WRITE target.
   */
  readIndex: 0 | 1;
  /** Simulation texture width in pixels. */
  width: number;
  /** Simulation texture height in pixels. */
  height: number;
  /**
   * Whether EXT_color_buffer_float is available.
   * True = RGBA32F render targets; False = simulation is disabled.
   */
  floatRenderSupported: boolean;
  /**
   * Whether OES_texture_float_linear is available.
   * Determines if bilinear filtering works on float textures.
   * We use NEAREST regardless — stored for future display shader decisions.
   */
  linearFilterSupported: boolean;
}

// ─── Extension cache ──────────────────────────────────────────────────────────

// Cache extension lookups — getExtension is cheap but idempotent calls
// on every frame would be noise in profiles.
const extCache = new WeakMap<
  WebGL2RenderingContext,
  { float: boolean; linear: boolean }
>();

function getExtensionSupport(gl: WebGL2RenderingContext): {
  float: boolean;
  linear: boolean;
} {
  if (extCache.has(gl)) return extCache.get(gl)!;

  // EXT_color_buffer_float — required to use RGBA32F as a render target.
  // Available on all modern desktop/mobile WebGL2 implementations.
  const floatExt = gl.getExtension("EXT_color_buffer_float");

  // OES_texture_float_linear — enables bilinear filtering on float textures.
  // Not universally available (missing on some mobile GPUs).
  const linearExt = gl.getExtension("OES_texture_float_linear");

  const result = {
    float: floatExt !== null,
    linear: linearExt !== null,
  };

  extCache.set(gl, result);
  return result;
}

// ─── Texture creation ─────────────────────────────────────────────────────────

/**
 * Allocates a single RGBA32F texture of the given dimensions.
 * Uploads initialData if provided; otherwise allocates empty (null data).
 *
 * Filtering is always NEAREST — bilinear on float requires an extension
 * and the simulation is sampled at exact integer texel coordinates anyway.
 * Wrap mode is REPEAT — the simulation domain is toroidal (wraps at edges),
 * so the Laplacian stencil naturally wraps at texture boundaries.
 */
function createSimTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  data: Float32Array | null
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error("[PingPong] Failed to create WebGL texture");

  gl.bindTexture(gl.TEXTURE_2D, tex);

  // RGBA32F — 4 × 32-bit floats per texel = 16 bytes per pixel
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,               // mip level 0 (no mipmaps for RT)
    gl.RGBA32F,      // internal format — full float precision
    width,
    height,
    0,               // border (must be 0 in WebGL)
    gl.RGBA,         // source format
    gl.FLOAT,        // source type
    data             // initial pixel data (null = allocate uninitialized)
  );

  // NEAREST filtering — exact texel reads in simulation shader
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  // REPEAT wrap — toroidal domain (Laplacian wraps at simulation boundaries)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

// ─── Framebuffer creation ─────────────────────────────────────────────────────

/**
 * Creates a framebuffer with the given texture attached as COLOR_ATTACHMENT0.
 * Validates completeness — throws if the FBO is incomplete (driver bug or
 * unsupported format).
 */
function createSimFBO(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture
): WebGLFramebuffer {
  const fbo = gl.createFramebuffer();
  if (!fbo) throw new Error("[PingPong] Failed to create WebGL framebuffer");

  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    texture,
    0 // mip level 0
  );

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(fbo);
    throw new Error(
      `[PingPong] Framebuffer incomplete: 0x${status.toString(16)}. ` +
        "RGBA32F render targets require EXT_color_buffer_float."
    );
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return fbo;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Creates the ping-pong framebuffer infrastructure.
 *
 * - Enables EXT_color_buffer_float (required for RGBA32F FBOs).
 * - Generates deterministic initial simulation state from seeds.ts.
 * - Allocates two textures: texA (with initial data) and texB (empty).
 * - Attaches each to a framebuffer (fboA and fboB).
 * - Returns a PingPongState with readIndex=0 (read from texA first).
 *
 * @param gl     - Active WebGL2 context
 * @param width  - Simulation texture width (default: SIM_WIDTH = 512)
 * @param height - Simulation texture height (default: SIM_HEIGHT = 512)
 * @returns PingPongState, or null if RGBA32F render targets are unsupported
 */
export function createPingPong(
  gl: WebGL2RenderingContext,
  width: number = SIM_WIDTH,
  height: number = SIM_HEIGHT
): PingPongState | null {
  const { float: floatRenderSupported, linear: linearFilterSupported } =
    getExtensionSupport(gl);

  if (!floatRenderSupported) {
    console.warn(
      "[PingPong] EXT_color_buffer_float not available. " +
        "RGBA32F render targets unsupported on this device. " +
        "Falling back to CSS."
    );
    return null;
  }

  // Generate deterministic initial state (U=1 everywhere + biological seed clusters)
  const initialData = generateInitialState(width, height);

  // Target A: seeded with initial state — this is the first READ target.
  // Target B: ALSO seeded with the same initial data (not null) — this
  // ensures both textures hold valid GPU state before the first render tick.
  // If the display shader or any debug code reads the "wrong" texture before
  // the first simulation step, it still returns biologically correct values
  // rather than uninitialized garbage (which could produce NaN or black frames).
  const texA = createSimTexture(gl, width, height, initialData);
  const fboA = createSimFBO(gl, texA);

  const texB = createSimTexture(gl, width, height, initialData);
  const fboB = createSimFBO(gl, texB);

  if (process.env.NODE_ENV === "development") {
    const mb = ((width * height * 4 * 4 * 2) / 1024 / 1024).toFixed(2);
    console.log(
      `[PingPong] Created ${width}×${height} ping-pong targets (${mb} MB VRAM). ` +
        `float=${floatRenderSupported} linear=${linearFilterSupported}`
    );
  }

  return {
    targets: [
      { texture: texA, fbo: fboA },
      { texture: texB, fbo: fboB },
    ],
    readIndex: 0,
    width,
    height,
    floatRenderSupported,
    linearFilterSupported,
  };
}

/**
 * Swaps read/write indices.
 *
 * After each simulation step, call swap() so the just-written target
 * becomes the new read source for the next step.
 *
 * This is a pure pointer flip — zero GPU cost.
 */
export function swapPingPong(state: PingPongState): void {
  state.readIndex = (1 - state.readIndex) as 0 | 1;
}

/**
 * Returns the render target to READ from (sample in the simulation shader).
 * This is the result of the PREVIOUS simulation step.
 */
export function getReadTarget(state: PingPongState): RenderTarget {
  return state.targets[state.readIndex];
}

/**
 * Returns the render target to WRITE to (bind as FBO output in sim shader).
 */
export function getWriteTarget(state: PingPongState): RenderTarget {
  return state.targets[1 - state.readIndex];
}

/**
 * Destroys all GPU resources held by the ping-pong state.
 * Must be called when the simulation is torn down (component unmount, etc.).
 *
 * After this call, the state object is invalid — do not use it.
 */
export function destroyPingPong(
  gl: WebGL2RenderingContext,
  state: PingPongState
): void {
  for (const target of state.targets) {
    gl.deleteFramebuffer(target.fbo);
    gl.deleteTexture(target.texture);
  }

  if (process.env.NODE_ENV === "development") {
    console.log("[PingPong] GPU resources destroyed.");
  }
}

/**
 * Resizes the ping-pong targets to new dimensions.
 *
 * Destroys existing textures/FBOs and reallocates at the new size,
 * re-seeding with fresh initial state. readIndex resets to 0.
 *
 * Call this when the simulation resolution changes (e.g. mobile → desktop
 * upgrade or explicit resolution change via keybinding).
 *
 * @returns New PingPongState, or null if creation fails
 */
export function resizePingPong(
  gl: WebGL2RenderingContext,
  state: PingPongState,
  width: number,
  height: number
): PingPongState | null {
  destroyPingPong(gl, state);
  return createPingPong(gl, width, height);
}

/**
 * Resets the simulation to its initial state without reallocating GPU memory.
 *
 * Re-uploads the initial seed data to target A (the first read target)
 * and clears target B, then resets readIndex to 0.
 *
 * Cheaper than resize — no GPU memory allocation/deallocation.
 * Use this for the "R" keybinding (reset simulation).
 */
export function resetPingPong(
  gl: WebGL2RenderingContext,
  state: PingPongState
): void {
  const initialData = generateInitialState(state.width, state.height);

  // Re-upload initial seed state to BOTH targets.
  // Both textures must hold valid state after reset, not just target A.
  // This mirrors the init path in createPingPong and ensures that the
  // display shader never reads uninitialized GPU memory regardless of
  // which buffer is current.
  for (const target of state.targets) {
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      state.width,
      state.height,
      0,
      gl.RGBA,
      gl.FLOAT,
      initialData
    );
  }

  gl.bindTexture(gl.TEXTURE_2D, null);

  // Reset read pointer to A (index 0)
  state.readIndex = 0;

  if (process.env.NODE_ENV === "development") {
    console.log("[PingPong] Simulation state reset to initial conditions.");
  }
}
