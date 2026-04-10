/**
 * shaders.ts — Shared GLSL shader source for the Gray-Scott simulation pipeline
 *
 * Architecture overview
 * ─────────────────────
 * The simulation pipeline has three GPU passes per frame:
 *
 *   1. Compute pass (×stepsPerFrame)
 *      Vertex: PASSTHROUGH_VERT
 *      Fragment: (sim step shader — ping-pong RTT)
 *
 *   2. Display pass (×1)
 *      Vertex: PASSTHROUGH_VERT
 *      Fragment: (palette / display shader — to screen)
 *
 * Both passes share the same vertex shader. The vertex shader covers
 * a full-screen quad, passing normalized UV coordinates (0–1) through
 * to the fragment stage via the `vTexCoord` varying.
 *
 * Full-screen quad geometry
 * ─────────────────────────
 * We draw two triangles that cover NDC clip space exactly:
 *
 *   (-1,+1)       (+1,+1)
 *      ┌─────────────┐
 *      │  \          │
 *      │    \  tri2  │
 *      │ tri1 \      │
 *      │        \    │
 *      └─────────────┘
 *   (-1,-1)       (+1,-1)
 *
 * A triangle strip with 4 verts (or a single triangle trick with 3 verts
 * and gl_VertexID) both work. We use the explicit 4-vertex strip approach
 * for broad compatibility with older WebGL2 drivers.
 *
 * The `aPosition` attribute holds 2D NDC clip-space positions.
 * UV = position * 0.5 + 0.5 maps:
 *   (-1,-1) → (0,0)  — bottom-left (WebGL UV origin)
 *   (+1,+1) → (1,1)  — top-right
 *
 * Note on coordinate systems
 * ─────────────────────────
 * WebGL UV origin is bottom-left. The simulation texture is also
 * stored bottom-left (standard texImage2D convention). Because the
 * passthrough shader maps NDC directly to UVs without any Y-flip,
 * both the compute and display passes sample the texture correctly
 * without requiring any matrix or UV adjustment in the fragment shader.
 */

// ─── Passthrough Vertex Shader ────────────────────────────────────────────────

/**
 * PASSTHROUGH_VERT — Shared vertex shader for all full-screen passes.
 *
 * Inputs:
 *   aPosition  (vec2)  — NDC clip-space position, range [-1, +1]
 *
 * Outputs:
 *   vTexCoord  (vec2)  — interpolated UV coordinate, range [0, 1]
 *                        consumed by both the compute fragment shader
 *                        (to sample the ping-pong texture) and the
 *                        display fragment shader (to read sim output)
 *
 * Implementation notes:
 *   - No model/view/projection matrices needed — positions are already
 *     in clip space. The quad covers the entire NDC cube face at z=0.
 *   - The UV derivation aPosition * 0.5 + 0.5 is exact — no precision
 *     loss because aPosition values are always ±1.0 or 0.0.
 *   - `#version 300 es` is required for WebGL2 (`in`/`out` keywords,
 *     no `attribute`/`varying` — those belong to WebGL1/GLSL 1.00).
 */
