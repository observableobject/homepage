/**
 * overlayShaders.ts — Shader program boilerplate for the WebGL overlay system.
 *
 * Provides:
 *   1. GLSL source strings — clip-space passthrough vertex shader and no-op
 *      fragment shader for both WebGL2 (GLSL 300 es) and WebGL1 (GLSL 100)
 *      contexts, automatically selected based on the `isWebGL2` flag.
 *
 *   2. Compile/link pipeline — `compileShader`, `linkProgram`, and the
 *      convenience wrapper `buildOverlayProgram` that returns a typed
 *      `OverlayProgramHandle` ready for uniform / attribute binding.
 *
 *   3. `OverlayProgramHandle` — typed container holding the compiled
 *      WebGLProgram plus pre-resolved attribute/uniform locations so
 *      callers never call `getAttribLocation` / `getUniformLocation` at
 *      draw time.
 *
 * Warp shader architecture:
 *   The overlay system renders full-screen quads on OverlayGLCanvas
 *   (z-index 28, above the fluid sim and rocket SVG).  Every overlay
 *   pass follows the same pipeline:
 *
 *     vertex: clip-space quad (a_position: vec2 in [-1, 1])
 *       → varyings: v_uv in [0, 1]
 *     fragment: samples/computes effect, outputs RGBA with premultiplied alpha
 *
 *   Warp-specific fragment shaders are built by replacing OVERLAY_FRAG_SRC
 *   with effect-specific GLSL and calling `buildOverlayProgram` with the
 *   new fragment source.
 *
 * Usage:
 *   const handle = buildOverlayProgram(gl, isWebGL2);
 *   // Later, in rAF draw loop:
 *   gl.useProgram(handle.program);
 *   gl.uniform1f(handle.uniforms.u_time, elapsed);
 *   gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
 *   gl.enableVertexAttribArray(handle.attribs.a_position);
 *   gl.vertexAttribPointer(handle.attribs.a_position, 2, gl.FLOAT, false, 0, 0);
 *   gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
 */

// ─── Shader GLSL sources ──────────────────────────────────────────────────────

/**
 * Vertex shader — WebGL2 (GLSL 300 es).
 *
 * Receives a clip-space position `a_position` in [-1, 1]² and outputs:
 *   - gl_Position in clip space (z=0, w=1)
 *   - v_uv in [0, 1]² for texture lookups in the fragment shader
 *
 * Single attribute layout:
 *   location 0: a_position (vec2, clip-space)
 */
export const OVERLAY_VERT_SRC_300 = /* glsl */ `#version 300 es
precision highp float;

in vec2 a_position;   // clip-space position [-1, 1]
out vec2 v_uv;        // texture-space UV    [ 0, 1]

void main() {
  // Map clip-space [-1, 1] → UV [0, 1] (Y stays in the same direction).
  // The fluid sim and overlay effects share the same UV convention:
  //   (0,0) = bottom-left, (1,1) = top-right.
  v_uv        = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

/**
 * Vertex shader — WebGL1 fallback (GLSL 100).
 *
 * Functionally identical to the 300 es variant; uses the older
 * `attribute` / `varying` keywords required by GLSL ES 1.0.
 */
export const OVERLAY_VERT_SRC_100 = /* glsl */ `
precision highp float;

attribute vec2 a_position;   // clip-space position [-1, 1]
varying   vec2 v_uv;         // texture-space UV    [ 0, 1]

