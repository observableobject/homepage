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