export const PASSTHROUGH_VERT = /* glsl */`#version 300 es

// Vertex position in clip space (-1..+1 on both axes).
// Supplied by the full-screen quad vertex buffer.
in vec2 aPosition;

// UV coordinate passed to the fragment shader.
// Range: [0, 1] in both S (horizontal) and T (vertical).
// The compute shader uses this to sample the ping-pong state texture.
// The display shader uses this to sample the simulation output texture.
out vec2 vTexCoord;

void main() {
  // Map NDC [-1, +1] → UV [0, 1]
  // This is a compile-time-constant fold on all drivers.
  vTexCoord = aPosition * 0.5 + 0.5;

  // Output clip-space position at z=0, w=1 (on the near plane).
  // All fragments will pass the depth test trivially (no depth buffer
  // is attached to the ping-pong FBOs, and the display pass clears first).
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

// ─── Full-screen quad vertex data ─────────────────────────────────────────────

/**
 * QUAD_VERTS — 2D NDC positions for a full-screen triangle strip.
 *
 * Vertex order for GL_TRIANGLE_STRIP (draws two triangles):
 *
 *   0: (-1, -1)  bottom-left
 *   1: (+1, -1)  bottom-right
 *   2: (-1, +1)  top-left
 *   3: (+1, +1)  top-right
 *
 * Triangle winding:
 *   tri 1: 0→1→2  (counter-clockwise — front face)
 *   tri 2: 1→3→2  (counter-clockwise — front face)
 *
 * Use with: gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
 *
 * Stored as Float32Array for direct upload to WebGL buffer with no
 * conversion overhead.
 */
export const QUAD_VERTS = new Float32Array([
  -1, -1,  // bottom-left
   1, -1,  // bottom-right
  -1,  1,  // top-left
   1,  1,  // top-right
]);

/**
 * QUAD_VERTEX_COUNT — Number of vertices in QUAD_VERTS.
 * Pass to gl.drawArrays() as the count parameter.
 */
export const QUAD_VERTEX_COUNT = 4 as const;

// ─── Shader compilation utilities ─────────────────────────────────────────────

/**
 * Compiles a GLSL shader from source.
 *
 * Throws a descriptive error if compilation fails, including the full
 * info log from the driver. The error message includes the shader type
 * so the caller can identify which stage failed.
 *
 * @param gl     - Active WebGL2 context
 * @param type   - gl.VERTEX_SHADER or gl.FRAGMENT_SHADER
 * @param source - GLSL source string (must include #version directive)
 * @returns      - Compiled WebGLShader
 */
export function compileShader(
  gl: WebGL2RenderingContext,
  type: GLenum,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("[Shader] gl.createShader() returned null — context lost?");
  }

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? "(no info log)";
    const typeName = type === gl.VERTEX_SHADER ? "vertex" : "fragment";
    gl.deleteShader(shader);
    throw new Error(`[Shader] ${typeName} shader compile error:\n${info}`);
  }

  return shader;
}

/**
 * Links a vertex + fragment shader into a program.
 *
 * Throws a descriptive error on link failure including the driver info log.
 *
 * @param gl   - Active WebGL2 context
 * @param vert - Compiled vertex shader (from compileShader)
 * @param frag - Compiled fragment shader (from compileShader)
 * @returns    - Linked WebGLProgram
 */
export function linkProgram(
  gl: WebGL2RenderingContext,
  vert: WebGLShader,
  frag: WebGLShader
): WebGLProgram {
  const program = gl.createProgram();
  if (!program) {
    throw new Error("[Shader] gl.createProgram() returned null — context lost?");
  }

  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? "(no info log)";
    gl.deleteProgram(program);
    throw new Error(`[Shader] Program link error:\n${info}`);
  }

  return program;
}

/**
 * Builds a WebGLProgram from raw GLSL source strings.
 *
 * Convenience wrapper that compiles both stages and links in one call.
 * Deletes the intermediate shader objects after linking (they are no
 * longer needed once the program is linked).
 *
 * @param gl       - Active WebGL2 context
 * @param vertSrc  - Vertex shader GLSL source
 * @param fragSrc  - Fragment shader GLSL source
 * @returns        - Linked WebGLProgram ready for gl.useProgram()
 */
export function buildProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string
): WebGLProgram {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);

  const program = linkProgram(gl, vert, frag);

  // Shader objects are fully consumed by the linked program.
  // Detach + delete them to free driver-side memory immediately.
  gl.detachShader(program, vert);
  gl.detachShader(program, frag);
  gl.deleteShader(vert);
  gl.deleteShader(frag);

  return program;
}

// ─── Full-screen quad VAO setup ───────────────────────────────────────────────

/**
 * QuadGeometry — GPU-side vertex buffer + VAO for the full-screen quad.
 *
 * Shared across all passes that use PASSTHROUGH_VERT. Create once,
 * bind the VAO before each gl.drawArrays() call.
 */
export interface QuadGeometry {
  /** Vertex Array Object binding aPosition to the quad VBO */
  vao: WebGLVertexArrayObject;
  /** Vertex Buffer Object holding QUAD_VERTS data */
  vbo: WebGLBuffer;
}

/**
 * Creates the full-screen quad geometry (VAO + VBO) for a given program.
 *
 * The VAO records the vertex attribute binding so callers only need to
 * `gl.bindVertexArray(quad.vao)` before drawing — no per-frame attribute
 * setup required.
 *
 * @param gl      - Active WebGL2 context
 * @param program - The program whose `aPosition` attribute will be bound
 * @returns       QuadGeometry with vao and vbo handles
 */
export function createQuadGeometry(
  gl: WebGL2RenderingContext,
  program: WebGLProgram
): QuadGeometry {
  const vao = gl.createVertexArray();
  if (!vao) throw new Error("[Shader] gl.createVertexArray() returned null");

  const vbo = gl.createBuffer();
  if (!vbo) throw new Error("[Shader] gl.createBuffer() returned null");

  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTS, gl.STATIC_DRAW);

  const aPosition = gl.getAttribLocation(program, "aPosition");
  if (aPosition === -1) {
    throw new Error(
      '[Shader] aPosition attribute not found in program — ' +
      'ensure the vertex shader declares "in vec2 aPosition"'
    );
  }

  gl.enableVertexAttribArray(aPosition);
  gl.vertexAttribPointer(
    aPosition,
    2,          // 2 components (x, y)
    gl.FLOAT,   // 32-bit float
    false,      // not normalized
    0,          // stride: tightly packed
    0           // offset: start at byte 0
  );

  // Unbind — VAO state is captured, no need to keep buffer/array bound
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  return { vao, vbo };
}

/**
 * Destroys the quad geometry GPU resources.
 * Call on simulation teardown (component unmount).
 *
 * @param gl   - Active WebGL2 context
 * @param quad - QuadGeometry returned by createQuadGeometry
 */
export function destroyQuadGeometry(
  gl: WebGL2RenderingContext,
  quad: QuadGeometry
): void {
  gl.deleteVertexArray(quad.vao);
  gl.deleteBuffer(quad.vbo);
}

// ─── Gray-Scott Compute Fragment Shader ──────────────────────────────────────

/**
 * GRAY_SCOTT_COMPUTE_FRAG — Reaction-diffusion simulation step.
 *
 * This shader executes ONE Gray-Scott integration step per invocation.
 * It is run stepsPerFrame times per animation frame via the ping-pong
 * render-to-texture architecture (read from one FBO, write to the other).
 *
 * ─── Gray-Scott Model ────────────────────────────────────────────────────────
 * Two virtual chemicals inhabit the simulation domain:
 *
 *   U — "food" / substrate / activator   (starts at 1.0 everywhere)
 *   V — "catalyst" / inhibitor           (starts at 0.0, raised at seeds)
 *
 * The coupled PDE system (Pearson 1993):
 *
 *   ∂U/∂t = Du·∇²U  −  U·V²  +  F·(1 − U)
 *   ∂V/∂t = Dv·∇²V  +  U·V²  −  (F + k)·V
 *
 * Where:
 *   Du, Dv  — diffusion coefficients (U diffuses faster, Du > Dv)
 *   F       — feed rate: how quickly U is replenished from an external reservoir
 *   k       — kill rate: how quickly V is removed above the base feed-rate drain
 *   U·V²    — autocatalytic reaction: two V molecules catalyze consumption of
 *              one U molecule, producing three V molecules total (net: V grows,
 *              U shrinks). This nonlinear term is the engine of pattern formation.
 *
 * ─── Discrete Laplacian ──────────────────────────────────────────────────────
 * Uses the 9-point isotropic stencil rather than the naive 5-point stencil:
 *
 *   5-point stencil:    ∇²f ≈ N + S + E + W − 4·C
 *   Problem: diagonal diffusion is √2 slower → diamond-shaped artifacts
 *
 *   9-point (Mehrstellen / Collatz / isotropic) stencil:
 *     center    weight:  −1.00
 *     cardinal  weight:  +0.20  (×4)
 *     diagonal  weight:  +0.05  (×4)
 *     sum check: 4×0.20 + 4×0.05 − 1.00 = 0.80 + 0.20 − 1.00 = 0 ✓
 *
 *   This produces perfectly circular diffusion fronts, which are essential
 *   for biological authenticity (spots → circles, not diamonds or squares).
 *
 * ─── Boundary Conditions ─────────────────────────────────────────────────────
 * The simulation texture uses REPEAT wrap mode (set in pingPong.ts), so
 * sampling beyond the texture edge wraps toroidally. The simulation domain
 * is therefore a torus — patterns that grow off one edge reappear on the
 * opposite edge. This eliminates boundary artifacts and allows infinite
 * growth without fixed-wall reflections.
 *
 * ─── Euler Integration ───────────────────────────────────────────────────────
 * Forward Euler:  U_new = U + dt · (∂U/∂t)
 * Simple, cheap, sufficient for dt ≤ 1.0 with these parameters.
 * Stability is maintained by running multiple small steps per frame
 * (stepsPerFrame × dt = effective time advance per rendered frame).
 *
 * ─── Uniforms ────────────────────────────────────────────────────────────────
 *   uTexture    — ping-pong read texture (R=U, G=V, B=unused, A=unused)
 *   uTexelSize  — vec2(1/width, 1/height): pixel step for neighbor sampling
 *   uF          — feed rate    (preset-dependent, ~0.020–0.082)
 *   uK          — kill rate    (preset-dependent, ~0.049–0.068)
 *   uDu         — U diffusion  (typically 0.16–0.21)
 *   uDv         — V diffusion  (typically 0.05–0.11)
 *   uDt         — time step    (1.0 standard; reduce for stability at high stepsPerFrame)
 *   uMicLevel   — microphone energy [0, 1]; spatially perturbs V to add organic noise
 *                 (zero if mic access denied — graceful fallback)
 *
 * ─── Output ──────────────────────────────────────────────────────────────────
 *   fragColor.r — U_new: updated food concentration
 *   fragColor.g — V_new: updated catalyst concentration
 *   fragColor.b — preserved from input (0.0; reserved for future per-pixel F/k)
 *   fragColor.a — preserved from input (1.0)
 */
export const GRAY_SCOTT_COMPUTE_FRAG = /* glsl */`#version 300 es