void main() {
  v_uv        = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

/**
 * Fragment shader — WebGL2 (GLSL 300 es) no-op / passthrough.
 *
 * Outputs a fully-transparent black pixel — useful as a starting point
 * for warp effect shaders that progressively override this body.
 *
 * Declares the standard overlay uniforms so warp shaders can add logic
 * without changing the uniform interface:
 *   u_time      — elapsed time in seconds since the rAF loop started
 *   u_resolution — physical canvas dimensions (width, height) in pixels
 *   u_progress   — normalised warp animation progress ∈ [0, 1]
 */
export const OVERLAY_FRAG_SRC_300 = /* glsl */ `#version 300 es
precision highp float;

in  vec2 v_uv;       // UV from vertex shader [0, 1]
out vec4 outColor;   // RGBA output (premultiplied alpha)

// ── Standard overlay uniforms ────────────────────────────────────────────────
// These are declared in the base no-op shader so that downstream warp shaders
// can inject their own effect code without altering the uniform interface.
uniform float u_time;          // elapsed seconds since rAF loop start
uniform vec2  u_resolution;    // physical canvas size in pixels (width, height)
uniform float u_progress;      // warp animation progress ∈ [0.0, 1.0]

void main() {
  // No-op: output fully transparent.
  // Warp shaders replace this body with effect logic while keeping the
  // uniform declarations above.
  outColor = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

/**
 * Fragment shader — WebGL1 fallback (GLSL 100) no-op.
 *
 * Uses `gl_FragColor` instead of a named output, compatible with
 * WebGL (GLSL ES 1.0) contexts (Safari ≤ 14, older Android WebViews).
 */
export const OVERLAY_FRAG_SRC_100 = /* glsl */ `
precision highp float;

varying vec2 v_uv;

uniform float u_time;
uniform vec2  u_resolution;
uniform float u_progress;

void main() {
  // No-op: output fully transparent.
  gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

// ─── Wormhole displacement field shaders ─────────────────────────────────────

/**
 * Wormhole displacement field — fragment shader (WebGL2 / GLSL 300 es).
 *
 * Computes a radial vector displacement field centered on `u_wormhole_origin`.
 * The field is used to drive the hyperspace warp visual: each fragment is
 * displaced radially outward (or inward on collapse) from the wormhole origin
 * with a magnitude shaped by a Gaussian falloff.
 *
 * ── Displacement field math ──────────────────────────────────────────────────
 *
 *   delta     = v_uv − u_wormhole_origin          // vector from origin to fragment
 *   dist      = length(delta)                      // scalar distance from origin
 *   angle     = atan(delta.y, delta.x)             // polar angle (radians)
 *
 *   Gaussian falloff (smooth, bounded support):
 *     falloff   = exp(−dist² / (2 · σ²))           // σ = u_wormhole_sigma
 *     magnitude = u_wormhole_intensity · falloff
 *
 *   Alternative inverse-square falloff (sharper singularity near origin):
 *     magnitude = u_wormhole_intensity / (dist² + ε)
 *     (commented out — toggle by swapping the magnitude line)
 *
 *   displacement = normalize(delta) · magnitude    // radial outward vector
 *
 * ── Visual output ─────────────────────────────────────────────────────────────
 * The fragment colour encodes the warp streaks:
 *   - Luminance driven by displacement magnitude modulated by angular frequency
 *     (streak lines radiating from origin).
 *   - Alpha ramps with u_progress so the effect fades in/out cleanly.
 *   - A subtle aberration tint (blue/white) reinforces the hyperspace aesthetic.
 *
 * ── Uniforms ──────────────────────────────────────────────────────────────────
 *   u_time               — elapsed seconds since rAF loop start
 *   u_resolution         — physical canvas size (width, height) in pixels
 *   u_progress           — warp animation progress ∈ [0.0, 1.0]
 *   u_wormhole_origin    — warp focal point in UV [0,1]² space
 *   u_wormhole_intensity — peak displacement magnitude (try 0.5–2.0)
 *   u_wormhole_sigma     — Gaussian falloff width; larger = wider warp cone (try 0.2–0.6)
 */
export const WORMHOLE_FRAG_SRC_300 = /* glsl */ `#version 300 es
precision highp float;

in  vec2 v_uv;
out vec4 outColor;

// ── Standard overlay uniforms ─────────────────────────────────────────────────
uniform float u_time;
uniform vec2  u_resolution;
uniform float u_progress;      // warp animation progress ∈ [0.0, 1.0]

// ── Wormhole displacement field uniforms ──────────────────────────────────────
/** Focal point of the warp distortion in UV [0,1]² space. */
uniform vec2  u_wormhole_origin;
/** Peak displacement magnitude — controls how strongly fragments are pulled. */
uniform float u_wormhole_intensity;
/** Gaussian falloff width — controls the spatial extent of the warp cone.
 *  Smaller values produce a tight pinhole; larger values spread the distortion. */
uniform float u_wormhole_sigma;

// ── Streak count (baked constant — tune aesthetically) ─────────────────────
// Number of radial streak lines emanating from the wormhole origin.
const float STREAK_COUNT = 16.0;
// Small epsilon to avoid divide-by-zero at the origin singularity.
const float EPSILON = 1e-5;

void main() {
  // ── 1. Compute displacement vector field ────────────────────────────────────
  // delta: vector from wormhole origin to this fragment in UV space.
  // dist:  scalar distance.  angle: polar angle (used for streak modulation).
  vec2  delta = v_uv - u_wormhole_origin;
  float dist  = length(delta);
  float angle = atan(delta.y, delta.x);   // ∈ [-π, π]

  // Gaussian radial falloff — smooth bell curve centred on origin.
  // σ² = sigma² prevents a hard edge and keeps field differentiable everywhere.
  float sigma2  = u_wormhole_sigma * u_wormhole_sigma;
  float falloff = exp(-(dist * dist) / (2.0 * sigma2));

  // Displacement magnitude from Gaussian field.
  // ── Swap to inverse-square variant by replacing the line below: ────────────
  //   float magnitude = u_wormhole_intensity / (dist * dist + EPSILON);
  float magnitude = u_wormhole_intensity * falloff;

  // Normalised radial outward direction (safe against zero-length at origin).
  vec2 radialDir   = delta / max(dist, EPSILON);
  // Full displacement vector in UV space.
  vec2 displacement = radialDir * magnitude;  // radial outward displacement

  // ── 2. Streak modulation ─────────────────────────────────────────────────
  // Angular frequency creates STREAK_COUNT evenly-spaced radial lines.
  // sin² maps smoothly between 0 and 1 without harsh discontinuities.
  float streakPhase = sin(angle * STREAK_COUNT * 0.5 + u_time * 2.0);
  float streakMask  = streakPhase * streakPhase; // ∈ [0, 1], always non-negative

  // Combine displacement magnitude with streak mask for luminance.
  // clamp guards against overly bright or negative values.
  float luminance = clamp(magnitude * streakMask * 2.0, 0.0, 1.0);

  // Radial distance falloff for centre glow: bright near origin, fades outward.
  float glow = falloff * 0.6;

  // ── 3. Colour — blue-white hyperspace tint ─────────────────────────────────
  // Streak lines: cool blue-white.  Core glow: hot white.
  vec3 streakColour = vec3(0.55, 0.75, 1.0) * luminance;
  vec3 glowColour   = vec3(0.85, 0.92, 1.0) * glow;
  vec3 colour       = streakColour + glowColour;

  // ── 4. Alpha — ramp with u_progress so effect fades in/out ─────────────────
  // Ease-in for entry (progress 0→1), ease-out for exit (1→0 on reverse).
  float alpha = u_progress * (magnitude + glow) * 2.5;
  alpha = clamp(alpha, 0.0, 0.95);  // never fully opaque — let fluid show through

  outColor = vec4(colour * alpha, alpha);  // premultiplied alpha
}
`;

/**
 * Wormhole displacement field — fragment shader (WebGL1 / GLSL ES 1.0 fallback).
 *
 * Functionally identical to WORMHOLE_FRAG_SRC_300; uses `gl_FragColor` and
 * `varying` keyword required by GLSL ES 1.0 (Safari ≤ 14, older Android).
 *
 * See WORMHOLE_FRAG_SRC_300 for full documentation of the displacement math
 * and uniform interface.
 */
export const WORMHOLE_FRAG_SRC_100 = /* glsl */ `
precision highp float;

varying vec2 v_uv;

uniform float u_time;
uniform vec2  u_resolution;
uniform float u_progress;

uniform vec2  u_wormhole_origin;
uniform float u_wormhole_intensity;
uniform float u_wormhole_sigma;

const float STREAK_COUNT = 16.0;
const float EPSILON = 1.0e-5;

void main() {
  vec2  delta = v_uv - u_wormhole_origin;
  float dist  = length(delta);
  float angle = atan(delta.y, delta.x);

  float sigma2  = u_wormhole_sigma * u_wormhole_sigma;
  float falloff = exp(-(dist * dist) / (2.0 * sigma2));

  // Gaussian displacement magnitude.
  // Swap to inverse-square: u_wormhole_intensity / (dist * dist + EPSILON)
  float magnitude = u_wormhole_intensity * falloff;

  vec2 radialDir    = delta / max(dist, EPSILON);
  vec2 displacement = radialDir * magnitude;

  float streakPhase = sin(angle * STREAK_COUNT * 0.5 + u_time * 2.0);
  float streakMask  = streakPhase * streakPhase;
  float luminance   = clamp(magnitude * streakMask * 2.0, 0.0, 1.0);
  float glow        = falloff * 0.6;

  vec3 streakColour = vec3(0.55, 0.75, 1.0) * luminance;
  vec3 glowColour   = vec3(0.85, 0.92, 1.0) * glow;
  vec3 colour       = streakColour + glowColour;

  float alpha = u_progress * (magnitude + glow) * 2.5;
  alpha = clamp(alpha, 0.0, 0.95);

  gl_FragColor = vec4(colour * alpha, alpha);
}
`;

// ─── Compile / link pipeline ──────────────────────────────────────────────────

/**
 * Compile a single GLSL shader stage.
 *
 * @param gl        - Active WebGL rendering context (WebGL1 or WebGL2).
 * @param type      - `gl.VERTEX_SHADER` or `gl.FRAGMENT_SHADER`.
 * @param src       - GLSL source string.
 * @param label     - Human-readable name used in error messages.
 * @returns The compiled WebGLShader, or null on compile failure.
 *
 * On failure: logs the full GLSL info log and deletes the shader object
 * to avoid leaking GPU resources.
 */
export function compileShader(
  gl: WebGL2RenderingContext | WebGLRenderingContext,
  type: number,
  src: string,
  label: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) {
    console.error(`[overlayShaders] gl.createShader failed for "${label}".`);
    return null;
  }

  gl.shaderSource(shader, src);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? "(no info log)";
    console.error(
      `[overlayShaders] Shader compile error in "${label}":\n${info}`
    );
    gl.deleteShader(shader);
    return null;
  }

  return shader;
}

