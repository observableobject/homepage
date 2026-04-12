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

// ═══════════════════════════════════════════════════════════════════════════════
// ─── Space-bending geometry distortion ───────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════
//
// The wormhole displacement field above operates entirely in the fragment shader:
// screen-space UV offsets produce visual streaks but the underlying mesh stays
// flat.  This section adds TRUE vertex-level mesh curvature by:
//
//   1. Subdividing the fullscreen quad into an N×N grid mesh.
//   2. In the vertex shader, displacing each grid vertex radially toward the
//      wormhole origin using the same Gaussian field as the fragment shader.
//   3. Passing BOTH the original UV (v_uv) and the warped UV (v_warped_uv) to
//      the fragment shader so the streak/glow effects are computed relative to
//      the bent geometry — guaranteeing visual coherence between the two passes.
//
// The result: the screen physically folds toward the wormhole mouth, and the
// hyperspace streaks emanate from the correct warped geometry rather than a
// flat plane.
//
// ── Coordination contract ────────────────────────────────────────────────────
//
//   Both the vertex warp and the fragment streak/glow use the identical Gaussian
//   formula:
//       falloff   = exp(-dist^2 / (2*sigma^2))
//       magnitude = u_wormhole_intensity * falloff * u_progress
//
//   The vertex warp applies VERTEX_WARP_SCALE (0.25) to keep corners in frame;
//   the fragment uses the full magnitude for streaks.
//   Fragment receives v_warped_uv = post-displacement UV, so the delta-to-origin
//   in the fragment is measured in warped space — the streak angle tracks the
//   bent geometry, not the original flat quad.
//
// ── Mesh topology ────────────────────────────────────────────────────────────
//   buildWarpMesh(subdivisions) -> WarpMesh
//
//   subdivisions=16 -> 17x17=289 vertices, 16x16x6=1536 indices
//   Draw with: gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0)
// ─────────────────────────────────────────────────────────────────────────────

// ─── Warp geometry vertex shader — WebGL2 (GLSL 300 es) ──────────────────────

/**
 * Warp geometry vertex shader — WebGL2 / GLSL 300 es.
 *
 * Displaces each vertex of the subdivided grid mesh radially toward the
 * wormhole origin using the same Gaussian field used by the fragment shader.
 *
 * Outputs two UV varyings for fragment coherence:
 *   v_uv        — original pre-warp UV [0,1]^2 (straight mapping from a_position)
 *   v_warped_uv — UV derived from the warped NDC position (post-displacement)
 *
 * The fragment shader uses v_warped_uv as the base for its streak/glow
 * calculations so both effects originate from the same geometric point,
 * eliminating visual decoupling between mesh bend and screen-space distortion.
 *
 * Uniforms (must match WormholeUniformLocations):
 *   u_progress           — [0,1] scales total warp amplitude
 *   u_wormhole_origin    — focal point in UV [0,1]^2
 *   u_wormhole_intensity — peak displacement magnitude
 *   u_wormhole_sigma     — Gaussian falloff width (sigma) in UV space
 *
 * VERTEX_WARP_SCALE (0.25):
 *   Keeps corners anchored near the viewport edges even at high intensity.
 *   The fragment adds its own full-magnitude UV stretch on top.
 */
export const WARP_GEOM_VERT_SRC_300 = /* glsl */ `#version 300 es
precision highp float;

in vec2 a_position;   // NDC position in [-1, 1]^2

out vec2 v_uv;        // original UV [0, 1]^2  (pre-warp)
out vec2 v_warped_uv; // UV of warped position (coherent base for frag effects)

uniform float u_progress;
uniform vec2  u_wormhole_origin;
uniform float u_wormhole_intensity;
uniform float u_wormhole_sigma;
uniform float u_time;

const float VERTEX_WARP_SCALE = 0.25;
const float EPSILON            = 1.0e-5;

void main() {
  // 1. Original UV from NDC position
  vec2 uv = a_position * 0.5 + 0.5;
  v_uv = uv;

  // 2. Gaussian displacement field — same formula as fragment shader
  vec2  delta   = uv - u_wormhole_origin;
  float dist    = length(delta);
  float sigma2  = u_wormhole_sigma * u_wormhole_sigma;
  float falloff = exp(-(dist * dist) / (2.0 * sigma2));

  // Magnitude gated by progress — no bend at rest
  float mag = u_wormhole_intensity * falloff * u_progress * VERTEX_WARP_SCALE;

  // 3. Radial inward pull — vertices suck toward wormhole origin
  vec2 radialDir  = delta / max(dist, EPSILON);
  vec2 uvPull     = -radialDir * mag;

  // UV displacement to NDC: UV units x 2 = NDC units
  vec2 warpedNDC  = a_position + uvPull * 2.0;

  // 4. Warped UV — what UV this vertex maps to after geometric deformation
  // Fragment shader uses this as coherent base for streak/glow calculations
  v_warped_uv = warpedNDC * 0.5 + 0.5;

  // 5. Output displaced clip-space position
  gl_Position = vec4(warpedNDC, 0.0, 1.0);
}
`;

/**
 * Warp geometry vertex shader — WebGL1 / GLSL ES 1.0 fallback.
 *
 * Functionally identical to WARP_GEOM_VERT_SRC_300; uses attribute/varying
 * keywords required by GLSL ES 1.0 (Safari <= 14, older Android WebViews).
 */
export const WARP_GEOM_VERT_SRC_100 = /* glsl */ `
precision highp float;

attribute vec2 a_position;

varying vec2 v_uv;
varying vec2 v_warped_uv;

uniform float u_progress;
uniform vec2  u_wormhole_origin;
uniform float u_wormhole_intensity;
uniform float u_wormhole_sigma;
uniform float u_time;

const float VERTEX_WARP_SCALE = 0.25;
const float EPSILON            = 1.0e-5;

void main() {
  vec2 uv = a_position * 0.5 + 0.5;
  v_uv = uv;

  vec2  delta   = uv - u_wormhole_origin;
  float dist    = length(delta);
  float sigma2  = u_wormhole_sigma * u_wormhole_sigma;
  float falloff = exp(-(dist * dist) / (2.0 * sigma2));

  float mag       = u_wormhole_intensity * falloff * u_progress * VERTEX_WARP_SCALE;
  vec2 radialDir  = delta / max(dist, EPSILON);
  vec2 uvPull     = -radialDir * mag;
  vec2 warpedNDC  = a_position + uvPull * 2.0;

  v_warped_uv = warpedNDC * 0.5 + 0.5;
  gl_Position = vec4(warpedNDC, 0.0, 1.0);
}
`;

// ─── Warp geometry fragment shader — WebGL2 (GLSL 300 es) ────────────────────

/**
 * Warp geometry fragment shader — WebGL2 / GLSL 300 es.
 *
 * Coordinated with the warp geometry vertex shader:
 *   - Receives v_warped_uv (UV of the geometrically displaced vertex) and
 *     v_uv (original UV).
 *   - Computes streaks and glow relative to v_warped_uv so the visual effects
 *     trace the bent mesh, not the original flat quad.
 *   - Adds a curvature highlight term driven by |v_warped_uv - v_uv| to
 *     accent the most bent regions of the mesh — brighter where warp is
 *     strongest.
 *
 * Visual layers:
 *   streakColour    — radial lines from wormhole origin, blue-white
 *   glowColour      — Gaussian glow around origin, warm white
 *   curvColour      — event-horizon fold accent, electric blue
 *
 * Coherence guarantee:
 *   Both vertex displacement and fragment delta-to-origin use identical
 *   Gaussian parameters.  Fragment streak phase is computed from v_warped_uv
 *   so streak lines always align with the bent geometry.
 */
export const WARP_GEOM_FRAG_SRC_300 = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;        // original (pre-warp) UV  [0, 1]^2
in vec2 v_warped_uv; // warped UV (post vertex displacement) [0, 1]^2