precision highp float;
precision highp sampler2D;

// ─── Uniforms ─────────────────────────────────────────────────────────────────

// Ping-pong state texture: R=U (food), G=V (catalyst), B=reserved, A=unused
uniform sampler2D uTexture;

// Reciprocal of simulation texture dimensions:
//   uTexelSize = vec2(1.0 / simWidth, 1.0 / simHeight)
// Used to compute neighbor UV coordinates for the Laplacian stencil.
uniform vec2 uTexelSize;

// Gray-Scott feed rate — how fast U is replenished from an external reservoir.
// Higher F → patterns are washed out; lower F → sparse, isolated structures.
// Biological range: 0.020 (sparse) to 0.082 (dense labyrinthine).
uniform float uF;

// Gray-Scott kill rate — how fast V is removed from the system (above baseline F).
// Together with F, determines which pattern archetype emerges (Pearson 1993 map).
// Biological range: 0.049 to 0.068.
uniform float uK;

// Diffusion coefficient of U (the substrate / food chemical).
// U diffuses faster than V — this asymmetry is what drives self-organization.
// Standard value: 0.16–0.21 (dimensionless, normalized to grid spacing 1.0).
uniform float uDu;

// Diffusion coefficient of V (the autocatalytic / catalyst chemical).
// Always less than uDu. The ratio uDu/uDv is a key control parameter.
// Standard value: 0.05–0.11.
uniform float uDv;