/**
 * Link a WebGL program from pre-compiled vertex and fragment shader objects.
 *
 * @param gl   - Active WebGL rendering context.
 * @param vert - Compiled vertex shader (from compileShader).
 * @param frag - Compiled fragment shader (from compileShader).
 * @returns The linked WebGLProgram, or null on link failure.
 *
 * On failure: logs the program info log and deletes the program object.
 * The caller-supplied shaders are NOT deleted here — the caller may want
 * to reuse them or handle cleanup itself.
 */
export function linkProgram(
  gl: WebGL2RenderingContext | WebGLRenderingContext,
  vert: WebGLShader,
  frag: WebGLShader
): WebGLProgram | null {
  const program = gl.createProgram();
  if (!program) {
    console.error("[overlayShaders] gl.createProgram failed.");
    return null;
  }

  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? "(no info log)";
    console.error(`[overlayShaders] Program link error:\n${info}`);
    gl.deleteProgram(program);
    return null;
  }

  return program;
}

// ─── Program handle ───────────────────────────────────────────────────────────

/**
 * Standard attribute locations for every overlay shader program.
 *
 * Pre-resolved at build time via `getAttribLocation` so draw calls can
 * reference locations without redundant GL round-trips.
 */
export interface OverlayAttribLocations {
  /** Clip-space position [-1, 1]² — vertex attribute 0. */
  a_position: number;
}