out vec4 outColor;

uniform float u_time;
uniform vec2  u_resolution;
uniform float u_progress;
uniform vec2  u_wormhole_origin;
uniform float u_wormhole_intensity;
uniform float u_wormhole_sigma;

const float STREAK_COUNT = 16.0;
const float EPSILON       = 1.0e-5;

void main() {
  // 1. Displacement field measured from WARPED position
  // Streaks track the bent geometry, not the original flat quad
  vec2  delta  = v_warped_uv - u_wormhole_origin;
  float dist   = length(delta);
  float angle  = atan(delta.y, delta.x);

  float sigma2  = u_wormhole_sigma * u_wormhole_sigma;
  float falloff = exp(-(dist * dist) / (2.0 * sigma2));
  float magnitude = u_wormhole_intensity * falloff;

  // 2. Radial streak modulation — STREAK_COUNT lines, animated with u_time
  float streakPhase = sin(angle * STREAK_COUNT * 0.5 + u_time * 2.0);
  float streakMask  = streakPhase * streakPhase;
  float luminance   = clamp(magnitude * streakMask * 2.0, 0.0, 1.0);
  float glow        = falloff * 0.6;

  // 3. Curvature highlight — bright ring where mesh bend is maximal
  // v_warped_uv diverges from v_uv proportionally to vertex displacement
  float warpDelta  = length(v_warped_uv - v_uv);
  float curvature  = clamp(warpDelta * 10.0, 0.0, 1.0);
  float curvRing   = smoothstep(0.0, 1.0, curvature) * (1.0 - curvature * 0.5);

  // 4. Colour
  vec3 streakColour = vec3(0.55, 0.75, 1.00) * luminance;
  vec3 glowColour   = vec3(0.85, 0.92, 1.00) * glow;
  vec3 curvColour   = vec3(0.40, 0.65, 1.00) * curvRing * 0.5;
  vec3 colour       = streakColour + glowColour + curvColour;

  // 5. Alpha — ramp with progress, never fully opaque
  float alpha = u_progress * (magnitude + glow + curvRing * 0.4) * 2.5;
  alpha = clamp(alpha, 0.0, 0.95);

  outColor = vec4(colour * alpha, alpha);
}
`;

/**
 * Warp geometry fragment shader — WebGL1 / GLSL ES 1.0 fallback.
 * Functionally identical to WARP_GEOM_FRAG_SRC_300; uses gl_FragColor
 * and varying keywords required by GLSL ES 1.0.
 */
export const WARP_GEOM_FRAG_SRC_100 = /* glsl */ `
precision highp float;

varying vec2 v_uv;
varying vec2 v_warped_uv;

uniform float u_time;
uniform vec2  u_resolution;
uniform float u_progress;
uniform vec2  u_wormhole_origin;
uniform float u_wormhole_intensity;
uniform float u_wormhole_sigma;

const float STREAK_COUNT = 16.0;
const float EPSILON       = 1.0e-5;

