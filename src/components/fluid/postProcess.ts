/**
 * postProcess.ts — Offscreen scene render target + fullscreen quad composite pass.
 *
 * Implements a two-pass post-process pipeline for the fluid simulation:
 *
 *   Pass 1 — Scene render:
 *     The fluid display shader renders into an offscreen RGBA8 framebuffer
 *     (PostProcessTarget) instead of directly to the screen canvas.
 *
 *   Pass 2 — Composite:
 *     A fullscreen quad reads from the scene texture and outputs to the
 *     screen (null framebuffer).  The composite fragment shader is a
 *     passthrough by default, but is architected for effect injection:
 *     swap COMPOSITE_FRAG_SRC for any screen-space effect and recompile
 *     via createPostProcessCompositeProgram().
 *
 * ─── Usage pattern ────────────────────────────────────────────────────────────
 *
 *   // Init (once):
 *   const target  = createPostProcessTarget(gl, canvasW, canvasH);
 *   const program = createPostProcessCompositeProgram(gl);
 *   if (!target || !program) { ... handle failure ... }
 *
 *   // Per-frame:
 *   // 1. Render fluid display into the scene FBO:
 *   renderFluidDisplay(gl, displayProg, quad, dyeTex, palette, w, h,
 *                      prevPalette, blendT, target.fbo);   // ← targetFbo param
 *
 *   // 2. Composite scene texture onto the screen:
 *   renderPostProcessComposite(gl, program, quad, target.texture, w, h);
 *
 *   // On resize:
 *   resizePostProcessTarget(gl, target, newW, newH);
 *
 * ─── Texture format ───────────────────────────────────────────────────────────
 *
 *   Scene target: RGBA8 — stores final sRGB pixel colours after palette
 *   transform + gamma correction.  RGBA8 is universally supported in
 *   WebGL2 without extensions, unlike RGBA16F which requires
 *   EXT_color_buffer_float.  No precision loss for display-ready colours.
 *
 * ─── Effect shader extensibility ──────────────────────────────────────────────
 *
 *   The composite pass exposes:
 *     uniform sampler2D u_scene   — full-scene colour texture
 *     uniform float     u_time    — elapsed seconds (for animated effects)
 *     uniform vec2      u_res     — physical pixel resolution (w, h)
 *     uniform float     u_effect  — blend weight [0=passthrough, 1=full effect]
 *
 *   To add an effect:
 *     1. Write a new GLSL fragment source (300 es) that samples u_scene
 *     2. Call createPostProcessCompositeProgram(gl, myFragSrc)
 *     3. Set u_effect ≠ 0 via renderPostProcessComposite()
 */

import { SolverQuad } from "./fluidSolver";

// ─── GLSL sources ─────────────────────────────────────────────────────────────

/**
 * Shared vertex shader — clip-space passthrough.
 * Outputs v_uv in [0,1]² for the fragment stage.
 */
const COMPOSITE_VERT_SRC = /* glsl */ `#version 300 es
precision highp float;

in  vec2 a_pos;   // clip-space [-1, 1]
out vec2 v_uv;    // texture UV  [0, 1]

void main() {
  v_uv        = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

/**
 * Default composite fragment shader — passthrough.
 *
 * Samples the scene texture at v_uv and outputs directly to the screen.
 * All post-process effect uniforms are declared so callers can always
 * bind them without checking whether the effect is active.
 *
 * Effect injection: replace this source with a screen-space shader and
 * recompile via createPostProcessCompositeProgram(gl, customFragSrc).
 */
export const COMPOSITE_FRAG_SRC = /* glsl */ `#version 300 es
precision highp float;

in  vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_scene;    // full-scene colour capture from Pass 1
uniform float     u_time;     // elapsed seconds — for animated effects
uniform vec2      u_res;      // physical pixel resolution (width, height)
uniform float     u_effect;   // effect blend weight [0=passthrough, 1=full]