// Integration time step. Forward Euler is stable for dt ≤ 1.0 with these
// parameters. Set by the preset; 1.0 is the standard value.
uniform float uDt;

// Microphone energy level in [0, 1].
// Injects a small spatial perturbation into V proportional to current audio level.
// Creates organic "breathing" in response to sound — patterns pulse with the mic.
// Must be 0.0 if mic permission denied (graceful silent fallback required).
uniform float uMicLevel;

// ─── Varyings ─────────────────────────────────────────────────────────────────

// Interpolated UV coordinate from the passthrough vertex shader, range [0, 1].
in vec2 vTexCoord;

// ─── Output ───────────────────────────────────────────────────────────────────

// New simulation state: R=U_new, G=V_new, B=passthrough, A=passthrough
out vec4 fragColor;

// ─── Discrete Laplacian (9-point isotropic stencil) ──────────────────────────
//
// Computes ∇²U and ∇²V simultaneously at the current texel using both U and V
// channel reads from the 8 surrounding neighbors.
//
// Stencil weights (sum = 0 — conservation of the Laplacian operator):
//
//   ┌─────┬─────┬─────┐
//   │ .05 │ .20 │ .05 │  NW  N  NE
//   ├─────┼─────┼─────┤
//   │ .20 │-1.0 │ .20 │  W   C   E
//   ├─────┼─────┼─────┤
//   │ .05 │ .20 │ .05 │  SW  S  SE
//   └─────┴─────┴─────┘
//
// Why 9-point over 5-point?
//   5-point: diffuses at rate 1.0 on cardinal axes, ~0.71 on diagonal axes.
//   9-point: diffuses isotropically (equal rate in all directions).
//   For biological patterns (circular spots, radial branching), isotropy is
//   critical — the 5-point stencil produces visibly square artifacts.
//
// The texture uses REPEAT wrap mode so stencil reads at the boundary wrap
// toroidally — no special edge handling needed in this shader.
//
// Returns: vec2(lapU, lapV) — the Laplacian of U and V at the current texel.
vec2 laplacian9(vec2 centerUV) {
  vec2 ts = uTexelSize;

  // ── Cardinal neighbors (weight 0.20) ──────────────────────────────────────
  vec2 n  = texture(uTexture, vTexCoord + vec2( 0.0,  ts.y)).rg; // North
  vec2 s  = texture(uTexture, vTexCoord + vec2( 0.0, -ts.y)).rg; // South
  vec2 e  = texture(uTexture, vTexCoord + vec2( ts.x,  0.0)).rg; // East
  vec2 w  = texture(uTexture, vTexCoord + vec2(-ts.x,  0.0)).rg; // West

  // ── Diagonal neighbors (weight 0.05) ──────────────────────────────────────
  vec2 ne = texture(uTexture, vTexCoord + vec2( ts.x,  ts.y)).rg; // North-East
  vec2 nw = texture(uTexture, vTexCoord + vec2(-ts.x,  ts.y)).rg; // North-West
  vec2 se = texture(uTexture, vTexCoord + vec2( ts.x, -ts.y)).rg; // South-East
  vec2 sw = texture(uTexture, vTexCoord + vec2(-ts.x, -ts.y)).rg; // South-West

  // ── Weighted sum ──────────────────────────────────────────────────────────
  // ∇²(U,V) = 0.20·(N+S+E+W) + 0.05·(NE+NW+SE+SW) - 1.00·center
  return  0.20 * (n + s + e + w)
        + 0.05 * (ne + nw + se + sw)
        - 1.00 * centerUV;
}

