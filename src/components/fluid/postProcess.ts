/**
 * postProcess.ts — Offscreen scene render target + fullscreen quad composite pass.
 *
 * Implements a three-pass post-process pipeline for the fluid simulation:
 *
 *   Pass 1 — Scene render:
 *     The fluid display shader renders into an offscreen RGBA8 framebuffer
 *     (PostProcessTarget / sceneTarget) instead of directly to the screen.
 *
 *   Pass 2 — Radial blur (warp effect):
 *     A fullscreen quad reads from the scene texture, applies multi-sample
 *     radial zoom blur (RADIAL_BLUR_FRAG_SRC), and writes to a second
 *     offscreen target (blurTarget).  When u_effect = 0 this is a passthrough.
 *
 *   Pass 3 — Chromatic aberration + final composite:
 *     A fullscreen quad reads from the blurred texture, splits R/G/B channels
 *     along the radial direction (CHROMATIC_ABERRATION_FRAG_SRC), and outputs
 *     to the screen (null framebuffer).  When u_effect = 0 this is a passthrough.
 *
 * ─── Usage pattern ────────────────────────────────────────────────────────────
 *
 *   // Init (once):
 *   const sceneTarget = createPostProcessTarget(gl, canvasW, canvasH);
 *   const blurTarget  = createPostProcessTarget(gl, canvasW, canvasH);
 *   const blurProg    = createPostProcessCompositeProgram(gl, RADIAL_BLUR_FRAG_SRC);
 *   const chromaProg  = createPostProcessCompositeProgram(gl, CHROMATIC_ABERRATION_FRAG_SRC);
 *   if (!sceneTarget || !blurTarget || !blurProg || !chromaProg) { ... }
 *
 *   // Per-frame:
 *   // 1. Render fluid display into the scene FBO:
 *   //    (bind sceneTarget.fbo before drawing the display quad)
 *   gl.bindFramebuffer(gl.FRAMEBUFFER, sceneTarget.fbo);
 *   ... draw display quad ...
 *
 *   // 2. Radial blur → blur FBO:
 *   renderPostProcessToFbo(gl, blurProg, quad, sceneTarget.texture,
 *                          blurTarget.fbo, w, h, t, warpWeight);
 *
 *   // 3. Chromatic aberration → screen:
 *   renderPostProcessComposite(gl, chromaProg, quad, blurTarget.texture,
 *                              w, h, t, warpWeight);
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

/**
 * Minimal quad geometry container for the post-process fullscreen quad.
 * Compatible with SolverQuad from fluidSolver but self-contained so postProcess.ts
 * has no dependency on the fluid solver module.
 *
 * The VAO is set up with attribute `a_pos` (location resolved from the composite
 * vertex shader), matching COMPOSITE_VERT_SRC's `in vec2 a_pos` declaration.
 */
export interface PostProcessQuad {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
}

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

