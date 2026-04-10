/**
 * simShader.ts — Gray-Scott Simulation GPU Step
 *
 * Wraps the canonical Gray-Scott compute shader (GRAY_SCOTT_COMPUTE_FRAG from
 * shaders.ts) with WebGL2 program compilation, uniform management, and the
 * sim-step execution functions used by GrayScottScene.
 *
 * Equations (see shaders.ts for full derivation and parameter documentation):
 *   ∂U/∂t = Du·∇²U  −  U·V²  +  F·(1−U)
 *   ∂V/∂t = Dv·∇²V  +  U·V²  −  (F+k)·V
 *
 * Laplacian: 9-point isotropic stencil (better isotropy than 5-point).
 * Wrap: REPEAT texture wrapping creates toroidal boundary conditions.
 * Mic: uMicLevel uniform [0,1] injects spatially-varied V perturbation;
 *      pass 0.0 when mic is denied — no audio reactivity, silent fallback.
 *
 * Usage:
 *   const prog = createSimProgram(gl);
 *   const quad = createFullScreenQuad(gl);
 *   // each frame:
 *   for (let i = 0; i < stepsPerFrame; i++) {
 *     stepSim(gl, prog, quad, pp, params, micLevel);
 *     swapPingPong(pp);
 *   }
 */

import {
  PingPongState,
  getReadTarget,
  getWriteTarget,
  swapPingPong,
} from "./pingPong";

import { GRAY_SCOTT_COMPUTE_FRAG } from "./shaders";

// ─── Vertex Shader Source ────────────────────────────────────────────────────
//
// Minimal passthrough vertex shader — outputs UV coordinates for the
// full-screen quad. Kept local to this module so simShader.ts is self-contained
// for test/isolation purposes. Identical in behaviour to PASSTHROUGH_VERT in
// shaders.ts, but uses `a_pos`/`v_uv` naming to match the existing attribute
// binding in createFullScreenQuad().