void main() {
  vec2  delta  = v_warped_uv - u_wormhole_origin;
  float dist   = length(delta);
  float angle  = atan(delta.y, delta.x);

  float sigma2    = u_wormhole_sigma * u_wormhole_sigma;
  float falloff   = exp(-(dist * dist) / (2.0 * sigma2));
  float magnitude = u_wormhole_intensity * falloff;

  float streakPhase = sin(angle * STREAK_COUNT * 0.5 + u_time * 2.0);
  float streakMask  = streakPhase * streakPhase;
  float luminance   = clamp(magnitude * streakMask * 2.0, 0.0, 1.0);
  float glow        = falloff * 0.6;

  float warpDelta = length(v_warped_uv - v_uv);
  float curvature = clamp(warpDelta * 10.0, 0.0, 1.0);
  float curvRing  = curvature * (1.0 - curvature * 0.5);

  vec3 streakColour = vec3(0.55, 0.75, 1.00) * luminance;
  vec3 glowColour   = vec3(0.85, 0.92, 1.00) * glow;
  vec3 curvColour   = vec3(0.40, 0.65, 1.00) * curvRing * 0.5;
  vec3 colour       = streakColour + glowColour + curvColour;

  float alpha = u_progress * (magnitude + glow + curvRing * 0.4) * 2.5;
  alpha = clamp(alpha, 0.0, 0.95);

  gl_FragColor = vec4(colour * alpha, alpha);
}
`;

// ─── Subdivided mesh geometry ─────────────────────────────────────────────────

/**
 * Indexed triangle mesh for the warp geometry draw call.
 *
 * Upload once to GL buffers; draw every frame with:
 *   gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0)
 */
export interface WarpMesh {
  /** Vertex positions in NDC [-1, 1]^2, packed as [x0, y0, x1, y1, ...]. */
  vertices: Float32Array;
  /** Triangle indices. Fits in UNSIGNED_SHORT (max index <= 65535). */
  indices: Uint16Array;
  /** Total vertex count. */
  vertexCount: number;
  /** Total index count (triangles * 3). */
  indexCount: number;
  /** Grid quads per side; vertexCount = (subdivisions+1)^2. */
  subdivisions: number;
}

/**
 * Build an axis-aligned grid mesh for vertex-level warp distortion.
 *
 * Generates an (N+1)x(N+1) vertex grid covering NDC [-1, 1]^2,
 * triangulated into N*N quads (2 CCW triangles each).
 *
 * With subdivisions=16: 289 vertices, 1536 indices — fast on mobile GPUs.
 *
 * @param subdivisions - Quads per side. Default 16. Range: 8 (mobile) – 32 (desktop).
 */
export function buildWarpMesh(subdivisions: number = 16): WarpMesh {
  const n        = subdivisions + 1;
  const vertices = new Float32Array(n * n * 2);
  const indices  = new Uint16Array(subdivisions * subdivisions * 6);

  // Vertex positions — row-major, vertex (i,j) at offset (j*n+i)*2
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const vi          = (j * n + i) * 2;
      vertices[vi    ]  = (i / subdivisions) * 2.0 - 1.0;
      vertices[vi + 1]  = (j / subdivisions) * 2.0 - 1.0;
    }
  }

  // Triangle indices — CCW winding, 2 triangles per quad
  let idx = 0;
  for (let j = 0; j < subdivisions; j++) {
    for (let i = 0; i < subdivisions; i++) {
      const tl = j * n + i;
      const tr = tl + 1;
      const bl = (j + 1) * n + i;
      const br = bl + 1;

      indices[idx++] = tl; indices[idx++] = bl; indices[idx++] = tr;
      indices[idx++] = tr; indices[idx++] = bl; indices[idx++] = br;
    }
  }

  return { vertices, indices, vertexCount: n * n, indexCount: indices.length, subdivisions };
}

// ─── Warp geometry program handle ────────────────────────────────────────────

/**
 * Program handle for the warp geometry shader.
 *
 * Extends WormholeProgramHandle with a subdivisions field so callers can
 * verify mesh/program alignment.  Uniform interface is identical to
 * WormholeProgramHandle — no draw-call changes needed beyond:
 *   - Swapping the program handle
 *   - Using drawElements (indexed) instead of drawArrays (strip)
 */
export interface WarpGeometryProgramHandle extends WormholeProgramHandle {
  /** Grid subdivisions used when building the accompanying WarpMesh. */
  subdivisions: number;
}

// ─── Warp geometry program builder ───────────────────────────────────────────

/**
 * Build the warp geometry shader program.
 *
 * Compiles WARP_GEOM_VERT + WARP_GEOM_FRAG (300es or 100 based on context),
 * resolves all uniform locations, returns a WarpGeometryProgramHandle.
 *
 * Usage — one-time setup:
 *   const mesh   = buildWarpMesh(16);
 *   const handle = buildWarpGeometryProgram(gl, isWebGL2, 16);
 *
 *   const vbo = gl.createBuffer();
 *   gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
 *   gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
 *
 *   const ibo = gl.createBuffer();
 *   gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
 *   gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
 *
 * Usage — each frame:
 *   gl.useProgram(handle.program);
 *   // set all uniforms (same interface as WormholeProgramHandle)
 *   gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0);
 *
 * @param gl           - Active WebGL context.
 * @param isWebGL2     - True for WebGL2 (300es); false for WebGL1 fallback.
 * @param subdivisions - Must match the WarpMesh passed at draw time. Default 16.
 */
export function buildWarpGeometryProgram(
  gl: WebGL2RenderingContext | WebGLRenderingContext,
  isWebGL2: boolean,
  subdivisions: number = 16
): WarpGeometryProgramHandle | null {
  const vertSrc = isWebGL2 ? WARP_GEOM_VERT_SRC_300 : WARP_GEOM_VERT_SRC_100;
  const fragSrc = isWebGL2 ? WARP_GEOM_FRAG_SRC_300 : WARP_GEOM_FRAG_SRC_100;

  const vert = compileShader(
    gl, gl.VERTEX_SHADER, vertSrc,
    `warp-geom-vert (${isWebGL2 ? "300es" : "100"})`
  );
  if (!vert) return null;

  const frag = compileShader(
    gl, gl.FRAGMENT_SHADER, fragSrc,
    `warp-geom-frag (${isWebGL2 ? "300es" : "100"})`
  );
  if (!frag) { gl.deleteShader(vert); return null; }

  const program = linkProgram(gl, vert, frag);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!program) return null;

  const attribs: OverlayAttribLocations = {
    a_position: gl.getAttribLocation(program, "a_position"),
  };
  if (attribs.a_position === -1) {
    console.warn("[overlayShaders] warp-geom: a_position attribute not found.");
  }

  const uniforms: WormholeUniformLocations = {
    u_time:               gl.getUniformLocation(program, "u_time"),
    u_resolution:         gl.getUniformLocation(program, "u_resolution"),
    u_progress:           gl.getUniformLocation(program, "u_progress"),
    u_wormhole_origin:    gl.getUniformLocation(program, "u_wormhole_origin"),
    u_wormhole_intensity: gl.getUniformLocation(program, "u_wormhole_intensity"),
    u_wormhole_sigma:     gl.getUniformLocation(program, "u_wormhole_sigma"),
  };

  if (process.env.NODE_ENV === "development") {
    const missing = (Object.keys(uniforms) as (keyof WormholeUniformLocations)[])
      .filter((k) => uniforms[k] === null).join(", ");
    if (missing) {
      console.warn(`[overlayShaders] warp-geom: uniforms not active (optimised out at progress=0): ${missing}`);
    } else {
      console.debug("[overlayShaders] warp-geom program compiled — all uniforms active.");
    }
  }

  return { program, attribs, uniforms, isWebGL2, subdivisions };
}

// ═══════════════════════════════════════════════════════════════════════════════
// ─── Fluid-dissolve dock/undock transition shader ─────────────────────────────
// ═══════════════════════════════════════════════════════════════════════════════
//
// The dissolve shader drives the dock/undock transition: as the rocket docks
// into a content sector, a radial wave front expands from the rocket's UV
// position (u_dock_origin), organically "flooding" the screen with an alpha
// mask. The content overlay becomes visible behind the mask; the fluid
// simulation shows through where the mask is transparent.
//
// ── Algorithm ────────────────────────────────────────────────────────────────
//
//   1. Compute aspect-corrected distance from fragment to dock origin.
//      (Correcting for aspect ratio ensures the wave front is circular on
//       any viewport shape, not elliptical.)
//
//   2. Build an organic turbulence offset using 3-octave fractional Brownian
//      motion (fBm).  The offset is animated with u_time so the edge ripples
//      as it expands.  Since this must compile on WebGL1 baseline (no
//      texture-based noise), we use a simple value-noise hash.
//
//   3. Wave front position = u_dissolve × (maxDist + edgeHalfWidth), where
//      maxDist is the distance from the dock origin to the farthest corner.
//      At u_dissolve = 0 the wave front is at the origin (nothing visible);
//      at u_dissolve = 1 the entire screen is covered.
//
//   4. Alpha = smoothstep(waveFront + edgeHalfWidth,
//                         waveFront - edgeHalfWidth,
//                         dist - turbulence)
//      — a soft threshold that ramps cleanly across the moving edge while the
//        turbulence offset gives it an irregular, fluid-like boundary.
//
//   5. Edge shimmer: a narrow luminance ring centred on the wave front.
//      RGB = accent-like cool-white tint; alpha tapers to zero on both sides.
//      The shimmer makes the transition feel like liquid spreading on glass.
//
// ── Uniforms ─────────────────────────────────────────────────────────────────
//   u_time        — elapsed seconds (animates turbulence ripple)
//   u_resolution  — physical canvas size (px), used for aspect correction
//   u_progress    — alias for u_dissolve; kept for pipeline compatibility
//   u_dock_origin — UV [0,1]² position of the rocket's dock point (wave origin)
//   u_dissolve    — dissolve progress ∈ [0, 1]; 0 = nothing, 1 = full screen
//
// ── Output (premultiplied alpha) ──────────────────────────────────────────────
//   Channels encode two superimposed layers:
//     fill  — the filled-in region (alpha = fillAlpha, RGB ≈ 0)
//     edge  — shimmer ring at the wave front (alpha taper, RGB = tinted white)
//   Callers composite this over the fluid sim canvas so fluid color shows
//   through where fillAlpha < 1 (outside the wave front).
// ─────────────────────────────────────────────────────────────────────────────

// ─── GLSL dissolve fragment shader — WebGL2 (GLSL 300 es) ────────────────────

/**
 * Fluid-dissolve dock/undock transition — fragment shader (WebGL2 / GLSL 300 es).
 *
 * Produces a radial dissolve wave front that expands from `u_dock_origin` as
 * `u_dissolve` increases from 0 to 1.  The output alpha mask is used to
 * composite the content overlay over the underlying fluid simulation.
 *
 * ## Dissolve math
 *
 *   aspect   = u_resolution.x / u_resolution.y
 *   delta    = (v_uv − u_dock_origin) × vec2(aspect, 1.0)
 *   dist     = length(delta)                              // aspect-corrected
 *   turb     = fBm(v_uv × 5.0 + u_time × 0.25) × 0.08   // organic edge noise
 *   maxDist  = length(vec2(aspect, 1.0))                  // diagonal of UV space
 *   waveFront= u_dissolve × (maxDist + EDGE_W)            // expanding boundary
 *
 *   fillAlpha = smoothstep(waveFront + EDGE_W,
 *                          waveFront − EDGE_W,
 *                          dist − turb)                   // filled interior
 *
 * ## Edge shimmer
 *   edgeDist  = abs(dist − turb − waveFront) / EDGE_W    // normalised edge proximity
 *   edgeAlpha = (1.0 − clamp(edgeDist, 0.0, 1.0))²      // quadratic peak at edge
 *   shimmer   = cool-white tint × edgeAlpha × u_dissolve × (1 − u_dissolve) × 4
 *               (peaks at mid-transition; fades at start and end)
 *
 * ## Output (premultiplied alpha)
 *   alpha  = clamp(fillAlpha + edgeAlpha × 0.35, 0.0, 1.0)
 *   colour = shimmer (edge glow) blended over near-black fill
 *   outColor = vec4(colour × alpha, alpha)
 *
 * @see DissolveUniformLocations, buildDissolveProgram
 */
export const DISSOLVE_FRAG_SRC_300 = /* glsl */ `#version 300 es
precision highp float;

in  vec2 v_uv;
out vec4 outColor;

// ── Standard overlay uniforms ─────────────────────────────────────────────────
uniform float u_time;
uniform vec2  u_resolution;
uniform float u_progress;    // unused directly; u_dissolve is the primary control