/**
 * Standard uniform locations for every overlay shader program.
 *
 * `null` means the uniform was not found in the linked program — this is
 * expected for no-op stubs and does NOT indicate an error.  Callers
 * should guard: `if (handle.uniforms.u_time !== null) gl.uniform1f(...)`.
 */
export interface OverlayUniformLocations {
  /** Elapsed seconds since rAF loop start. */
  u_time: WebGLUniformLocation | null;
  /** Physical canvas dimensions (width, height) in pixels. */
  u_resolution: WebGLUniformLocation | null;
  /** Warp animation progress ∈ [0.0, 1.0]. */
  u_progress: WebGLUniformLocation | null;
}

/**
 * Extended uniform locations for the wormhole displacement field shader.
 *
 * Inherits the three standard overlay uniforms and adds the three uniforms
 * that parameterise the radial displacement field.
 *
 * Recommended default values:
 *   u_wormhole_origin    → vec2(0.5, 0.5)  — screen centre
 *   u_wormhole_intensity → 1.0             — moderate warp pull
 *   u_wormhole_sigma     → 0.35            — wide-ish gaussian cone
 */
export interface WormholeUniformLocations extends OverlayUniformLocations {
  /**
   * Focal point of the displacement field in UV [0,1]² space.
   * Set to the rocket's normalised screen position when triggering a warp.
   */
  u_wormhole_origin: WebGLUniformLocation | null;
  /**
   * Peak displacement magnitude — scales the radial vector field.
   * Range 0.0–3.0; values >2.0 produce extreme tunnel-vision distortion.
   */
  u_wormhole_intensity: WebGLUniformLocation | null;
  /**
   * Gaussian falloff width (σ) in UV space.
   * Controls the radial extent of the warp cone:
   *   0.1 → tight pinhole   0.35 → medium cone   0.7 → wide field
   */
  u_wormhole_sigma: WebGLUniformLocation | null;
}