// ─── Hash function for spatial noise ─────────────────────────────────────────
//
// Fast low-quality hash for per-texel pseudorandom values.
// Used to spatially modulate the mic-level perturbation so the injection
// is organic-looking rather than a flat uniform V bump.
//
// Source: Dave Hoskins' "hash without sine" (ShaderToy license CC-BY-SA)
// Modified to operate on vec2 → float.
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(443.897, 441.423, 437.195));
  p3 += dot(p3, p3.yzx + 19.19);
  return fract((p3.x + p3.y) * p3.z);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

void main() {

  // ── 1. Sample current state at this texel ───────────────────────────────────
  vec4 state = texture(uTexture, vTexCoord);
  float u = state.r;   // U concentration — food/substrate, starts at 1.0
  float v = state.g;   // V concentration — catalyst/inhibitor, starts at 0.0

  // ── 2. Compute the 9-point isotropic Laplacian ──────────────────────────────
  // lap.x = ∇²U,  lap.y = ∇²V
  // The REPEAT wrap mode on the texture ensures toroidal boundary conditions:
  // edges fold onto each other — no hard walls, no boundary reflections.
  vec2 lap = laplacian9(vec2(u, v));

  // ── 3. Gray-Scott reaction-diffusion equations ──────────────────────────────
  //
  // ∂U/∂t = Du·∇²U  −  U·V²  +  F·(1 − U)
  //
  //   Du·∇²U        diffusion: U spreads (smooths concentration gradients)
  //   −U·V²         consumption: the autocatalytic UVV reaction removes U
  //   +F·(1 − U)    feed: external reservoir drives U back toward 1.0
  //
  // ∂V/∂t = Dv·∇²V  +  U·V²  −  (F + k)·V
  //
  //   Dv·∇²V        diffusion: V spreads (but slower than U — key asymmetry)
  //   +U·V²         production: same autocatalytic reaction produces V
  //   −(F+k)·V      drain: V decays; k parameterizes "extra" removal above F
  //
  // The shared term U·V² is the nonlinear autocatalytic reaction rate.
  // It is positive for V (V catalyzes its own production) and negative for U
  // (U is consumed). This creates the Turing instability that drives patterning.

  float uvv = u * v * v;   // Autocatalytic reaction rate: U·V²

  float duDt = uDu * lap.x  -  uvv  +  uF * (1.0 - u);
  float dvDt = uDv * lap.y  +  uvv  -  (uF + uK) * v;

  // ── 4. Forward Euler integration step ───────────────────────────────────────
  //
  // U_new = U + dt·(∂U/∂t)
  // V_new = V + dt·(∂V/∂t)
  //
  // Forward Euler is first-order accurate and conditionally stable.
  // Stability condition: dt ≤ min(dx², dy²) / (2·max(Du, Dv))
  // With dx=dy=1, Du≤0.21: dt ≤ 1/(2·0.21) ≈ 2.38.
  // We use dt ≤ 1.0 to maintain a comfortable stability margin.

  float uNew = u + uDt * duDt;
  float vNew = v + uDt * dvDt;

  // ── 5. Optional microphone perturbation ─────────────────────────────────────
  //
  // Injects a spatially-varied V perturbation proportional to mic energy.
  // The hash function produces spatially-incoherent noise so the injection
  // looks like a field of tiny spontaneous nucleation events — organic, not
  // a flat uniform field flash.
  //
  // Perturbation is tiny (≤ 0.004·micLevel) to avoid overwhelming the
  // existing chemistry — it nudges the system into new configurations rather
  // than blowing up the field.
  //
  // uMicLevel = 0.0 when mic is denied (no permission dialog needed;
  // the simulation runs without any audio reactivity).

  if (uMicLevel > 0.0) {
    float noise = hash21(vTexCoord * 512.0);   // Per-texel random value
    // Inject V only where the noise value is above a threshold — creates
    // sparse nucleation sites rather than uniform V boost
    float threshold = 1.0 - uMicLevel * 0.15;  // At max mic, ~15% of texels activated
    if (noise > threshold) {
      // Seed strength proportional to mic level × how far above threshold
      float seedStrength = uMicLevel * (noise - threshold) / (1.0 - threshold);
      vNew = min(1.0, vNew + seedStrength * 0.008);
    }
  }

  // ── 6. Clamp to physical range [0, 1] ───────────────────────────────────────
  //
  // Concentrations are bounded by physical constraints: no negative mass,
  // no super-unity concentration. Without clamping, large dt or extreme F/k
  // values near the stability boundary can produce NaN through runaway growth.
  // The clamp acts as a soft numerical floor/ceiling, keeping the simulation
  // stable even under user-driven parameter changes during interaction.

  uNew = clamp(uNew, 0.0, 1.0);
  vNew = clamp(vNew, 0.0, 1.0);

  // ── 7. Write new state to ping-pong write target ─────────────────────────────
  //
  // R = U_new: updated food/substrate concentration
  // G = V_new: updated catalyst/inhibitor concentration
  // B = state.b: preserved (0.0 reserved for future per-pixel F/k parameters)
  // A = state.a: preserved (1.0 — used as alpha by display shader)

  fragColor = vec4(uNew, vNew, state.b, state.a);
}
`;

// ─── Display / Color Palette Fragment Shader ─────────────────────────────────

/**
 * GRAY_SCOTT_DISPLAY_FRAG — Maps V concentration to screen color via palette.
 *
 * Reads the simulation state texture and maps the V channel (catalyst
 * concentration) through one of three distinct color palettes.
 *
 * V typically peaks around 0.25–0.35 in active pattern regions.
 * Scaling by 3.0 maps this to [0,1] so the full color gradient is used.
 *
 * Palettes (cycled by P key — undocumented):
 *   0 — Bioluminescent: obsidian → abyssal teal → electric cyan → white
 *   1 — Amber Leopard:  near-black → mahogany → molten amber → straw gold
 *   2 — Void Violet:    absolute black → deep space → electric violet → ghost white
 *
 * Uniforms:
 *   uTexture — RGBA32F simulation state (R=U, G=V)
 *   uPalette — int [0,1,2]
 *
 * Gamma correction: pow(color, 1/2.2 ≈ 0.4545) for sRGB display.
 */
export const GRAY_SCOTT_DISPLAY_FRAG = /* glsl */`#version 300 es
precision highp float;