void main() {
  // Passthrough: output scene pixel unmodified.
  // Replace with screen-space effect sampling u_scene for custom effects.
  fragColor = texture(u_scene, v_uv);
}
`;

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Offscreen RGBA8 render target for the scene capture pass.
 * Allocated at full viewport resolution; resize via resizePostProcessTarget.
 */
export interface PostProcessTarget {
  /** Framebuffer to bind as the render target for Pass 1 (scene render). */
  fbo: WebGLFramebuffer;
  /**
   * RGBA8 texture containing the scene pixels after Pass 1 completes.
   * Bind as u_scene in the composite program for Pass 2.
   */
  texture: WebGLTexture;
  /** Physical pixel width — must match the canvas buffer width. */
  width: number;
  /** Physical pixel height — must match the canvas buffer height. */
  height: number;
}

/**
 * Compiled composite program with pre-resolved uniform/attribute locations.
 * One instance is sufficient for the lifetime of the GL context.
 */
export interface PostProcessCompositeProgram {
  program: WebGLProgram;
  /** Attribute location: clip-space position (vec2). */
  aPos: number;
  /** Uniform: scene texture sampler (sampler2D). */
  uScene: WebGLUniformLocation;
  /** Uniform: elapsed time in seconds (float). */
  uTime: WebGLUniformLocation;
  /** Uniform: physical resolution vec2(width, height) (vec2). */
  uRes: WebGLUniformLocation;
  /**
   * Uniform: effect blend weight [0=passthrough, 1=full effect] (float).
   * Set to 0.0 for the default passthrough composite.
   */
  uEffect: WebGLUniformLocation;
}

// ─── WebGL helpers ────────────────────────────────────────────────────────────

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("[PostProcess] gl.createShader failed");
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(
      `[PostProcess] Shader compile error (${
        type === gl.VERTEX_SHADER ? "vert" : "frag"
      }):\n${log}`
    );
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vert: WebGLShader,
  frag: WebGLShader
): WebGLProgram {
  const prog = gl.createProgram();
  if (!prog) throw new Error("[PostProcess] gl.createProgram failed");
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`[PostProcess] Program link error:\n${log}`);
  }
  return prog;
}

// ─── PostProcessTarget ────────────────────────────────────────────────────────

/**
 * Allocates an RGBA8 texture + framebuffer pair at the given resolution.
 * Returns null if any GL allocation fails (e.g., OOM, FBO incomplete).
 *
 * @param gl    - Active WebGL2 context (must own the fluid canvas).
 * @param width - Physical pixel width  (CSS width  × DPR).
 * @param height - Physical pixel height (CSS height × DPR).
 */
export function createPostProcessTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number
): PostProcessTarget | null {
  try {
    // ── Allocate RGBA8 texture ───────────────────────────────────────────
    // RGBA8 stores final sRGB pixel values (no HDR needed here).
    // Linear filtering disabled — we sample at exact pixel centres (1:1).
    const texture = gl.createTexture();
    if (!texture) throw new Error("gl.createTexture failed");

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S,     gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T,     gl.CLAMP_TO_EDGE);

    // RGBA8 — universally supported in WebGL2 as a color-renderable format
    // without requiring EXT_color_buffer_float or any other extension.
    gl.texImage2D(
      gl.TEXTURE_2D, 0,
      gl.RGBA8,
      width, height, 0,
      gl.RGBA, gl.UNSIGNED_BYTE,
      null
    );
    gl.bindTexture(gl.TEXTURE_2D, null);

    // ── Allocate framebuffer and attach texture ──────────────────────────
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error("gl.createFramebuffer failed");

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0 // mip level 0
    );

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteTexture(texture);
      gl.deleteFramebuffer(fbo);
      throw new Error(
        `[PostProcess] Scene framebuffer incomplete: 0x${status.toString(16)}`
      );
    }

    return { fbo, texture, width, height };
  } catch (e) {
    console.error("[PostProcess] createPostProcessTarget failed:", e);
    return null;
  }
}

/**
 * Destroys the GPU resources owned by a PostProcessTarget.
 * Safe to call if the target was never successfully created (null check).
 */
export function destroyPostProcessTarget(
  gl: WebGL2RenderingContext,
  target: PostProcessTarget
): void {
  gl.deleteFramebuffer(target.fbo);
  gl.deleteTexture(target.texture);
}

/**
 * Resizes a PostProcessTarget to match a new viewport resolution.
 *
 * Destroys the old texture/FBO and allocates fresh ones at the new size.
 * The target object is mutated in-place — callers do not need to update
 * their references after calling this.
 *
 * Call this inside the canvas resize handler whenever the physical pixel
 * dimensions change (window resize, orientation change, zoom, etc.).
 *
 * @param gl     - Active WebGL2 context.
 * @param target - Existing target to resize (mutated in-place).
 * @param width  - New physical pixel width.
 * @param height - New physical pixel height.
 * @returns true if resize succeeded; false on GL allocation failure.
 */
export function resizePostProcessTarget(
  gl: WebGL2RenderingContext,
  target: PostProcessTarget,
  width: number,
  height: number
): boolean {
  // Skip no-op resize (common during rapid resize events)
  if (target.width === width && target.height === height) return true;

  // Destroy old resources
  destroyPostProcessTarget(gl, target);

  // Reallocate at new size
  const fresh = createPostProcessTarget(gl, width, height);
  if (!fresh) {
    console.error(
      `[PostProcess] resizePostProcessTarget failed at ${width}×${height}`
    );
    return false;
  }

  // Mutate in-place so existing references stay valid
  target.fbo     = fresh.fbo;
  target.texture = fresh.texture;
  target.width   = fresh.width;
  target.height  = fresh.height;

  return true;
}

// ─── PostProcessCompositeProgram ──────────────────────────────────────────────

/**
 * Compiles and links the composite program.
 *
 * @param gl       - Active WebGL2 context.
 * @param fragSrc  - Fragment shader GLSL source.  Defaults to the passthrough
 *                   COMPOSITE_FRAG_SRC.  Pass a custom source to inject effects
 *                   without replacing the rest of the pipeline.
 *
 * @returns Compiled program handle, or null on failure.
 */
export function createPostProcessCompositeProgram(
  gl: WebGL2RenderingContext,
  fragSrc: string = COMPOSITE_FRAG_SRC
): PostProcessCompositeProgram | null {
  try {
    const vert = compileShader(gl, gl.VERTEX_SHADER,   COMPOSITE_VERT_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    const prog = linkProgram(gl, vert, frag);

    // Shaders are no longer needed once linked
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    // Resolve locations — getUniformLocation returns null for inactive/missing
    // uniforms, which we treat as hard errors to catch shader mismatches early.
    const uScene  = gl.getUniformLocation(prog, "u_scene");
    const uTime   = gl.getUniformLocation(prog, "u_time");
    const uRes    = gl.getUniformLocation(prog, "u_res");
    const uEffect = gl.getUniformLocation(prog, "u_effect");

    if (!uScene || !uTime || !uRes || !uEffect) {
      const missing = [
        !uScene  && "u_scene",
        !uTime   && "u_time",
        !uRes    && "u_res",
        !uEffect && "u_effect",
      ]
        .filter(Boolean)
        .join(", ");
      throw new Error(
        `[PostProcess] Missing required uniforms in composite program: ${missing}`
      );
    }

    return {
      program: prog,
      aPos:    gl.getAttribLocation(prog, "a_pos"),
      uScene,
      uTime,
      uRes,
      uEffect,
    };
  } catch (e) {
    console.error("[PostProcess] createPostProcessCompositeProgram failed:", e);
    return null;
  }
}

/**
 * Destroys the compiled composite program's GPU resources.
 */
export function destroyPostProcessCompositeProgram(
  gl: WebGL2RenderingContext,
  prog: PostProcessCompositeProgram
): void {
  gl.deleteProgram(prog.program);
}

// ─── Composite render pass ────────────────────────────────────────────────────

/**
 * Executes Pass 2: composites the scene texture onto the screen.
 *
 * Binds null framebuffer (screen output), sets viewport, draws the
 * fullscreen quad sampling `sceneTexture` via the composite program.
 *
 * @param gl           - Active WebGL2 context.
 * @param prog         - Compiled composite program.
 * @param quad         - Shared fullscreen quad VAO (SolverQuad from fluidSolver).
 * @param sceneTexture - Scene render target texture from Pass 1.
 * @param canvasW      - Physical pixel width  of the output canvas.
 * @param canvasH      - Physical pixel height of the output canvas.
 * @param elapsedSecs  - Time since page load in seconds (drives u_time).
 * @param effectWeight - Effect blend weight [0=passthrough, 1=full].  Default 0.
 */
export function renderPostProcessComposite(
  gl: WebGL2RenderingContext,
  prog: PostProcessCompositeProgram,
  quad: SolverQuad,
  sceneTexture: WebGLTexture,
  canvasW: number,
  canvasH: number,
  elapsedSecs = 0.0,
  effectWeight = 0.0
): void {
  // ── Output to screen ─────────────────────────────────────────────────────
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvasW, canvasH);

  // ── Bind composite program ───────────────────────────────────────────────
  gl.useProgram(prog.program);

  // ── Upload uniforms ──────────────────────────────────────────────────────
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, sceneTexture);
  gl.uniform1i(prog.uScene, 0);

  gl.uniform1f(prog.uTime,   elapsedSecs);
  gl.uniform2f(prog.uRes,    canvasW, canvasH);
  gl.uniform1f(prog.uEffect, effectWeight);

  // ── Draw fullscreen quad ─────────────────────────────────────────────────
  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);
}