/**
 * Compiled overlay shader program plus pre-resolved attribute/uniform handles.
 *
 * Pass this to draw functions instead of carrying the raw WebGLProgram to
 * avoid calling getAttribLocation / getUniformLocation on the hot path.
 */
export interface OverlayProgramHandle {
  /** The linked WebGLProgram object — bind with gl.useProgram(handle.program). */
  program: WebGLProgram;
  /** Pre-resolved attribute locations (integers ≥ 0, or -1 if not found). */
  attribs: OverlayAttribLocations;
  /** Pre-resolved uniform locations (WebGLUniformLocation or null if not found). */
  uniforms: OverlayUniformLocations;
  /**
   * True when the program was compiled from #version 300 es sources (WebGL2).
   * False for the GLSL 100 WebGL1 fallback path.
   */
  isWebGL2: boolean;
}

/**
 * Compiled wormhole displacement field shader program.
 *
 * Extends OverlayProgramHandle with the three wormhole-specific uniform
 * locations pre-resolved so the hot draw path never calls
 * `getUniformLocation`.
 */
export interface WormholeProgramHandle extends OverlayProgramHandle {
  /** Wormhole-specific uniform locations (superset of base overlay uniforms). */
  uniforms: WormholeUniformLocations;
}

// ─── Convenience builder ──────────────────────────────────────────────────────

/**
 * Build an overlay shader program with the standard passthrough vertex shader.
 *
 * Automatically selects the correct GLSL version based on `isWebGL2`:
 *   - true  → #version 300 es sources (WebGL2 / GLSL ES 3.0)
 *   - false → GLSL 100 sources        (WebGL1 / GLSL ES 1.0 fallback)
 *
 * The caller may provide a custom fragment shader source to implement
 * warp/hyperspace effects.  Omit `fragSrc` to use the built-in no-op
 * fragment shader (useful for testing the pipeline without an effect).
 *
 * @param gl        - Active WebGL rendering context.
 * @param isWebGL2  - True if the context is WebGL2.
 * @param fragSrc   - Optional custom fragment shader source.
 *                    Defaults to the no-op passthrough for the selected GLSL version.
 * @returns OverlayProgramHandle on success, null on compile/link failure.
 *
 * @example
 * // No-op passthrough (pipeline test):
 * const handle = buildOverlayProgram(gl, isWebGL2);
 *
 * // Custom warp effect fragment:
 * const handle = buildOverlayProgram(gl, isWebGL2, MY_WARP_FRAG_SRC);
 */