uniform sampler2D uTexture;
uniform int       uPalette;

in  vec2 vTexCoord;
out vec4 fragColor;

// ── Palette 0: Bioluminescent ──────────────────────────────────────────────
vec3 palette_bio(float t) {
  if (t < 0.35) {
    float s = (t / 0.35);
    return mix(vec3(0.01, 0.02, 0.05), vec3(0.03, 0.22, 0.22), s * s);
  } else if (t < 0.70) {
    float s = (t - 0.35) / 0.35;
    return mix(vec3(0.03, 0.22, 0.22), vec3(0.0, 0.82, 0.72), s);
  } else {
    float s = (t - 0.70) / 0.30;
    return mix(vec3(0.0, 0.82, 0.72), vec3(0.75, 1.0, 0.95), s * s);
  }
}

// ── Palette 1: Amber Leopard ───────────────────────────────────────────────
vec3 palette_amber(float t) {
  if (t < 0.30) {
    float s = t / 0.30;
    return mix(vec3(0.04, 0.01, 0.00), vec3(0.30, 0.10, 0.01), s * s);
  } else if (t < 0.65) {
    float s = (t - 0.30) / 0.35;
    return mix(vec3(0.30, 0.10, 0.01), vec3(0.82, 0.47, 0.02), s);
  } else {
    float s = (t - 0.65) / 0.35;
    return mix(vec3(0.82, 0.47, 0.02), vec3(1.00, 0.90, 0.55), s);
  }
}