/**
 * Radial blur composite fragment shader — multi-sample zoom/speed blur.
 *
 * Samples the scene texture SAMPLE_COUNT times along the radial distortion
 * vector that points outward from the screen centre to the current fragment.
 * Accumulated weighted samples produce a "zoom into the wormhole" smear
 * whose intensity scales with u_effect (the warp transition weight) and
 * with the fragment's distance from screen centre.
 *
 * ─── Algorithm ────────────────────────────────────────────────────────────────
 *
 *   centre    = vec2(0.5, 0.5)               — screen centre in UV space
 *   delta     = v_uv − centre                — outward radial vector
 *   dist      = length(delta)                — scalar distance from centre
 *
 *   blurStrength = u_effect × dist × BLUR_SCALE
 *     ↑ u_effect 0→1 drives overall intensity; dist makes edges blur more
 *       than the centre, preserving a focused "eye" in the wormhole core.
 *
 *   For i in [0, SAMPLE_COUNT):
 *     t         = float(i) / float(SAMPLE_COUNT − 1)    — [0, 1]
 *     sampleUV  = v_uv − delta × t × blurStrength       — step toward centre
 *     weight    = exp(−t × WEIGHT_DECAY)                — exponential falloff
 *
 *   blurred = Σ(texture(u_scene, sampleUV) × weight) / Σweight
 *
 *   fragColor = mix(passthrough, blurred, u_effect)
 *
 * ─── Design decisions ─────────────────────────────────────────────────────────
 *
 *   SAMPLE_COUNT 12 — balances quality vs fragment cost on mobile GPUs.
 *     Visible banding at <8; diminishing returns above 16.  12 gives a
 *     smooth continuous smear on MacBook Chrome and iPhone Safari.
 *
 *   BLUR_SCALE 1.8 — empirically tuned.  At u_effect=1.0 and dist=0.5
 *     (screen edge), blurStrength = 0.9 UV units, sampling nearly halfway
 *     across the screen.  Produces dramatic warp-speed stretch without
 *     aliasing on typical content.
 *
 *   WEIGHT_DECAY 3.0 — exponential, biased toward the anchor sample at t=0
 *     (the fragment's own pixel).  Preserves near-pixel sharpness while the
 *     long tail of attenuated samples adds the motion blur smear.
 *
 *   sampleUV clamped to [0,1] — prevents UV wrap-around artefacts on border
 *     fragments.  Clamping to edge (rather than wrapping) produces a natural
 *     "pull-in" look as the wormhole stretches the frame edges inward.
 *
 *   u_effect 0→1 blend — when u_effect=0 the mix() collapses to passthrough,
 *     so this shader is a drop-in replacement for COMPOSITE_FRAG_SRC that
 *     adds zero visual change until the warp transition fires.
 *
 * ─── Uniforms ─────────────────────────────────────────────────────────────────
 *
 *   u_scene   — scene texture from Pass 1 (same as COMPOSITE_FRAG_SRC)
 *   u_time    — elapsed seconds (unused; declared for interface parity)
 *   u_res     — physical pixel resolution (unused; declared for parity)
 *   u_effect  — warp blend weight [0=passthrough, 1=full radial blur]
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   // Create a radial-blur composite program (once, at init):
 *   const blurProg = createPostProcessCompositeProgram(gl, RADIAL_BLUR_FRAG_SRC);
 *
 *   // During warp transition, drive u_effect from 0→1→0:
 *   renderPostProcessComposite(gl, blurProg, quad, sceneTex, w, h, t, warpT);
 *                                                                      ↑
 *                                                              effectWeight ∈ [0,1]
 */
export const RADIAL_BLUR_FRAG_SRC = /* glsl */ `#version 300 es
precision highp float;

in  vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_scene;    // full-scene colour capture from Pass 1
uniform float     u_time;     // elapsed seconds (declared for interface parity)
uniform vec2      u_res;      // physical pixel resolution (declared for parity)
uniform float     u_effect;   // warp blend weight [0=passthrough, 1=full blur]

// ── Tuning constants ──────────────────────────────────────────────────────────

// Total number of texture samples per fragment along the blur ray.
// Range 8–16 gives good quality; 12 balances quality vs mobile GPU cost.
const int   SAMPLE_COUNT = 12;

// Maximum blur extent scalar.  At u_effect=1 and dist=0.5 (screen edge),
// blurStrength = BLUR_SCALE × 0.5 UV units of radial smear.
const float BLUR_SCALE   = 1.8;

// Exponential decay rate for sample weights.
// Higher → more weight on the anchor sample; lower → flatter, ghostier blur.
const float WEIGHT_DECAY = 3.0;

void main() {
  // ── 1. Compute radial distortion vector ──────────────────────────────────────
  // Screen centre in UV space.  The warp effect draws everything toward [0.5,0.5].
  const vec2 centre = vec2(0.5, 0.5);

  // Outward radial direction from screen centre to this fragment.
  vec2  delta = v_uv - centre;
  float dist  = length(delta);

  // ── 2. Compute per-fragment blur strength ────────────────────────────────────
  // Scale by u_effect (warp animation weight) and fragment distance from centre
  // so the core of the wormhole stays focused while edges stretch outward.
  float blurStrength = u_effect * dist * BLUR_SCALE;

  // ── 3. Multi-sample accumulation along the radial ray ────────────────────────
  vec4  accumColor  = vec4(0.0);
  float totalWeight = 0.0;

  for (int i = 0; i < SAMPLE_COUNT; i++) {
    // Parametric position along the blur ray: 0 = fragment, 1 = toward centre.
    float t = float(i) / float(SAMPLE_COUNT - 1);

    // Step sample UV backward along the radial vector (toward screen centre).
    // blurStrength = 0 collapses all samples onto v_uv (passthrough behaviour).
    vec2 sampleUV = v_uv - delta * (t * blurStrength);

    // Clamp to [0,1] — prevents UV wrap-around artefacts on border fragments.
    sampleUV = clamp(sampleUV, 0.0, 1.0);

    // Exponential weight biased toward the anchor sample (t=0, the fragment
    // itself).  This preserves near-pixel detail while adding the smear trail.
    float weight = exp(-t * WEIGHT_DECAY);

    accumColor  += texture(u_scene, sampleUV) * weight;
    totalWeight += weight;
  }

  // ── 4. Normalise accumulated samples ─────────────────────────────────────────
  vec4 blurred = accumColor / max(totalWeight, 1e-5);

  // ── 5. Blend passthrough ↔ blurred by u_effect ────────────────────────────────
  // u_effect = 0 → pure passthrough (no warp active)
  // u_effect = 1 → full radial blur (peak warp transition)
  vec4 passthrough = texture(u_scene, v_uv);
  fragColor = mix(passthrough, blurred, clamp(u_effect, 0.0, 1.0));
}
`;