// ── Dissolve-specific uniforms ────────────────────────────────────────────────
/** Wave-front origin in UV [0,1]² space — the rocket's dock position. */
uniform vec2  u_dock_origin;
/** Dissolve progress ∈ [0.0, 1.0].  0 = origin point; 1 = full screen covered. */
uniform float u_dissolve;

// ── Constants ─────────────────────────────────────────────────────────────────
// Half-width of the soft edge band in aspect-corrected UV space.
const float EDGE_W = 0.055;

// ─────────────────────────────────────────────────────────────────────────────
// Value noise helpers — deterministic hash, no texture required.
// Identical across WebGL1 / WebGL2 variants so behaviour is consistent.
// ─────────────────────────────────────────────────────────────────────────────

// Hash a 2-D lattice point to a pseudo-random float in [0, 1].
float _hash(vec2 p) {
  p  = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Smooth value noise — bilinear interpolation of hashed lattice corners.
float _vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  // Smoothstep for C¹ continuity at lattice boundaries.
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(_hash(i),                 _hash(i + vec2(1.0, 0.0)), f.x),
    mix(_hash(i + vec2(0.0, 1.0)), _hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

// 3-octave fBm — gives organic cloud-like turbulence.
// Each octave doubles frequency and halves amplitude.
float _fbm(vec2 p) {
  float v  = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    v  += amp * _vnoise(p);
    p  *= 2.0;
    p  += vec2(5.2 * float(i+1), 1.3 * float(i+1));  // lattice offset per octave
    amp *= 0.5;
  }
  return v;  // ∈ [0, ~0.875]; normalised enough for our use
}

void main() {
  // ── 1. Aspect-corrected distance from dock origin ─────────────────────────
  float aspect = u_resolution.x / u_resolution.y;
  vec2  delta  = (v_uv - u_dock_origin) * vec2(aspect, 1.0);
  float dist   = length(delta);

  // ── 2. Organic turbulence at the edge ────────────────────────────────────
  // Slow animation so the ripple moves visibly but not distractingly.
  // Turbulence strength (0.08) keeps the edge within ~1 EDGE_W of the front.
  float turb = (_fbm(v_uv * 5.0 + u_time * 0.22) - 0.5) * 0.08;

  // ── 3. Wave-front position ────────────────────────────────────────────────
  // maxDist: the farthest corner of the screen in aspect-corrected UV space.
  // Adding EDGE_W ensures the edge fully exits the screen at u_dissolve = 1.
  float maxDist   = length(vec2(aspect, 1.0));
  float waveFront = u_dissolve * (maxDist + EDGE_W);

  // Effective distance after turbulence offset.
  float distTurb = dist - turb;

  // ── 4. Fill alpha — filled interior of the dissolve wave front ───────────
  // smoothstep ramps from 0 (outside the front) to 1 (inside).
  float fillAlpha = smoothstep(
    waveFront + EDGE_W,   // outer edge of soft band → 0 here
    waveFront - EDGE_W,   // inner edge of soft band → 1 here
    distTurb
  );

  // ── 5. Edge shimmer ───────────────────────────────────────────────────────
  // Quadratic peak centred on the wave front — bright at waveFront, 0 at ±EDGE_W.
  float edgeProx  = abs(distTurb - waveFront) / EDGE_W;   // 0 at front, 1 at band edge
  float edgeAlpha = (1.0 - clamp(edgeProx, 0.0, 1.0));
  edgeAlpha       = edgeAlpha * edgeAlpha;                  // sharpen peak slightly

  // Shimmer peaks at mid-transition (u_dissolve ≈ 0.5) and fades at the ends.
  float shimmerStr = edgeAlpha * u_dissolve * (1.0 - u_dissolve) * 4.0;
  shimmerStr       = clamp(shimmerStr, 0.0, 1.0);

  // Cool-white shimmer tint — reinforces the fluid/liquid spread aesthetic.
  vec3 shimmerCol = vec3(0.80, 0.92, 1.00) * shimmerStr;

  // ── 6. Composite fill + shimmer ───────────────────────────────────────────
  float totalAlpha = clamp(fillAlpha + edgeAlpha * 0.35, 0.0, 1.0);

  // RGB: shimmer glow at edge; near-black fill behind (content overlay shows through).
  // Using a very dark tint lets the content overlay drive the final colour.
  vec3 colour = shimmerCol + vec3(0.01, 0.01, 0.02) * fillAlpha;

  // Premultiplied alpha output.
  outColor = vec4(colour * totalAlpha, totalAlpha);
}
`;

// ─── GLSL dissolve fragment shader — WebGL1 fallback (GLSL ES 1.0) ───────────

/**
 * Fluid-dissolve dock/undock transition — fragment shader (WebGL1 / GLSL ES 1.0).
 *
 * Functionally identical to DISSOLVE_FRAG_SRC_300.  Uses `varying` and
 * `gl_FragColor` required by GLSL ES 1.0 (Safari ≤ 14, older Android WebViews).
 * The loop-unrolled fBm avoids the for-loop that some WebGL1 drivers reject.
 *
 * See DISSOLVE_FRAG_SRC_300 for full algorithm documentation.
 */
export const DISSOLVE_FRAG_SRC_100 = /* glsl */ `
precision highp float;

varying vec2 v_uv;

uniform float u_time;
uniform vec2  u_resolution;
uniform float u_progress;

uniform vec2  u_dock_origin;
uniform float u_dissolve;

const float EDGE_W = 0.055;

float _hash(vec2 p) {
  p  = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float _vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(_hash(i),                  _hash(i + vec2(1.0, 0.0)), f.x),
    mix(_hash(i + vec2(0.0, 1.0)), _hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

// Loop-unrolled 3-octave fBm — avoids for-loops that some WebGL1 drivers reject.
float _fbm(vec2 p) {
  float v = 0.0;
  v += 0.500 * _vnoise(p);
  p  = p * 2.0 + vec2(5.2, 1.3);
  v += 0.250 * _vnoise(p);
  p  = p * 2.0 + vec2(10.4, 2.6);
  v += 0.125 * _vnoise(p);
  return v;
}

void main() {
  float aspect = u_resolution.x / u_resolution.y;
  vec2  delta  = (v_uv - u_dock_origin) * vec2(aspect, 1.0);
  float dist   = length(delta);

  float turb = (_fbm(v_uv * 5.0 + u_time * 0.22) - 0.5) * 0.08;

  float maxDist   = length(vec2(aspect, 1.0));
  float waveFront = u_dissolve * (maxDist + EDGE_W);
  float distTurb  = dist - turb;

  float fillAlpha = smoothstep(
    waveFront + EDGE_W,
    waveFront - EDGE_W,
    distTurb
  );

  float edgeProx  = abs(distTurb - waveFront) / EDGE_W;
  float edgeAlpha = (1.0 - clamp(edgeProx, 0.0, 1.0));
  edgeAlpha       = edgeAlpha * edgeAlpha;

  float shimmerStr = edgeAlpha * u_dissolve * (1.0 - u_dissolve) * 4.0;
  shimmerStr       = clamp(shimmerStr, 0.0, 1.0);

  vec3 shimmerCol  = vec3(0.80, 0.92, 1.00) * shimmerStr;
  float totalAlpha = clamp(fillAlpha + edgeAlpha * 0.35, 0.0, 1.0);
  vec3 colour      = shimmerCol + vec3(0.01, 0.01, 0.02) * fillAlpha;

  gl_FragColor = vec4(colour * totalAlpha, totalAlpha);
}
`;

// ─── Dissolve uniform / handle types ─────────────────────────────────────────

/**
 * Uniform locations for the fluid-dissolve dock/undock transition shader.
 *
 * Extends the three standard overlay uniforms with the two dissolve-specific
 * parameters:
 *
 *   u_dock_origin — UV position of the rocket's dock point (wave front origin).
 *                   Defaults to vec2(0.5, 0.5) when not set.
 *   u_dissolve    — normalised dissolve progress ∈ [0, 1].
 *                   0 = no dissolve (nothing covered); 1 = full screen covered.
 *
 * `null` for any location means the driver optimised the uniform out (valid when
 * u_dissolve = 0 and the driver discards dead code).  Guard before setting:
 *   `if (h.uniforms.u_dissolve !== null) gl.uniform1f(h.uniforms.u_dissolve, v);`
 */
export interface DissolveUniformLocations extends OverlayUniformLocations {
  /** Wave-front origin in UV [0,1]² — the rocket's normalised screen position. */
  u_dock_origin: WebGLUniformLocation | null;
  /** Dissolve progress ∈ [0.0, 1.0] — controls radial wave-front extent. */
  u_dissolve: WebGLUniformLocation | null;
}

/**
 * Compiled dissolve shader program with pre-resolved attribute/uniform handles.
 *
 * Drop-in replacement for OverlayProgramHandle when the dissolve effect is
 * active.  The extra `uniforms` interface guarantees typed access to all five
 * uniforms (3 standard + 2 dissolve-specific) without calling
 * `getUniformLocation` on the hot path.
 *
 * ## Per-frame update pattern
 * ```ts
 * const h = dissolveHandle;
 * gl.useProgram(h.program);
 * if (h.uniforms.u_time)        gl.uniform1f(h.uniforms.u_time, elapsed);
 * if (h.uniforms.u_resolution)  gl.uniform2f(h.uniforms.u_resolution, w, ht);
 * if (h.uniforms.u_dissolve)    gl.uniform1f(h.uniforms.u_dissolve, dissolveValue);
 * if (h.uniforms.u_dock_origin) gl.uniform2f(h.uniforms.u_dock_origin, ox, oy);
 * // Bind quad VBO, enable a_position, drawArrays(TRIANGLE_STRIP, 0, 4).
 * ```
 */
export interface DissolveProgramHandle extends OverlayProgramHandle {
  /** Dissolve-specific uniform locations (superset of base overlay uniforms). */
  uniforms: DissolveUniformLocations;
}

// ─── Dissolve program builder ─────────────────────────────────────────────────

/**
 * Build the fluid-dissolve dock/undock transition shader program.
 *
 * Compiles DISSOLVE_FRAG_SRC_300 (WebGL2) or DISSOLVE_FRAG_SRC_100 (WebGL1)
 * paired with the standard passthrough vertex shader, then resolves ALL five
 * uniform locations into a {@link DissolveProgramHandle}.
 *
 * ## Lifecycle
 *   1. Call once when the GL context is ready — not inside the rAF loop.
 *   2. Each frame: `gl.useProgram(handle.program)`, then set uniforms, then draw.
 *   3. On GL context loss: discard handle; rebuild after context restore.
 *   4. The caller owns cleanup: `gl.deleteProgram(handle.program)` on teardown.
 *
 * ## Coordinate convention
 *   `u_dock_origin` should be set to the rocket's **normalised screen UV**:
 *     `(rocketScreenX / canvasWidth, rocketScreenY / canvasHeight)`
 *   where (0,0) = bottom-left, (1,1) = top-right (matching the vertex shader
 *   UV convention defined in OVERLAY_VERT_SRC_300 / _100).
 *
 * @param gl       - Active WebGL rendering context (WebGL2 or WebGL1).
 * @param isWebGL2 - True for WebGL2 (GLSL 300 es); false for WebGL1 fallback.
 * @returns DissolveProgramHandle on success, null on compile/link failure.
 *
 * @example
 * ```ts
 * const dissolve = buildDissolveProgram(gl, isWebGL2);
 * if (!dissolve) throw new Error('Dissolve shader compile failed');
 *
 * // In rAF draw loop:
 * gl.useProgram(dissolve.program);
 * if (dissolve.uniforms.u_time)        gl.uniform1f(dissolve.uniforms.u_time, t);
 * if (dissolve.uniforms.u_resolution)  gl.uniform2f(dissolve.uniforms.u_resolution, w, h);
 * if (dissolve.uniforms.u_dissolve)    gl.uniform1f(dissolve.uniforms.u_dissolve, progress);
 * if (dissolve.uniforms.u_dock_origin) gl.uniform2f(dissolve.uniforms.u_dock_origin, ox, oy);
 * gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
 * ```
 */
export function buildDissolveProgram(
  gl: WebGL2RenderingContext | WebGLRenderingContext,
  isWebGL2: boolean
): DissolveProgramHandle | null {
  // ── Select GLSL sources ───────────────────────────────────────────────────
  const vertSrc = isWebGL2 ? OVERLAY_VERT_SRC_300 : OVERLAY_VERT_SRC_100;
  const fragSrc = isWebGL2 ? DISSOLVE_FRAG_SRC_300 : DISSOLVE_FRAG_SRC_100;

  // ── Compile vertex shader ─────────────────────────────────────────────────
  const vert = compileShader(
    gl,
    gl.VERTEX_SHADER,
    vertSrc,
    `dissolve-vert (${isWebGL2 ? "300es" : "100"})`
  );
  if (!vert) return null;

  // ── Compile dissolve fragment shader ──────────────────────────────────────
  const frag = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    fragSrc,
    `dissolve-frag (${isWebGL2 ? "300es" : "100"})`
  );
  if (!frag) {
    gl.deleteShader(vert);
    return null;
  }

  // ── Link program ──────────────────────────────────────────────────────────
  const program = linkProgram(gl, vert, frag);

  // Compiled shader objects not needed after link — release GPU resources.
  gl.deleteShader(vert);
  gl.deleteShader(frag);

  if (!program) return null;

  // ── Resolve attribute locations ───────────────────────────────────────────
  const attribs: OverlayAttribLocations = {
    a_position: gl.getAttribLocation(program, "a_position"),
  };

  if (attribs.a_position === -1) {
    console.warn(
      "[overlayShaders] dissolve program: a_position attribute not found. " +
      "Vertex shader must declare `in vec2 a_position` (300 es) or " +
      "`attribute vec2 a_position` (100)."
    );
  }

  // ── Resolve standard overlay uniforms ────────────────────────────────────
  const baseUniforms: OverlayUniformLocations = {
    u_time:       gl.getUniformLocation(program, "u_time"),
    u_resolution: gl.getUniformLocation(program, "u_resolution"),
    u_progress:   gl.getUniformLocation(program, "u_progress"),
  };

  // ── Resolve dissolve-specific uniforms ────────────────────────────────────
  const dissolveUniforms: Omit<DissolveUniformLocations, keyof OverlayUniformLocations> = {
    u_dock_origin: gl.getUniformLocation(program, "u_dock_origin"),
    u_dissolve:    gl.getUniformLocation(program, "u_dissolve"),
  };

  const uniforms: DissolveUniformLocations = { ...baseUniforms, ...dissolveUniforms };

  // ── Dev-mode diagnostics ──────────────────────────────────────────────────
  if (process.env.NODE_ENV === "development") {
    const missing = (Object.keys(uniforms) as (keyof DissolveUniformLocations)[])
      .filter((k) => uniforms[k] === null)
      .join(", ");
    if (missing) {
      // u_progress is declared but not used in the fragment body — expected to
      // be optimised out.  Only warn if dissolve-specific uniforms are missing.
      const criticalMissing = (["u_dock_origin", "u_dissolve"] as const)
        .filter((k) => uniforms[k] === null)
        .join(", ");
      if (criticalMissing) {
        console.warn(
          `[overlayShaders] dissolve program: critical uniforms not active ` +
          `(check shader compile): ${criticalMissing}`
        );
      } else {
        console.debug(
          `[overlayShaders] dissolve program: uniforms optimised out ` +
          `(non-critical): ${missing}`
        );
      }
    } else {
      console.debug(
        "[overlayShaders] dissolve program compiled successfully — all uniforms active."
      );
    }
  }

  return { program, attribs, uniforms, isWebGL2 };
}

// ═══════════════════════════════════════════════════════════════════════════════
// ─── Composite fluid-dissolve mask shader  (Sub-AC 2a-iii-A) ─────────────────
// ═══════════════════════════════════════════════════════════════════════════════
//
// Samples the live fluid simulation dye (color) buffer and computes a per-pixel
// alpha mask driven by ink-dispersal density thresholds.
//
// ## Design rationale
//
// The basic dissolve shader (DISSOLVE_FRAG_SRC_300) uses only a geometric radial
// wave-front plus fBm turbulence — it looks good but is entirely decoupled from
// the fluid simulation.  This shader goes one step further:
//
//   1. Sample the fluid dye texture at the fragment UV → raw ink RGB.
//   2. Compute ink "density" as the luminance of that sample.
//   3. Sweep a soft threshold from 1→0 as u_dissolve increases from 0→1.
//      Pixels whose density exceeds the threshold become opaque first —
//      the content view literally _emerges_ from the fluid ink patterns.
//   4. A geometric radial fallback (identical math to the basic dissolve) ensures
//      full-screen coverage at u_dissolve = 1 even for ink-sparse areas.
//   5. Final alpha = max(inkMask, geoFallback) — ink drives the organic shape
//      while geometry guarantees no gaps at full dissolve.
//
// ## Ink-density threshold sweep
//
//   inkDensity = dot(dyeRGB, vec3(0.299, 0.587, 0.114))   // perceptual luminance
//   threshold  = 1.0 - u_dissolve                          // sweeps 1→0
//   inkAlpha   = smoothstep(threshold - DENSITY_EDGE,
//                           threshold + DENSITY_EDGE,
//                           inkDensity)
//
//   At u_dissolve = 0: threshold = 1 → all densities below → alpha = 0 everywhere.
//   At u_dissolve = 1: threshold = 0 → all densities above → alpha = 1 everywhere.
//   In between: ink-dense pixels cross the threshold first, matching the organic
//   flow patterns of the fluid simulation.
//
// ## Geometry fallback
//
//   Mirrors DISSOLVE_FRAG_SRC_300 radial wave-front; same EDGE_W / fBm turbulence.
//   Composited as:  alpha = max(inkAlpha, geoAlpha)
//
// ## Edge shimmer
//   Applied at the ink-density threshold crossing to reinforce the fluid aesthetic.
//   Peaks when inkDensity ≈ threshold (transition zone), fades elsewhere.
//
// ## Uniforms
//
//   u_dye         — fluid simulation dye texture (RGBA; luminance = ink density)
//   u_dock_origin — wave-front origin in UV [0,1]² (rocket's dock position)
//   u_dissolve    — dissolve progress ∈ [0.0, 1.0]
//   u_time        — elapsed seconds (edge shimmer animation)
//   u_resolution  — physical canvas dimensions (width, height) in pixels
//   u_progress    — standard overlay uniform (not used; declared for interface parity)
//
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Composite fluid-dissolve mask shader — WebGL2 / GLSL 300 es.
 *
 * Samples the fluid simulation dye buffer and computes per-pixel alpha mask
 * values based on ink-dispersal density thresholds.
 *
 * @see FluidDissolveProgramHandle, buildFluidDissolveProgram
 */
export const FLUID_DISSOLVE_FRAG_SRC_300 = /* glsl */ `#version 300 es
precision highp float;

in  vec2 v_uv;
out vec4 outColor;

// ── Standard overlay uniforms ─────────────────────────────────────────────────
uniform float     u_time;
uniform vec2      u_resolution;
uniform float     u_progress;   // declared for interface parity; not used directly

// ── Composite dissolve uniforms ───────────────────────────────────────────────
/** Fluid simulation dye texture — RGBA; RGB encodes ink colour, luminance = density. */
uniform sampler2D u_dye;
/** Wave-front origin in UV [0,1]² (rocket's normalised screen position). */
uniform vec2      u_dock_origin;
/** Dissolve progress ∈ [0.0, 1.0].  0 = nothing visible; 1 = full screen. */
uniform float     u_dissolve;

// ── Tuning constants ──────────────────────────────────────────────────────────
// Soft edge half-width for the ink-density threshold crossing.
const float DENSITY_EDGE = 0.06;
// Soft edge half-width for the geometric radial fallback (matches basic dissolve).
const float GEO_EDGE_W   = 0.055;
// How strongly the ink-density channel biases the mask relative to geometry.
// 1.0 = pure ink-driven; 0.0 = pure geometric.  Values in [0.6, 1.0] are ideal.
const float INK_BLEND_WEIGHT = 0.85;

// ── Value noise helpers (no texture required) ─────────────────────────────────

float _hash(vec2 p) {
  p  = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float _vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(_hash(i),                  _hash(i + vec2(1.0, 0.0)), f.x),
    mix(_hash(i + vec2(0.0, 1.0)), _hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

// 3-octave fractional Brownian motion for organic turbulence.
float _fbm(vec2 p) {
  float v   = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    v   += amp * _vnoise(p);
    p   *= 2.0;
    p   += vec2(5.2 * float(i + 1), 1.3 * float(i + 1));
    amp *= 0.5;
  }
  return v;
}

void main() {
  // ── 1. Sample fluid dye buffer — compute ink density ─────────────────────────
  // The dye texture stores the ink colour as an RGBA32F float texture from the
  // fluid solver.  We read RGB, compute perceptual luminance → ink density ∈ [0,1].
  vec3  dyeColor   = texture(u_dye, v_uv).rgb;
  float inkDensity = dot(dyeColor, vec3(0.299, 0.587, 0.114));

  // Boost low densities slightly so sparse ink still contributes a visible mask.
  // pow(x, 0.7) maps the density through a gentle gamma lift.
  inkDensity = clamp(pow(inkDensity, 0.7), 0.0, 1.0);

  // ── 2. Ink-density threshold sweep ───────────────────────────────────────────
  // threshold sweeps from 1.0 → 0.0 as u_dissolve increases.
  // Pixels where inkDensity > threshold become opaque: content emerges from ink.
  float threshold = 1.0 - u_dissolve;
  float inkAlpha  = smoothstep(
    threshold - DENSITY_EDGE,   // below this density → transparent (ink below threshold)
    threshold + DENSITY_EDGE,   // above this density → opaque    (ink above threshold)
    inkDensity
  );

  // ── 3. Geometric radial fallback ─────────────────────────────────────────────
  // Identical wave-front to the basic dissolve shader.  Guarantees full coverage
  // at u_dissolve = 1 even in areas with zero ink (e.g. fresh sector with no dye).
  float aspect     = u_resolution.x / u_resolution.y;
  vec2  delta      = (v_uv - u_dock_origin) * vec2(aspect, 1.0);
  float dist       = length(delta);
  float turb       = (_fbm(v_uv * 5.0 + u_time * 0.22) - 0.5) * 0.08;
  float maxDist    = length(vec2(aspect, 1.0));
  float waveFront  = u_dissolve * (maxDist + GEO_EDGE_W);
  float distTurb   = dist - turb;
  float geoAlpha   = smoothstep(
    waveFront + GEO_EDGE_W,
    waveFront - GEO_EDGE_W,
    distTurb
  );

  // ── 4. Composite: ink-driven primary, geometry as fallback ────────────────────
  // INK_BLEND_WEIGHT controls how much the ink channel drives the result.
  // At full weight the organic ink patterns dominate; geometry fills in the rest.
  float blendedInk = mix(geoAlpha, inkAlpha, INK_BLEND_WEIGHT);
  float alpha      = max(blendedInk, geoAlpha);

  // ── 5. Edge shimmer at the ink-density threshold crossing ─────────────────────
  // Shimmer peaks when inkDensity ≈ threshold (the "tide line" of the dissolve).
  // Uses the same quadratic-peak formula as the basic dissolve.
  float inkEdgeProx  = abs(inkDensity - threshold) / max(DENSITY_EDGE, 0.001);
  float inkEdgeAlpha = (1.0 - clamp(inkEdgeProx, 0.0, 1.0));
  inkEdgeAlpha       = inkEdgeAlpha * inkEdgeAlpha;

  // Modulate shimmer by mid-transition weight and time-animated sparkle.
  float sparkle      = 0.5 + 0.5 * sin(inkDensity * 18.0 + u_time * 3.0);
  float shimmerStr   = inkEdgeAlpha * u_dissolve * (1.0 - u_dissolve) * 4.0 * sparkle;
  shimmerStr         = clamp(shimmerStr, 0.0, 1.0);

  // Dye-tinted shimmer: let the ink colour bleed into the dissolve edge glow.
  vec3 dyeAccent   = mix(vec3(0.80, 0.92, 1.00), dyeColor, 0.4);
  vec3 shimmerCol  = dyeAccent * shimmerStr;

  // ── 6. Final alpha incorporating shimmer boost ────────────────────────────────
  float totalAlpha = clamp(alpha + inkEdgeAlpha * 0.35, 0.0, 1.0);

  // Near-black fill tinted lightly toward the dye accent colour.
  vec3 fillCol = mix(vec3(0.01, 0.01, 0.02), dyeColor * 0.06, 0.5) * alpha;
  vec3 colour  = fillCol + shimmerCol;

  // Premultiplied alpha output (GPU blends correctly with ONE_MINUS_SRC_ALPHA).
  outColor = vec4(colour * totalAlpha, totalAlpha);
}
`;

// ─── GLSL fluid-dissolve mask shader — WebGL1 fallback (GLSL ES 1.0) ──────────

/**
 * Composite fluid-dissolve mask shader — WebGL1 / GLSL ES 1.0 fallback.
 *
 * Functionally identical to FLUID_DISSOLVE_FRAG_SRC_300.  Uses `varying`,
 * `gl_FragColor`, and loop-unrolled fBm to maximise WebGL1 driver compatibility
 * (Safari ≤ 14, older Android WebViews).
 *
 * Differences from the 300 es variant:
 *   - `varying vec2 v_uv`            instead of `in vec2 v_uv`
 *   - `gl_FragColor`                 instead of named output `outColor`
 *   - `texture2D()`                  instead of `texture()`
 *   - Loop-unrolled 3-octave fBm     (avoids for-loop rejection on some drivers)
 *
 * @see FLUID_DISSOLVE_FRAG_SRC_300 for full algorithm documentation.
 */
export const FLUID_DISSOLVE_FRAG_SRC_100 = /* glsl */ `
precision highp float;

varying vec2 v_uv;

uniform float     u_time;
uniform vec2      u_resolution;
uniform float     u_progress;

uniform sampler2D u_dye;
uniform vec2      u_dock_origin;
uniform float     u_dissolve;

const float DENSITY_EDGE     = 0.06;
const float GEO_EDGE_W       = 0.055;
const float INK_BLEND_WEIGHT = 0.85;

float _hash(vec2 p) {
  p  = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float _vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(_hash(i),                  _hash(i + vec2(1.0, 0.0)), f.x),
    mix(_hash(i + vec2(0.0, 1.0)), _hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

// Loop-unrolled 3-octave fBm — avoids for-loops that some WebGL1 drivers reject.
float _fbm(vec2 p) {
  float v = 0.0;
  v += 0.500 * _vnoise(p);
  p  = p * 2.0 + vec2(5.2, 1.3);
  v += 0.250 * _vnoise(p);
  p  = p * 2.0 + vec2(10.4, 2.6);
  v += 0.125 * _vnoise(p);
  return v;
}

void main() {
  // 1. Sample fluid dye buffer — ink density
  vec3  dyeColor   = texture2D(u_dye, v_uv).rgb;
  float inkDensity = dot(dyeColor, vec3(0.299, 0.587, 0.114));
  inkDensity = clamp(pow(inkDensity, 0.7), 0.0, 1.0);

  // 2. Ink-density threshold sweep
  float threshold = 1.0 - u_dissolve;
  float inkAlpha  = smoothstep(
    threshold - DENSITY_EDGE,   // below this density → transparent
    threshold + DENSITY_EDGE,   // above this density → opaque
    inkDensity
  );

  // 3. Geometric radial fallback
  float aspect    = u_resolution.x / u_resolution.y;
  vec2  delta     = (v_uv - u_dock_origin) * vec2(aspect, 1.0);
  float dist      = length(delta);
  float turb      = (_fbm(v_uv * 5.0 + u_time * 0.22) - 0.5) * 0.08;
  float maxDist   = length(vec2(aspect, 1.0));
  float waveFront = u_dissolve * (maxDist + GEO_EDGE_W);
  float distTurb  = dist - turb;
  float geoAlpha  = smoothstep(
    waveFront + GEO_EDGE_W,
    waveFront - GEO_EDGE_W,
    distTurb
  );

  // 4. Composite
  float blendedInk = mix(geoAlpha, inkAlpha, INK_BLEND_WEIGHT);
  float alpha      = max(blendedInk, geoAlpha);

  // 5. Edge shimmer at ink-density threshold crossing
  float inkEdgeProx  = abs(inkDensity - threshold) / max(DENSITY_EDGE, 0.001);
  float inkEdgeAlpha = (1.0 - clamp(inkEdgeProx, 0.0, 1.0));
  inkEdgeAlpha       = inkEdgeAlpha * inkEdgeAlpha;

  float sparkle    = 0.5 + 0.5 * sin(inkDensity * 18.0 + u_time * 3.0);
  float shimmerStr = inkEdgeAlpha * u_dissolve * (1.0 - u_dissolve) * 4.0 * sparkle;
  shimmerStr       = clamp(shimmerStr, 0.0, 1.0);

  vec3 dyeAccent  = mix(vec3(0.80, 0.92, 1.00), dyeColor, 0.4);
  vec3 shimmerCol = dyeAccent * shimmerStr;

  // 6. Final output
  float totalAlpha = clamp(alpha + inkEdgeAlpha * 0.35, 0.0, 1.0);
  vec3 fillCol     = mix(vec3(0.01, 0.01, 0.02), dyeColor * 0.06, 0.5) * alpha;
  vec3 colour      = fillCol + shimmerCol;

  gl_FragColor = vec4(colour * totalAlpha, totalAlpha);
}
`;

// ─── Fluid-dissolve uniform / handle types ────────────────────────────────────

/**
 * Uniform locations for the composite fluid-dissolve mask shader.
 *
 * Extends `DissolveUniformLocations` with:
 *   u_dye — the fluid simulation dye/color buffer (RGBA sampler2D).
 *           Bind to texture unit 0 before drawing.
 *
 * All other uniforms match the basic dissolve contract:
 *   u_dock_origin — UV origin of the dissolve wave (rocket dock position)
 *   u_dissolve    — normalised progress ∈ [0, 1]
 *   u_time        — elapsed seconds (shimmer animation)
 *   u_resolution  — physical canvas dimensions
 *   u_progress    — standard overlay uniform (optimised out; declared for parity)
 */
export interface FluidDissolveUniformLocations extends DissolveUniformLocations {
  /**
   * Fluid simulation dye texture sampler.
   *
   * Must be set via `gl.uniform1i(h.uniforms.u_dye, 0)` where texture unit 0
   * is bound to the live dye texture (`gl.activeTexture(gl.TEXTURE0)`).
   */
  u_dye: WebGLUniformLocation | null;
}

/**
 * Compiled composite fluid-dissolve mask shader program.
 *
 * Extends `DissolveProgramHandle` with a `u_dye` sampler uniform location so
 * the shader can sample the live fluid simulation color buffer.
 *
 * ## Per-frame update pattern
 * ```ts
 * const h = fluidDissolveHandle;
 * gl.useProgram(h.program);
 * if (h.uniforms.u_time)        gl.uniform1f(h.uniforms.u_time, elapsed);
 * if (h.uniforms.u_resolution)  gl.uniform2f(h.uniforms.u_resolution, w, ht);
 * if (h.uniforms.u_dissolve)    gl.uniform1f(h.uniforms.u_dissolve, progress);
 * if (h.uniforms.u_dock_origin) gl.uniform2f(h.uniforms.u_dock_origin, ox, oy);
 * if (h.uniforms.u_dye !== null) {
 *   gl.activeTexture(gl.TEXTURE0);
 *   gl.bindTexture(gl.TEXTURE_2D, dyeTexture);  // fluid sim dye buffer
 *   gl.uniform1i(h.uniforms.u_dye, 0);
 * }
 * // Bind quad VBO, enable a_position, drawArrays(TRIANGLE_STRIP, 0, 4).
 * ```
 */
export interface FluidDissolveProgramHandle extends OverlayProgramHandle {
  /** Fluid-dissolve-specific uniform locations (superset of base + dissolve). */
  uniforms: FluidDissolveUniformLocations;
}

// ─── Fluid-dissolve program builder ──────────────────────────────────────────

/**
 * Build the composite fluid-dissolve mask shader program.
 *
 * Compiles `FLUID_DISSOLVE_FRAG_SRC_300` (WebGL2) or `FLUID_DISSOLVE_FRAG_SRC_100`
 * (WebGL1) paired with the standard passthrough vertex shader, then resolves all
 * six uniform locations into a {@link FluidDissolveProgramHandle}.
 *
 * ## Lifecycle
 *   1. Call once when the GL context is ready — not inside the rAF loop.
 *   2. Each frame: `gl.useProgram(handle.program)`, set uniforms, bind dye texture, draw.
 *   3. On GL context loss: discard handle; rebuild after context restore.
 *   4. The caller owns cleanup: `gl.deleteProgram(handle.program)` on teardown.
 *
 * ## Dye texture binding
 *   The dye texture must be the fluid simulation's current read-target (post-advection)
 *   RGBA texture.  Bind it to texture unit 0 and set `u_dye = 0` before drawing.
 *   The texture dimensions do not need to match the overlay canvas — the shader
 *   samples it at `v_uv` which maps the full quad UV regardless of resolution.
 *
 * ## Coordinate conventions
 *   - `u_dock_origin` uses UV [0,1]² with (0,0) at bottom-left (matches vertex shader).
 *   - The dye sampler uses the same UV convention — no coordinate flip needed.
 *
 * @param gl       - Active WebGL rendering context (WebGL2 or WebGL1).
 * @param isWebGL2 - True for WebGL2 (GLSL 300 es); false for WebGL1 fallback.
 * @returns FluidDissolveProgramHandle on success, null on compile/link failure.
 *
 * @example
 * ```ts
 * const handle = buildFluidDissolveProgram(gl, isWebGL2);
 * if (!handle) throw new Error('Fluid dissolve shader compile failed');
 *
 * // In rAF draw loop:
 * gl.useProgram(handle.program);
 * if (handle.uniforms.u_time)        gl.uniform1f(handle.uniforms.u_time, t);
 * if (handle.uniforms.u_resolution)  gl.uniform2f(handle.uniforms.u_resolution, w, h);
 * if (handle.uniforms.u_dissolve)    gl.uniform1f(handle.uniforms.u_dissolve, progress);
 * if (handle.uniforms.u_dock_origin) gl.uniform2f(handle.uniforms.u_dock_origin, ox, oy);
 * if (handle.uniforms.u_dye !== null) {
 *   gl.activeTexture(gl.TEXTURE0);
 *   gl.bindTexture(gl.TEXTURE_2D, dyeTexture);
 *   gl.uniform1i(handle.uniforms.u_dye, 0);
 * }
 * gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
 * ```
 */
export function buildFluidDissolveProgram(
  gl: WebGL2RenderingContext | WebGLRenderingContext,
  isWebGL2: boolean
): FluidDissolveProgramHandle | null {
  // ── Select GLSL sources ────────────────────────────────────────────────────
  const vertSrc = isWebGL2 ? OVERLAY_VERT_SRC_300 : OVERLAY_VERT_SRC_100;
  const fragSrc = isWebGL2 ? FLUID_DISSOLVE_FRAG_SRC_300 : FLUID_DISSOLVE_FRAG_SRC_100;

  // ── Compile vertex shader ──────────────────────────────────────────────────
  const vert = compileShader(
    gl,
    gl.VERTEX_SHADER,
    vertSrc,
    `fluid-dissolve-vert (${isWebGL2 ? "300es" : "100"})`
  );
  if (!vert) return null;

  // ── Compile fragment shader ────────────────────────────────────────────────
  const frag = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    fragSrc,
    `fluid-dissolve-frag (${isWebGL2 ? "300es" : "100"})`
  );
  if (!frag) {
    gl.deleteShader(vert);
    return null;
  }

  // ── Link program ───────────────────────────────────────────────────────────
  const program = linkProgram(gl, vert, frag);

  // Release shader objects after link — no longer needed.
  gl.deleteShader(vert);
  gl.deleteShader(frag);

  if (!program) return null;

  // ── Resolve attribute locations ────────────────────────────────────────────
  const attribs: OverlayAttribLocations = {
    a_position: gl.getAttribLocation(program, "a_position"),
  };

  if (attribs.a_position === -1) {
    console.warn(
      "[overlayShaders] fluid-dissolve program: a_position not found. " +
      "Vertex shader must declare `in vec2 a_position` (300 es) or " +
      "`attribute vec2 a_position` (100)."
    );
  }

  // ── Resolve standard overlay uniforms ────────────────────────────────────
  const baseUniforms: OverlayUniformLocations = {
    u_time:       gl.getUniformLocation(program, "u_time"),
    u_resolution: gl.getUniformLocation(program, "u_resolution"),
    u_progress:   gl.getUniformLocation(program, "u_progress"),
  };

  // ── Resolve dissolve-specific uniforms ────────────────────────────────────
  const dissolveUniforms: Pick<DissolveUniformLocations, "u_dock_origin" | "u_dissolve"> = {
    u_dock_origin: gl.getUniformLocation(program, "u_dock_origin"),
    u_dissolve:    gl.getUniformLocation(program, "u_dissolve"),
  };

  // ── Resolve fluid-dissolve-specific uniform ───────────────────────────────
  const fluidUniforms: Pick<FluidDissolveUniformLocations, "u_dye"> = {
    u_dye: gl.getUniformLocation(program, "u_dye"),
  };

  const uniforms: FluidDissolveUniformLocations = {
    ...baseUniforms,
    ...dissolveUniforms,
    ...fluidUniforms,
  };

  // ── Dev-mode diagnostics ──────────────────────────────────────────────────
  if (process.env.NODE_ENV === "development") {
    const missing = (Object.keys(uniforms) as (keyof FluidDissolveUniformLocations)[])
      .filter((k) => uniforms[k] === null)
      .join(", ");
    if (missing) {
      // u_progress is expected to be optimised out (declared but not used).
      // u_dye missing is always a critical error.
      const critical = (["u_dye", "u_dock_origin", "u_dissolve"] as const)
        .filter((k) => uniforms[k] === null)
        .join(", ");
      if (critical) {
        console.warn(
          `[overlayShaders] fluid-dissolve program: critical uniforms not active ` +
          `(check shader compile): ${critical}`
        );
      } else {
        console.debug(
          `[overlayShaders] fluid-dissolve program: non-critical uniforms ` +
          `optimised out: ${missing}`
        );
      }
    } else {
      console.debug(
        "[overlayShaders] fluid-dissolve program compiled — all uniforms active."
      );
    }
  }

  return { program, attribs, uniforms, isWebGL2 };
}
