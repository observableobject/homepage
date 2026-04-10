/**
 * fluidPingPong.ts — GPU texture/framebuffer infrastructure for Navier-Stokes solver
 *
 * The NS solver requires multiple ping-pong texture pairs and single-write
 * scratch textures for intermediate computation stages:
 *
 *   velocity  — ping-pong RGBA32F: R=ux, G=uy  (advected + projected each frame)
 *   pressure  — ping-pong RGBA32F: R=p          (Jacobi iteration ping-pong)
 *   dye       — ping-pong RGBA32F: RGB=color    (advected each frame)
 *   divergence — single  RGBA32F: R=∇·u        (written once before pressure solve)
 *   vorticity  — single  RGBA32F: R=ω          (written once for confinement)
 *
 * Ping-pong pattern: two textures + two FBOs per field.
 * Each solver step reads from index A, writes to index B, then swaps A↔B.
 *
 * All textures use RGBA32F for maximum precision and universal driver support.
 * Requires EXT_color_buffer_float (WebGL2 — available on all modern devices).
 *
 * Initial state is uploaded from CPU data generated in fluidInit.ts:
 *   velocity  ← generateVelocityField()   (rotational vortex IC)
 *   dye       ← generateDyeField()        (banded color IC)
 *   pressure  ← zeros
 *   divergence← zeros (computed by solver first thing)
 *   vorticity ← zeros (computed by solver first thing)
 */

import {
  generateVelocityField,
  generateDyeField,
  generateZeroField,
} from "./fluidInit";

// ─── Resolution ───────────────────────────────────────────────────────────────

/**
 * Desktop simulation grid resolution.
 * 512×512 gives excellent visual quality on desktop GPUs.
 * At 30 Jacobi iterations/frame this is ~30 full-texture passes per frame.
 */
export const SIM_WIDTH_DESKTOP = 512;
export const SIM_HEIGHT_DESKTOP = 512;

/**
 * Mobile simulation grid resolution.
 * Halved from desktop to stay within mobile GPU bandwidth budgets.
 * Still looks great at full screen due to bilinear upscaling in display shader.
 */
export const SIM_WIDTH_MOBILE = 256;
export const SIM_HEIGHT_MOBILE = 256;

/**
 * Returns the appropriate simulation resolution based on device type.
 * Mobile = max viewport dimension ≤ 768px OR navigator.maxTouchPoints > 0.
 */
export function getSimResolution(): { width: number; height: number } {
  if (typeof window === "undefined") {
    return { width: SIM_WIDTH_DESKTOP, height: SIM_HEIGHT_DESKTOP };
  }
  const isMobile =
    window.innerWidth <= 768 ||
    (typeof navigator !== "undefined" && navigator.maxTouchPoints > 1);
  return isMobile
    ? { width: SIM_WIDTH_MOBILE, height: SIM_HEIGHT_MOBILE }
    : { width: SIM_WIDTH_DESKTOP, height: SIM_HEIGHT_DESKTOP };
}

// ─── Types ────────────────────────────────────────────────────────────────────

/** A single GPU render target: texture + framebuffer pair. */
export interface RenderTarget {
  texture: WebGLTexture;
  fbo: WebGLFramebuffer;
}

/** A ping-pong pair with two render targets. readIndex points to the current READ target. */
export interface PingPong {
  targets: [RenderTarget, RenderTarget];
  readIndex: 0 | 1;
}

/**
 * Complete fluid simulation GPU state.
 * All texture dimensions are identical (width × height).
 */
export interface FluidState {
  /** Velocity field ping-pong. R=ux, G=uy, B=0, A=0. Units: grid-cells/step. */
  velocity: PingPong;
  /** Pressure field ping-pong. R=p, GBA=0. Used for Jacobi iteration. */
  pressure: PingPong;
  /** Dye (tracer) field ping-pong. RGB=color, A=1. Advected each frame. */
  dye: PingPong;
  /**
   * Dye predictor scratch texture for MacCormack advection (Sub-AC 3.1c).
   *
   * Holds q̂ = semi-Lagrangian(q^n) — the forward-advected dye field before
   * the MacCormack error-correction step.  Written once per frame and read
   * immediately in the correction pass; no ping-pong needed.
   */
  dyeTemp: RenderTarget;
  /** Divergence scratch texture. R=∇·u. Written once before pressure solve. */
  divergence: RenderTarget;
  /** Vorticity scratch texture. R=ω (curl). Written once per frame for confinement. */
  vorticity: RenderTarget;
  /** Grid width in texels. */
  width: number;
  /** Grid height in texels. */
  height: number;
}