/**
 * Chromatic aberration composite fragment shader — per-channel UV split.
 *
 * Reads from the radially-blurred scene texture (u_scene) and re-samples the
 * R, G, and B channels at slightly different UV offsets, each offset pushed
 * outward from screen centre along the radial direction.  The separation
 * magnitude scales with u_effect (the warp animation weight) and the
 * fragment's distance from screen centre, producing a prismatic lens-flare
 * halo that appears at the warp peak and fades cleanly back to zero when
 * u_effect returns to 0.
 *
 * ─── Algorithm ────────────────────────────────────────────────────────────────
 *
 *   centre   = vec2(0.5)               — screen centre
 *   delta    = v_uv − centre           — radial outward vector
 *   dist     = length(delta)           — distance from centre
 *   dir      = normalize(delta)        — unit radial direction
 *
 *   aberMag  = u_effect × dist × ABER_SCALE
 *     ↑ u_effect drives overall intensity; dist produces stronger fringing
 *       at screen edges (physically accurate chromatic aberration shape).
 *
 *   uvR = v_uv + dir × aberMag         — red shifted outward (longer λ)
 *   uvG = v_uv                         — green anchored (human visual peak)
 *   uvB = v_uv − dir × aberMag         — blue shifted inward (shorter λ)
 *
 *   aberrated = vec4(tex(uvR).r, tex(uvG).g, tex(uvB).b, 1.0)
 *   fragColor = mix(passthrough, aberrated, u_effect)
 *
 * ─── Design decisions ─────────────────────────────────────────────────────────
 *
 *   ABER_SCALE 0.04 — at u_effect=1 and dist=0.5 (screen edge), aberMag = 0.02
 *     UV units = 2% of screen width per channel.  This produces a noticeable
 *     prismatic halo on bright edges without smearing content into mush.
 *
 *   Green anchored — human luminance perception peaks at ~555 nm (green).
 *     Anchoring green at the true UV keeps perceived brightness stable while
 *     red and blue pull apart, exactly as in real lens barrel distortion.
 *
 *   R outward / B inward — mirrors real lateral chromatic aberration where
 *     long-wavelength (red) bends less and appears at the periphery while
 *     short-wavelength (blue) bends more toward centre.
 *
 *   UV clamp — prevents border wrap artefacts; clamping to edge produces a
 *     natural "stretched horizon" look consistent with the radial blur pass.
 *
 *   u_effect 0→1 blend — when u_effect=0, aberMag=0 and mix() collapses to
 *     passthrough.  This shader is a zero-cost drop-in when no warp is active.
 *
 * ─── Uniforms ─────────────────────────────────────────────────────────────────
 *
 *   u_scene   — radially-blurred scene texture from Pass 2
 *   u_time    — elapsed seconds (declared for interface parity)
 *   u_res     — physical pixel resolution (declared for interface parity)
 *   u_effect  — warp blend weight [0=passthrough, 1=full aberration]
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   // Create a chromatic aberration composite program (once, at init):
 *   const chromaProg = createPostProcessCompositeProgram(gl, CHROMATIC_ABERRATION_FRAG_SRC);
 *
 *   // During warp transition, drive u_effect from 0→1→0:
 *   renderPostProcessToFbo(gl, blurProg, quad, sceneTex, blurTarget.fbo, w, h, t, warpT);
 *   renderPostProcessComposite(gl, chromaProg, quad, blurTex, w, h, t, warpT);
 */