const VERT_SRC = /* glsl */`#version 300 es
in vec2 a_pos;
out vec2 vTexCoord;
void main() {
  vTexCoord = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SimProgram {
  program: WebGLProgram;
  /** Location of the position attribute (a_pos in vertex shader). */
  aPos: number;
  /** Uniform locations — cached at program creation, never queried per-frame. */
  uState: WebGLUniformLocation;
  uTexelSize: WebGLUniformLocation;
  uF: WebGLUniformLocation;
  uK: WebGLUniformLocation;
  uDu: WebGLUniformLocation;
  uDv: WebGLUniformLocation;
  uDt: WebGLUniformLocation;
  /**
   * Microphone energy level [0, 1].
   * Injected as spatially-varied V perturbation in the compute shader
   * (see GRAY_SCOTT_COMPUTE_FRAG in shaders.ts for implementation).
   * Pass 0.0 when mic is unavailable — graceful silent fallback.
   */
  uMicLevel: WebGLUniformLocation;
}

export interface SimQuad {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
}

export interface SimParams {
  F: number;
  k: number;
  Du: number;
  Dv: number;
  dt: number;
  /**
   * Microphone energy [0, 1].
   * Passed as uMicLevel to the compute shader for audio-reactive V injection.
   * Defaults to 0.0 (no mic reactivity) — silent fallback when mic denied.
   */
  micLevel?: number;
}

// ─── WebGL Helpers ────────────────────────────────────────────────────────────

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("[SimShader] gl.createShader failed");
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`[SimShader] Shader compile error:\n${info}`);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vert: WebGLShader,
  frag: WebGLShader
): WebGLProgram {
  const prog = gl.createProgram();
  if (!prog) throw new Error("[SimShader] gl.createProgram failed");
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`[SimShader] Program link error:\n${info}`);
  }
  return prog;
}

function requireUniform(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram,
  name: string
): WebGLUniformLocation {
  const loc = gl.getUniformLocation(prog, name);
  if (loc === null)
    throw new Error(`[SimShader] Uniform '${name}' not found in sim program`);
  return loc;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Compiles and links the Gray-Scott simulation shader program.
 *
 * Uses GRAY_SCOTT_COMPUTE_FRAG (from shaders.ts) as the fragment shader —
 * the canonical, fully-documented Gray-Scott reaction-diffusion implementation
 * with 9-point isotropic Laplacian, Euler integration, and mic-level support.
 *
 * Returns null on failure (caller should fall back to CSS).
 */
export function createSimProgram(
  gl: WebGL2RenderingContext
): SimProgram | null {
  try {
    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    // Use the canonical compute shader from shaders.ts — this is the single
    // source of truth for the Gray-Scott GLSL implementation.
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, GRAY_SCOTT_COMPUTE_FRAG);
    const program = linkProgram(gl, vert, frag);
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    // The compute shader uses `uTexture` uniform name (canonical naming).
    // Map to `uState` field on SimProgram for API compatibility.
    return {
      program,
      aPos: gl.getAttribLocation(program, "a_pos"),
      uState:    requireUniform(gl, program, "uTexture"),
      uTexelSize: requireUniform(gl, program, "uTexelSize"),
      uF:        requireUniform(gl, program, "uF"),
      uK:        requireUniform(gl, program, "uK"),
      uDu:       requireUniform(gl, program, "uDu"),
      uDv:       requireUniform(gl, program, "uDv"),
      uDt:       requireUniform(gl, program, "uDt"),
      uMicLevel: requireUniform(gl, program, "uMicLevel"),
    };
  } catch (e) {
    console.error("[SimShader] Failed to create sim program:", e);
    return null;
  }
}

/**
 * Creates a full-screen quad VAO (two triangles covering NDC space).
 * Shared between sim and display passes — both use the same vertex shader.
 */
export function createFullScreenQuad(gl: WebGL2RenderingContext, aPos: number): SimQuad | null {
  try {
    // Two triangles covering [-1,1]×[-1,1]
    // prettier-ignore
    const vertices = new Float32Array([
      -1, -1,   1, -1,   -1,  1,   // lower-left triangle
       1, -1,   1,  1,   -1,  1,   // upper-right triangle
    ]);

    const vbo = gl.createBuffer();
    if (!vbo) throw new Error("createBuffer failed");

    const vao = gl.createVertexArray();
    if (!vao) throw new Error("createVertexArray failed");

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    return { vao, vbo };
  } catch (e) {
    console.error("[SimShader] Failed to create full-screen quad:", e);
    return null;
  }
}

/**
 * Executes one Gray-Scott simulation step (read → sim shader → write).
 *
 * Reads from pp.targets[readIndex], writes to the opposite target.
 * Does NOT call swapPingPong — caller must swap after this returns.
 *
 * @param gl     - Active WebGL2 context
 * @param sp     - Compiled simulation program
 * @param quad   - Full-screen quad geometry
 * @param pp     - Ping-pong state (read/write targets)
 * @param params - Gray-Scott parameters (F, k, Du, Dv, dt)
 */
export function stepSim(
  gl: WebGL2RenderingContext,
  sp: SimProgram,
  quad: SimQuad,
  pp: PingPongState,
  params: SimParams
): void {
  const readTarget = getReadTarget(pp);
  const writeTarget = getWriteTarget(pp);

  // Bind the write FBO — simulation output goes here
  gl.bindFramebuffer(gl.FRAMEBUFFER, writeTarget.fbo);
  gl.viewport(0, 0, pp.width, pp.height);

  gl.useProgram(sp.program);

  // Bind read texture to unit 0 (uTexture in shader → uState field)
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, readTarget.texture);
  gl.uniform1i(sp.uState, 0);

  // Set simulation uniforms — canonical names match GRAY_SCOTT_COMPUTE_FRAG
  gl.uniform2f(sp.uTexelSize, 1.0 / pp.width, 1.0 / pp.height);
  gl.uniform1f(sp.uF, params.F);
  gl.uniform1f(sp.uK, params.k);
  gl.uniform1f(sp.uDu, params.Du);
  gl.uniform1f(sp.uDv, params.Dv);
  gl.uniform1f(sp.uDt, params.dt);
  // Mic level: 0.0 = no audio reactivity (graceful silent fallback)
  gl.uniform1f(sp.uMicLevel, params.micLevel ?? 0.0);

  // Draw full-screen quad (6 vertices, 2 triangles)
  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);

  // Unbind FBO
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

/**
 * Runs N simulation steps in a tight loop, swapping ping-pong after each.
 * Used for warmup bursts and per-frame multi-step integration.
 */
export function runSimSteps(
  gl: WebGL2RenderingContext,
  sp: SimProgram,
  quad: SimQuad,
  pp: PingPongState,
  params: SimParams,
  steps: number
): void {
  for (let i = 0; i < steps; i++) {
    stepSim(gl, sp, quad, pp, params);
    swapPingPong(pp);
  }
}

/**
 * Destroys the simulation program and quad geometry.
 */
export function destroySimProgram(
  gl: WebGL2RenderingContext,
  sp: SimProgram,
  quad: SimQuad
): void {
  gl.deleteProgram(sp.program);
  gl.deleteBuffer(quad.vbo);
  gl.deleteVertexArray(quad.vao);
}