export function buildOverlayProgram(
  gl: WebGL2RenderingContext | WebGLRenderingContext,
  isWebGL2: boolean,
  fragSrc?: string
): OverlayProgramHandle | null {
  // ── Select GLSL sources based on context version ──────────────────────────
  const vertSrc = isWebGL2 ? OVERLAY_VERT_SRC_300 : OVERLAY_VERT_SRC_100;
  const resolvedFragSrc =
    fragSrc ?? (isWebGL2 ? OVERLAY_FRAG_SRC_300 : OVERLAY_FRAG_SRC_100);

  // ── Compile vertex shader ─────────────────────────────────────────────────
  const vert = compileShader(
    gl,
    gl.VERTEX_SHADER,
    vertSrc,
    `overlay-vert (${isWebGL2 ? "300es" : "100"})`
  );
  if (!vert) return null;

  // ── Compile fragment shader ───────────────────────────────────────────────
  const frag = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    resolvedFragSrc,
    `overlay-frag (${isWebGL2 ? "300es" : "100"})`
  );
  if (!frag) {
    gl.deleteShader(vert);
    return null;
  }

  // ── Link program ──────────────────────────────────────────────────────────
  const program = linkProgram(gl, vert, frag);

  // Shaders are no longer needed after linking — free GPU resources.
  gl.deleteShader(vert);
  gl.deleteShader(frag);

  if (!program) return null;

  // ── Resolve attribute locations ───────────────────────────────────────────
  const attribs: OverlayAttribLocations = {
    a_position: gl.getAttribLocation(program, "a_position"),
  };

  if (attribs.a_position === -1) {
    console.warn(
      "[overlayShaders] a_position attribute not found in linked program. " +
      "Check that the vertex shader declares `in vec2 a_position` (300 es) " +
      "or `attribute vec2 a_position` (100)."
    );
  }

  // ── Resolve uniform locations ─────────────────────────────────────────────
  const uniforms: OverlayUniformLocations = {
    u_time:       gl.getUniformLocation(program, "u_time"),
    u_resolution: gl.getUniformLocation(program, "u_resolution"),
    u_progress:   gl.getUniformLocation(program, "u_progress"),
  };

  if (process.env.NODE_ENV === "development") {
    const missing = (Object.keys(uniforms) as (keyof OverlayUniformLocations)[])
      .filter((k) => uniforms[k] === null)
      .join(", ");
    if (missing) {
      // Expected for the no-op stub — the inactive uniforms are optimised out.
      console.debug(
        `[overlayShaders] Uniforms not active in program (may be optimised out by driver): ${missing}`
      );
    }
  }

  return { program, attribs, uniforms, isWebGL2 };
}

// ─── Wormhole program builder ─────────────────────────────────────────────────

/**
 * Build the wormhole displacement field shader program.
 *
 * Compiles the wormhole-specific fragment shader (WORMHOLE_FRAG_SRC_300 or
 * WORMHOLE_FRAG_SRC_100) paired with the standard passthrough vertex shader,
 * then resolves ALL uniform locations — both the base overlay set and the
 * three wormhole-specific displacement uniforms — into a WormholeProgramHandle.
 *
 * Caller responsibilities:
 *   1. Call once at GL context ready (not inside rAF).
 *   2. Each frame: gl.useProgram(handle.program), then set uniforms.
 *   3. Bind the quad VBO, enableVertexAttribArray, drawArrays(TRIANGLE_STRIP, 0, 4).
 *   4. On context loss: discard handle and rebuild after context restore.
 *
 * Typical per-frame uniform update:
 * ```ts
 * const h = handle;
 * gl.useProgram(h.program);
 * if (h.uniforms.u_time)               gl.uniform1f(h.uniforms.u_time, elapsed);
 * if (h.uniforms.u_resolution)         gl.uniform2f(h.uniforms.u_resolution, w, h_px);
 * if (h.uniforms.u_progress)           gl.uniform1f(h.uniforms.u_progress, progress);
 * if (h.uniforms.u_wormhole_origin)    gl.uniform2f(h.uniforms.u_wormhole_origin, ox, oy);
 * if (h.uniforms.u_wormhole_intensity) gl.uniform1f(h.uniforms.u_wormhole_intensity, 1.0);
 * if (h.uniforms.u_wormhole_sigma)     gl.uniform1f(h.uniforms.u_wormhole_sigma, 0.35);
 * ```
 *
 * @param gl       - Active WebGL rendering context (WebGL2 or WebGL1 fallback).
 * @param isWebGL2 - True if the context is WebGL2 (selects GLSL 300 es source).
 * @returns WormholeProgramHandle on success, null on compile/link failure.
 */