// ── Palette 2: Void Violet ─────────────────────────────────────────────────
vec3 palette_void(float t) {
  if (t < 0.25) {
    float s = t / 0.25;
    return mix(vec3(0.00, 0.00, 0.005), vec3(0.06, 0.00, 0.14), s * s * s);
  } else if (t < 0.65) {
    float s = (t - 0.25) / 0.40;
    return mix(vec3(0.06, 0.00, 0.14), vec3(0.52, 0.12, 0.92), s);
  } else {
    float s = (t - 0.65) / 0.35;
    return mix(vec3(0.52, 0.12, 0.92), vec3(0.94, 0.88, 1.00), s * s);
  }
}

void main() {
  float v = texture(uTexture, vTexCoord).g;
  // Scale V into full [0,1] display range (V peaks ~0.25–0.35 in simulation)
  float t = clamp(v * 3.0, 0.0, 1.0);

  vec3 color;
  if (uPalette == 0) {
    color = palette_bio(t);
  } else if (uPalette == 1) {
    color = palette_amber(t);
  } else {
    color = palette_void(t);
  }

  // Approximate sRGB gamma correction (linear → display space)
  color = pow(max(color, vec3(0.0)), vec3(0.4545));

  fragColor = vec4(color, 1.0);
}`;

/**
 * Typed uniform locations for the display program.
 */
export interface DisplayUniformLocations {
  uTexture: WebGLUniformLocation;
  uPalette: WebGLUniformLocation;
}

/**
 * Queries and returns all uniform locations for the display program.
 */
export function getDisplayUniforms(
  gl: WebGL2RenderingContext,
  program: WebGLProgram
): DisplayUniformLocations {
  function loc(name: string): WebGLUniformLocation {
    const l = gl.getUniformLocation(program, name);
    if (l === null) throw new Error(`[Shader] Display uniform "${name}" not found.`);
    return l;
  }
  return {
    uTexture: loc("uTexture"),
    uPalette: loc("uPalette"),
  };
}

// ─── Compute Shader Uniform Locations ─────────────────────────────────────────

/**
 * Typed uniform locations for the Gray-Scott compute program.
 *
 * Cached after program creation via getComputeUniforms().
 * Pass to setComputeUniforms() every frame before drawing.
 */
export interface ComputeUniformLocations {
  uTexture:   WebGLUniformLocation;
  uTexelSize: WebGLUniformLocation;
  uF:         WebGLUniformLocation;
  uK:         WebGLUniformLocation;
  uDu:        WebGLUniformLocation;
  uDv:        WebGLUniformLocation;
  uDt:        WebGLUniformLocation;
  uMicLevel:  WebGLUniformLocation;
}

/**
 * Queries and returns all uniform locations for the compute program.
 *
 * Call once after buildProgram() — gl.getUniformLocation() is a driver
 * query that should not be called per-frame.
 *
 * Throws if any required uniform is missing (typo guard / shader mismatch).
 *
 * @param gl      - Active WebGL2 context
 * @param program - Linked compute program (built with GRAY_SCOTT_COMPUTE_FRAG)
 * @returns       ComputeUniformLocations with all cached location handles
 */
export function getComputeUniforms(
  gl: WebGL2RenderingContext,
  program: WebGLProgram
): ComputeUniformLocations {
  function loc(name: string): WebGLUniformLocation {
    const l = gl.getUniformLocation(program, name);
    if (l === null) {
      throw new Error(
        `[Shader] Compute uniform "${name}" not found in program. ` +
        "Check GRAY_SCOTT_COMPUTE_FRAG for typos."
      );
    }
    return l;
  }

  return {
    uTexture:   loc("uTexture"),
    uTexelSize: loc("uTexelSize"),
    uF:         loc("uF"),
    uK:         loc("uK"),
    uDu:        loc("uDu"),
    uDv:        loc("uDv"),
    uDt:        loc("uDt"),
    uMicLevel:  loc("uMicLevel"),
  };
}

/**
 * Sets all Gray-Scott compute uniforms for one simulation step.
 *
 * Binds the read texture to texture unit 0, uploads simulation parameters,
 * and sets mic level. Call this once per simulation step before drawArrays().
 *
 * @param gl        - Active WebGL2 context
 * @param u         - Cached uniform locations (from getComputeUniforms)
 * @param texture   - The ping-pong READ texture for this step
 * @param texelSize - [1/width, 1/height] matching the simulation texture size
 * @param F         - Feed rate (from active preset)
 * @param k         - Kill rate (from active preset)
 * @param Du        - U diffusion coefficient (from active preset)
 * @param Dv        - V diffusion coefficient (from active preset)
 * @param dt        - Integration time step (from active preset)
 * @param micLevel  - Mic energy [0, 1]; pass 0.0 if mic denied/unavailable
 */
export function setComputeUniforms(
  gl: WebGL2RenderingContext,
  u: ComputeUniformLocations,
  texture: WebGLTexture,
  texelSize: [number, number],
  F: number,
  k: number,
  Du: number,
  Dv: number,
  dt: number,
  micLevel: number
): void {
  // Bind read texture to unit 0
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(u.uTexture, 0);

  // Texel size for neighbor offsets
  gl.uniform2f(u.uTexelSize, texelSize[0], texelSize[1]);

  // Gray-Scott parameters
  gl.uniform1f(u.uF, F);
  gl.uniform1f(u.uK, k);
  gl.uniform1f(u.uDu, Du);
  gl.uniform1f(u.uDv, Dv);
  gl.uniform1f(u.uDt, dt);

  // Microphone level — 0.0 if denied (silent fallback)
  gl.uniform1f(u.uMicLevel, micLevel);
}