// ─── Extension check ──────────────────────────────────────────────────────────

/** Checks and enables EXT_color_buffer_float. Returns false if unavailable. */
export function enableFloatTextures(gl: WebGL2RenderingContext): boolean {
  const ext = gl.getExtension("EXT_color_buffer_float");
  if (!ext) {
    console.warn(
      "[FluidPingPong] EXT_color_buffer_float unavailable — RGBA32F render targets not supported."
    );
    return false;
  }
  // Also attempt linear filtering extension (enhances display quality, not required)
  gl.getExtension("OES_texture_float_linear");
  return true;
}

// ─── Texture + FBO helpers ────────────────────────────────────────────────────

/**
 * Allocates an RGBA32F texture and uploads optional initial data.
 * Filtering: NEAREST (exact simulation sampling); Wrap: REPEAT (toroidal domain).
 */
function makeTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  data: Float32Array | null,
  linear = false
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error("[FluidPingPong] gl.createTexture failed");

  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA32F,
    width,
    height,
    0,
    gl.RGBA,
    gl.FLOAT,
    data
  );

  const filter = linear ? gl.LINEAR : gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  // REPEAT wrapping → toroidal domain (NS boundary wraps seamlessly)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

/**
 * Creates a framebuffer with texture as COLOR_ATTACHMENT0.
 * Validates completeness — throws on incomplete (driver/format error).
 */
function makeFBO(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture
): WebGLFramebuffer {
  const fbo = gl.createFramebuffer();
  if (!fbo) throw new Error("[FluidPingPong] gl.createFramebuffer failed");

  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    texture,
    0
  );

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(fbo);
    throw new Error(
      `[FluidPingPong] Framebuffer incomplete: 0x${status.toString(16)} ` +
        "(RGBA32F requires EXT_color_buffer_float)"
    );
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return fbo;
}

/**
 * Creates a RenderTarget (texture + FBO pair).
 */
function makeRenderTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  data: Float32Array | null,
  linear = false
): RenderTarget {
  const texture = makeTexture(gl, width, height, data, linear);
  const fbo = makeFBO(gl, texture);
  return { texture, fbo };
}

/**
 * Creates a PingPong pair. Both targets are initialized to the same data
 * so neither target is "garbage" before the first swap.
 */