export function buildWormholeProgram(
  gl: WebGL2RenderingContext | WebGLRenderingContext,
  isWebGL2: boolean
): WormholeProgramHandle | null {
  // ── Select GLSL sources ─────────────────────────────────────────────────────
  const vertSrc = isWebGL2 ? OVERLAY_VERT_SRC_300 : OVERLAY_VERT_SRC_100;
  const fragSrc = isWebGL2 ? WORMHOLE_FRAG_SRC_300 : WORMHOLE_FRAG_SRC_100;

  // ── Compile vertex shader ───────────────────────────────────────────────────
  const vert = compileShader(
    gl,
    gl.VERTEX_SHADER,
    vertSrc,
    `wormhole-vert (${isWebGL2 ? "300es" : "100"})`
  );
  if (!vert) return null;

  // ── Compile wormhole fragment shader ────────────────────────────────────────
  const frag = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    fragSrc,
    `wormhole-frag (${isWebGL2 ? "300es" : "100"})`
  );
  if (!frag) {
    gl.deleteShader(vert);
    return null;
  }

  // ── Link program ────────────────────────────────────────────────────────────
  const program = linkProgram(gl, vert, frag);

  // Compiled shader objects not needed after link — release GPU resources.
  gl.deleteShader(vert);
  gl.deleteShader(frag);

  if (!program) return null;

  // ── Resolve attribute locations ─────────────────────────────────────────────
  const attribs: OverlayAttribLocations = {
    a_position: gl.getAttribLocation(program, "a_position"),
  };

  if (attribs.a_position === -1) {
    console.warn(
      "[overlayShaders] wormhole program: a_position not found. " +
      "Vertex shader must declare `in vec2 a_position` (300 es) or " +
      "`attribute vec2 a_position` (100)."
    );
  }

  // ── Resolve standard overlay uniforms ───────────────────────────────────────
  const baseUniforms: OverlayUniformLocations = {
    u_time:       gl.getUniformLocation(program, "u_time"),
    u_resolution: gl.getUniformLocation(program, "u_resolution"),
    u_progress:   gl.getUniformLocation(program, "u_progress"),
  };

  // ── Resolve wormhole displacement field uniforms ─────────────────────────────
  const wormholeUniforms: Omit<WormholeUniformLocations, keyof OverlayUniformLocations> = {
    u_wormhole_origin:    gl.getUniformLocation(program, "u_wormhole_origin"),
    u_wormhole_intensity: gl.getUniformLocation(program, "u_wormhole_intensity"),
    u_wormhole_sigma:     gl.getUniformLocation(program, "u_wormhole_sigma"),
  };

  const uniforms: WormholeUniformLocations = { ...baseUniforms, ...wormholeUniforms };

  // ── Dev-mode diagnostics ─────────────────────────────────────────────────────
  if (process.env.NODE_ENV === "development") {
    const missing = (Object.keys(uniforms) as (keyof WormholeUniformLocations)[])
      .filter((k) => uniforms[k] === null)
      .join(", ");
    if (missing) {
      console.warn(
        `[overlayShaders] wormhole program: uniforms not active (may be ` +
        `optimised out if u_progress=0): ${missing}`
      );
    } else {
      console.debug(
        "[overlayShaders] wormhole program compiled successfully — all uniforms active."
      );
    }
  }

  return { program, attribs, uniforms, isWebGL2 };
}