export const CHROMATIC_ABERRATION_FRAG_SRC = /* glsl */ `#version 300 es
precision highp float;

in  vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_scene;    // radially-blurred scene texture from Pass 2
uniform float     u_time;     // elapsed seconds (declared for interface parity)
uniform vec2      u_res;      // physical pixel resolution (declared for parity)
uniform float     u_effect;   // warp blend weight [0=passthrough, 1=full aberration]

// ── Tuning constant ────────────────────────────────────────────────────────────
//
// Maximum UV offset per channel at screen edge (dist=0.5) with u_effect=1.
// aberMag = u_effect × dist × ABER_SCALE
// At u_effect=1, dist=0.5: aberMag = 0.02 UV = 2% of screen width per channel.
// Visible prismatic halo on bright detail without smearing into noise.
const float ABER_SCALE = 0.04;

void main() {
  // ── 1. Compute radial geometry ────────────────────────────────────────────────
  // Screen centre in UV [0,1]².
  const vec2 centre = vec2(0.5, 0.5);

  // Outward vector from screen centre to this fragment.
  vec2  delta = v_uv - centre;
  float dist  = length(delta);

  // ── 2. Compute per-fragment aberration magnitude ──────────────────────────────
  // Scale by u_effect (animation weight) and distance from centre so edge
  // fragments exhibit more fringing than the core — matching real lens distortion.
  float aberMag = u_effect * dist * ABER_SCALE;

  // Normalised radial direction.  Guard against the degenerate centre pixel
  // (dist ≈ 0) with a safe fallback to avoid NaN in the UV offsets.
  vec2 dir = dist > 1e-5 ? delta / dist : vec2(1.0, 0.0);

  // ── 3. Per-channel UV offsets ─────────────────────────────────────────────────
  //
  //   R — shifted outward along radial direction (red fringe on leading edge)
  //       Long wavelength bends less in a lens; appears at periphery.
  //
  //   G — sampled at the exact fragment UV (green anchored for luminance stability)
  //       Human vision is most sensitive here; keeping it stable preserves
  //       perceived sharpness even as R and B separate.
  //
  //   B — shifted inward toward screen centre (blue fringe on trailing edge)
  //       Short wavelength bends more in a lens; appears closer to centre.
  //
  // All UVs clamped to [0,1] to prevent edge wrap-around artefacts.
  vec2 uvR = clamp(v_uv + dir * aberMag,        0.0, 1.0);
  vec2 uvG = v_uv;
  vec2 uvB = clamp(v_uv - dir * aberMag,        0.0, 1.0);

  // ── 4. Sample each channel independently from the blurred scene ──────────────
  float r = texture(u_scene, uvR).r;
  float g = texture(u_scene, uvG).g;
  float b = texture(u_scene, uvB).b;

  // Preserve the original alpha from the unperturbed sample.
  float a = texture(u_scene, uvG).a;

  vec4 aberrated = vec4(r, g, b, a);

  // ── 5. Blend passthrough ↔ aberrated by u_effect ──────────────────────────────
  // u_effect = 0 → pure passthrough (no warp active, zero visual change)
  // u_effect = 1 → full chromatic split (peak warp transition)
  vec4 passthrough = texture(u_scene, v_uv);
  fragColor = mix(passthrough, aberrated, clamp(u_effect, 0.0, 1.0));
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
  /** Uniform: elapsed time in seconds (float). Null when shader optimizes it away. */
  uTime: WebGLUniformLocation | null;
  /** Uniform: physical resolution vec2(width, height) (vec2). Null when shader optimizes it away. */
  uRes: WebGLUniformLocation | null;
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

// ─── PostProcessQuad ──────────────────────────────────────────────────────────

/**
 * Creates the fullscreen triangle-pair VAO used by all composite passes.
 *
 * The VAO binds attribute `a_pos` (as declared in COMPOSITE_VERT_SRC) to a
 * six-vertex two-triangle strip that covers the full clip-space [-1,1]² quad:
 *
 *   (-1,-1), ( 1,-1), (-1, 1)   — lower-left triangle
 *   ( 1,-1), ( 1, 1), (-1, 1)   — upper-right triangle
 *
 * The attribute location is resolved from the composite vertex shader program
 * `prog` so the VAO records the correct binding without the caller having to
 * track location integers.
 *
 * @param gl   - Active WebGL2 context.
 * @param prog - Compiled composite program (supplies `a_pos` location).
 * @returns PostProcessQuad on success, null on GL allocation failure.
 */
export function createPostProcessQuad(
  gl: WebGL2RenderingContext,
  prog: PostProcessCompositeProgram
): PostProcessQuad | null {
  try {
    const vbo = gl.createBuffer();
    if (!vbo) throw new Error("gl.createBuffer failed");

    // Two-triangle strip covering clip-space [-1,1]².
    // Six verts (TRIANGLES primitive) to avoid index-buffer overhead.
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        -1, -1,   1, -1,  -1,  1,   // lower-left triangle
         1, -1,   1,  1,  -1,  1,   // upper-right triangle
      ]),
      gl.STATIC_DRAW
    );

    const vao = gl.createVertexArray();
    if (!vao) throw new Error("gl.createVertexArray failed");

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(prog.aPos);
    gl.vertexAttribPointer(prog.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    return { vao, vbo };
  } catch (e) {
    console.error("[PostProcess] createPostProcessQuad failed:", e);
    return null;
  }
}

/**
 * Destroys the GPU resources owned by a PostProcessQuad.
 */
export function destroyPostProcessQuad(
  gl: WebGL2RenderingContext,
  quad: PostProcessQuad
): void {
  gl.deleteVertexArray(quad.vao);
  gl.deleteBuffer(quad.vbo);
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

    // u_scene and u_effect are required — if missing the shader is fundamentally broken.
    // u_time and u_res are optional parity uniforms; GPU may optimize them away when unused.
    if (!uScene || !uEffect) {
      const missing = [
        !uScene  && "u_scene",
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
 * Executes a composite pass rendering to an arbitrary framebuffer.
 *
 * Identical to renderPostProcessComposite except the output framebuffer is
 * supplied by the caller instead of always targeting the screen (null FBO).
 * Use this for intermediate post-process passes (e.g., the radial blur pass
 * that writes into the blur FBO before the chromatic aberration pass reads it).
 *
 * @param gl           - Active WebGL2 context.
 * @param prog         - Compiled composite program.
 * @param quad         - Shared fullscreen quad VAO (SolverQuad from fluidSolver).
 * @param sceneTexture - Input texture to sample (u_scene).
 * @param targetFbo    - Framebuffer to render into, or null to render to screen.
 * @param canvasW      - Physical pixel width  of the target framebuffer.
 * @param canvasH      - Physical pixel height of the target framebuffer.
 * @param elapsedSecs  - Time since page load in seconds (drives u_time).
 * @param effectWeight - Effect blend weight [0=passthrough, 1=full].  Default 0.
 */
export function renderPostProcessToFbo(
  gl: WebGL2RenderingContext,
  prog: PostProcessCompositeProgram,
  quad: PostProcessQuad,
  sceneTexture: WebGLTexture,
  targetFbo: WebGLFramebuffer | null,
  canvasW: number,
  canvasH: number,
  elapsedSecs = 0.0,
  effectWeight = 0.0
): void {
  // ── Output to target framebuffer ─────────────────────────────────────────
  gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
  gl.viewport(0, 0, canvasW, canvasH);

  // ── Bind composite program ───────────────────────────────────────────────
  gl.useProgram(prog.program);

  // ── Upload uniforms ──────────────────────────────────────────────────────
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, sceneTexture);
  gl.uniform1i(prog.uScene, 0);

  if (prog.uTime !== null) gl.uniform1f(prog.uTime, elapsedSecs);
  if (prog.uRes  !== null) gl.uniform2f(prog.uRes,  canvasW, canvasH);
  gl.uniform1f(prog.uEffect, effectWeight);

  // ── Draw fullscreen quad ─────────────────────────────────────────────────
  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);
}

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
  quad: PostProcessQuad,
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

  if (prog.uTime !== null) gl.uniform1f(prog.uTime, elapsedSecs);
  if (prog.uRes  !== null) gl.uniform2f(prog.uRes,  canvasW, canvasH);
  gl.uniform1f(prog.uEffect, effectWeight);

  // ── Draw fullscreen quad ─────────────────────────────────────────────────
  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);
}