function makePingPong(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  data: Float32Array,
  linear = false
): PingPong {
  return {
    targets: [
      makeRenderTarget(gl, width, height, data, linear),
      makeRenderTarget(gl, width, height, data, linear),
    ],
    readIndex: 0,
  };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Creates and initializes the complete fluid GPU state.
 *
 * The velocity field is seeded with large-scale rotational vortices
 * (see fluidInit.generateVelocityField for the mathematical construction).
 * This ensures visible rotation from frame 0 — no warmup steps needed.
 *
 * The dye field is seeded with Jupiter-like banded color blobs.
 *
 * Returns null if RGBA32F render targets are not supported.
 */
export function createFluidState(
  gl: WebGL2RenderingContext,
  width: number,
  height: number
): FluidState | null {
  if (!enableFloatTextures(gl)) return null;

  try {
    // ── Generate CPU-side initial data ──────────────────────────────────
    const velData = generateVelocityField(width, height);
    const dyeData = generateDyeField(width, height);
    const zeroData = generateZeroField(width, height);

    // ── Velocity ping-pong ───────────────────────────────────────────────
    // Seeded with rotational vortex field (Sub-AC 2a: visible from frame 0)
    // LINEAR filtering on dye for smooth visual upscaling; NEAREST on velocity/pressure
    const velocity = makePingPong(gl, width, height, velData, false);

    // ── Pressure ping-pong ───────────────────────────────────────────────
    // Starts at zero — Jacobi solver will build up pressure field over ~30 iterations
    const pressure = makePingPong(gl, width, height, zeroData, false);

    // ── Dye ping-pong ────────────────────────────────────────────────────
    // LINEAR filtering — dye is a smooth visual field, bilinear looks better
    const dye = makePingPong(gl, width, height, dyeData, true);

    // ── Dye predictor scratch (MacCormack, Sub-AC 3.1c) ─────────────────
    // Holds q̂ (forward-advected dye) between the two MacCormack passes.
    // Same dims as dye; LINEAR filtering for smooth corrector sampling.
    const dyeTemp = makeRenderTarget(gl, width, height, dyeData, true);

    // ── Divergence scratch ───────────────────────────────────────────────
    // Written once per frame before pressure solve; no ping-pong needed
    const divergence = makeRenderTarget(gl, width, height, zeroData, false);

    // ── Vorticity scratch ────────────────────────────────────────────────
    // Written once per frame before confinement; no ping-pong needed
    const vorticity = makeRenderTarget(gl, width, height, zeroData, false);

    const vramMB = (
      (width * height * 4 * 4 * (2 + 2 + 2 + 2 + 1 + 1)) /
      1024 /
      1024
    ).toFixed(1);

    if (process.env.NODE_ENV === "development") {
      console.log(
        `[FluidPingPong] Created ${width}×${height} fluid state (${vramMB} MB VRAM). ` +
          `velocity: 2 targets, pressure: 2 targets, dye: 2 targets, dyeTemp: 1, scratch: 2`
      );
    }

    return { velocity, pressure, dye, dyeTemp, divergence, vorticity, width, height };
  } catch (e) {
    console.error("[FluidPingPong] Failed to create fluid state:", e);
    return null;
  }
}

/**
 * Swap the read/write indices of a ping-pong pair.
 * Zero GPU cost — pure pointer flip.
 */
export function swapPingPong(pp: PingPong): void {
  pp.readIndex = (1 - pp.readIndex) as 0 | 1;
}

/** Read target (what was written last; the shader SHOULDs sample from this). */
export function getReadTarget(pp: PingPong): RenderTarget {
  return pp.targets[pp.readIndex];
}

/** Write target (what we're writing to THIS step; bound as FBO output). */
export function getWriteTarget(pp: PingPong): RenderTarget {
  return pp.targets[1 - pp.readIndex];
}

/**
 * Destroys all GPU resources in a FluidState.
 * Call on component unmount to free VRAM.
 */
export function destroyFluidState(
  gl: WebGL2RenderingContext,
  state: FluidState
): void {
  const pingPongs = [state.velocity, state.pressure, state.dye];
  for (const pp of pingPongs) {
    for (const t of pp.targets) {
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.texture);
    }
  }

  for (const scratch of [state.dyeTemp, state.divergence, state.vorticity]) {
    gl.deleteFramebuffer(scratch.fbo);
    gl.deleteTexture(scratch.texture);
  }

  if (process.env.NODE_ENV === "development") {
    console.log("[FluidPingPong] GPU resources destroyed.");
  }
}

/**
 * Resets the fluid state to initial conditions without reallocating GPU memory.
 * Re-uploads CPU-generated initial data to all textures.
 * Cheaper than destroy + recreate.
 */
export function resetFluidState(
  gl: WebGL2RenderingContext,
  state: FluidState
): void {
  const { width, height } = state;

  const velData = generateVelocityField(width, height);
  const dyeData = generateDyeField(width, height);
  const zeroData = generateZeroField(width, height);

  const reupload = (target: RenderTarget, data: Float32Array) => {
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA32F,
      width, height, 0, gl.RGBA, gl.FLOAT, data
    );
  };

  for (const t of state.velocity.targets) reupload(t, velData);
  for (const t of state.pressure.targets) reupload(t, zeroData);
  for (const t of state.dye.targets) reupload(t, dyeData);
  reupload(state.dyeTemp, dyeData);
  reupload(state.divergence, zeroData);
  reupload(state.vorticity, zeroData);

  gl.bindTexture(gl.TEXTURE_2D, null);

  state.velocity.readIndex = 0;
  state.pressure.readIndex = 0;
  state.dye.readIndex = 0;

  if (process.env.NODE_ENV === "development") {
    console.log("[FluidPingPong] State reset to initial conditions.");
  }
}
