/**
 * GLSL noise utilities for shader-based vertex displacement.
 *
 * This module exports GLSL source strings for well-tested noise functions
 * used in the blob deformation vertex shader. Keeping these separate from
 * the main shader lets them be composed into any custom ShaderMaterial or
 * RawShaderMaterial without copy-paste.
 *
 * Noise hierarchy (ordered by computational cost):
 *   snoise3  → single-octave 3D simplex noise
 *   fbm3     → 4-octave fractal Brownian motion built on snoise3
 *
 * Per-vertex displacement contract:
 *   All displacement functions accept a world-space (or local-space) vertex
 *   position `vec3 p` and an animated time `float t`. They return a scalar
 *   displacement magnitude in the same unit system as the position — i.e.
 *   a value in the ~[-1, 1] range that the caller scales to the desired
 *   amplitude before adding to the vertex along its normal.
 *
 * Reference implementation: Ian McEwan / Ashima Arts webgl-noise
 *   https://github.com/ashima/webgl-noise
 */

// ---------------------------------------------------------------------------
// Helpers shared across noise functions
// ---------------------------------------------------------------------------

/**
 * GLSL helpers required by the simplex noise implementation.
 *
 * `mod289` keeps values in the finite range used by the permutation,
 * preventing numerical drift on large coordinates.
 * `permute` is a fast GPU-friendly hash function.
 * `taylorInvSqrt` computes inverse square root via a truncated Taylor
 * expansion — faster than sqrt() on most GPUs, with sufficient precision
 * for noise gradient normalisation.
 */
export const GLSL_NOISE_HELPERS = /* glsl */ `
  // Modulo-289 reduction: keeps permutation table values in finite range
  vec4 _mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec3 _mod289v3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }

  // GPU-friendly hash / permutation step
  vec4 _permute(vec4 x) { return _mod289(((x * 34.0) + 1.0) * x); }

  // Approximate 1/sqrt(x) — cheaper than native inversesqrt() on most hardware
  vec4 _taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
`;

// ---------------------------------------------------------------------------
// Simplex noise — 3D
// ---------------------------------------------------------------------------

/**
 * 3D simplex noise (Stefan Gustavson / Ashima Arts port).
 *
 * Returns a value in approximately [-1, 1]. The distribution is not
 * perfectly uniform but is well-suited to smooth, organic animation.
 *
 * Function name: `snoise3`
 * Signature: `float snoise3(vec3 v)`
 *
 * Uses the `_mod289`, `_permute`, and `_taylorInvSqrt` helpers above
 * (renamed with underscore prefix to avoid conflicts with user-defined names).
 *
 * Performance profile:
 *   ~40 GPU instructions — fast enough to call 4× per vertex for fBm.
 */
export const GLSL_SNOISE_3D = /* glsl */ `
  float snoise3(vec3 v) {
    // Simplex skew/un-skew constants
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

    // --- Find the simplex cell containing v ---
    // Skew input space to locate the cell origin in skewed coordinates
    vec3 i  = floor(v + dot(v, C.yyy));
    // Cell-local position (un-skew back to simplex space)
    vec3 x0 = v - i + dot(i, C.xxx);

    // --- Determine which simplex we're in (one of 6 in 3D) ---
    vec3 g  = step(x0.yzx, x0.xyz);
    vec3 l  = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy); // Second corner offset
    vec3 i2 = max(g.xyz, l.zxy); // Third corner offset

    // Positions of the 4 simplex corners in un-skewed space
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;

    // --- Permutation: hash the cell index into gradient indices ---
    i = _mod289v3(i);
    vec4 p = _permute(
               _permute(
                 _permute(i.z + vec4(0.0, i1.z, i2.z, 1.0))
               + i.y + vec4(0.0, i1.y, i2.y, 1.0))
             + i.x + vec4(0.0, i1.x, i2.x, 1.0));

    // --- Gradient selection ---
    float n_ = 1.0 / 7.0;
    vec3  ns = n_ * D.wyz - D.xzx;

    vec4 j  = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);

    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);

    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);

    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));

    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

    // --- Normalise gradients ---
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);

    vec4 norm = _taylorInvSqrt(
                  vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x;
    p1 *= norm.y;
    p2 *= norm.z;
    p3 *= norm.w;

    // --- Blend corner contributions ---
    // Each corner uses a radial falloff (max(0, 0.6 - |x|²)^4)
    // multiplied by the dot product of gradient and position offset.
    vec4 m = max(0.6 - vec4(
               dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;

    // Return noise in approximately [-1, 1]
    return 42.0 * dot(m * m,
             vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }
`;

// ---------------------------------------------------------------------------
// Fractal Brownian Motion (fBm) — 4 octaves
// ---------------------------------------------------------------------------

/**
 * Fractal Brownian Motion over `snoise3`.
 *
 * Layers 4 octaves of simplex noise at geometrically increasing frequencies
 * (lacunarity 2.1) and geometrically decreasing amplitudes (gain 0.45).
 * The result is a continuous, organic signal that looks "natural" because it
 * mimics how real turbulence has detail at every scale.
 *
 * Function name: `fbm3`
 * Signature: `float fbm3(vec3 p, float t)`
 *
 * @param p - Spatial coordinate (vertex position, or scaled version)
 * @param t - Time offset: adds `t * 0.3` to each octave's frequency-scaled
 *            position, causing the pattern to slowly drift over time.
 *            Pass `uTime * speedScale` for animated displacement.
 *
 * Returns ~[-1, 1] but practically in [-0.8, 0.8] due to octave averaging.
 *
 * Depends on: `snoise3` (included via GLSL_SNOISE_3D)
 */
export const GLSL_FBM_3D = /* glsl */ `
  float fbm3(vec3 p, float t) {
    float value     = 0.0;
    float amplitude = 0.5;
    float frequency = 1.0;

    // Lacunarity: each octave doubles + 10% for non-harmonic look
    // Gain: each octave contributes half the amplitude of the last
    for (int i = 0; i < 4; i++) {
      value     += amplitude * snoise3(p * frequency + t * 0.3);
      frequency *= 2.1;
      amplitude *= 0.45;
    }

    return value;
  }
`;

// ---------------------------------------------------------------------------
// Per-vertex displacement — position-based
// ---------------------------------------------------------------------------

/**
 * Per-vertex displacement computed from the vertex's position coordinates.
 *
 * This is the core of Sub-AC 2b: a single GLSL function that accepts a
 * vertex position `vec3 p` and returns a scalar displacement amount.
 *
 * The displacement is computed by:
 *   1. Scaling the vertex position to control spatial frequency of the noise
 *   2. Sampling fractal Brownian motion at that scaled position
 *   3. Returning the signed displacement value (caller scales to amplitude)
 *
 * Function name: `positionDisplacement`
 * Signature: `float positionDisplacement(vec3 vertexPos, float time)`
 *
 * @param vertexPos - The vertex's local-space position (Three.js `position`
 *                   attribute). This is the origin of the displacement sample
 *                   so that each vertex gets a unique, position-based value.
 * @param time      - Animated time driving noise evolution (seconds).
 *
 * Returns a displacement value in approximately [-0.15, 0.15] world units.
 * Scale by a `uDeformStrength` uniform to control intensity at call time.
 *
 * Depends on: `snoise3` + `fbm3`
 */
export const GLSL_POSITION_DISPLACEMENT = /* glsl */ `
  /**
   * Ambient per-vertex displacement based on vertex position coordinates.
   *
   * Each vertex receives a unique displacement magnitude derived from its
   * spatial position — vertices in different parts of the blob move
   * differently, creating an organic, amorphous silhouette.
   *
   * The noise is sampled at (vertexPos * 1.2) so the blob surface has a
   * feature scale of roughly 1/1.2 ≈ 0.83 world units — visible bumps
   * that are neither too coarse nor too fine for a 1.5-unit radius sphere.
   *
   * The 0.15 amplitude produces displacements of ±22.5% of the blob radius,
   * keeping the silhouette organically irregular without destroying its
   * spherical identity.
   */
  float positionDisplacement(vec3 vertexPos, float time) {
    // Scale vertex position to set noise spatial frequency.
    // Higher scale = more frequent bumps; 1.2 gives pleasingly organic look.
    vec3 noiseCoord = vertexPos * 1.2;

    // Sample 4-octave fBm at the vertex's scaled position.
    // Each unique vertex position yields a unique noise value,
    // producing per-vertex variation across the blob surface.
    float n = fbm3(noiseCoord, time);

    // Scale to desired displacement amplitude (±0.15 world units)
    return n * 0.15;
  }
`;

// ---------------------------------------------------------------------------
// Normal perturbation gradient
// ---------------------------------------------------------------------------

/**
 * Numerical gradient of `positionDisplacement` for normal perturbation.
 *
 * Computing the exact gradient analytically from fBm is expensive (requires
 * 3 full fBm evaluations via the chain rule). Instead we use a finite
 * difference approximation with epsilon = 0.02, which gives accurate results
 * at significantly lower cost than a full analytical derivative.
 *
 * The gradient is used to tilt the surface normal in the direction of the
 * displacement slope, so lighting correctly follows the deformed shape.
 *
 * Function name: `displacementNormalGradient`
 * Signature: `vec3 displacementNormalGradient(vec3 vertexPos, float time)`
 *
 * @param vertexPos - The vertex's local-space position
 * @param time      - Same time value passed to positionDisplacement
 *
 * Returns a gradient vector. Mix with the original normal to perturb it.
 *
 * Depends on: `snoise3` (direct simplex noise for gradient approximation)
 */
export const GLSL_DISPLACEMENT_GRADIENT = /* glsl */ `
  vec3 displacementNormalGradient(vec3 vertexPos, float time) {
    // Finite difference epsilon — small enough for accuracy, large enough
    // to avoid floating-point cancellation errors on 16-bit mediump GPUs.
    const float eps = 0.02;

    // Scale matches positionDisplacement's noiseCoord scaling
    float slowTime = time * 0.4;

    // Forward-difference approximation of d(noise)/dx, d(noise)/dy, d(noise)/dz
    // Each axis uses a single snoise3 sample (not full fbm) for performance:
    // ~6 snoise calls vs 24 for full fbm gradient — 4× faster.
    float nx = snoise3((vertexPos + vec3(eps, 0.0, 0.0)) * 1.2 + slowTime * 0.3)
             - snoise3((vertexPos - vec3(eps, 0.0, 0.0)) * 1.2 + slowTime * 0.3);
    float ny = snoise3((vertexPos + vec3(0.0, eps, 0.0)) * 1.2 + slowTime * 0.3)
             - snoise3((vertexPos - vec3(0.0, eps, 0.0)) * 1.2 + slowTime * 0.3);
    float nz = snoise3((vertexPos + vec3(0.0, 0.0, eps)) * 1.2 + slowTime * 0.3)
             - snoise3((vertexPos - vec3(0.0, 0.0, eps)) * 1.2 + slowTime * 0.3);

    return vec3(nx, ny, nz) / (2.0 * eps);
  }
`;

// ---------------------------------------------------------------------------
// Composite export — all noise GLSL for the blob vertex shader
// ---------------------------------------------------------------------------

/**
 * Full GLSL noise preamble: helpers + snoise3 + fbm3 + displacement utilities.
 *
 * Concatenate this string before the `void main()` block of any vertex shader
 * that needs position-based organic displacement.
 *
 * @example
 * ```ts
 * const vertexShader = `
 *   uniform float uTime;
 *   ${GLSL_BLOB_NOISE_PREAMBLE}
 *
 *   void main() {
 *     vec3 pos = position;
 *     float disp = positionDisplacement(pos, uTime * 0.4);
 *     pos += normal * disp;
 *     gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
 *   }
 * `;
 * ```
 */
export const GLSL_BLOB_NOISE_PREAMBLE =
  GLSL_NOISE_HELPERS +
  GLSL_SNOISE_3D +
  GLSL_FBM_3D +
  GLSL_POSITION_DISPLACEMENT +
  GLSL_DISPLACEMENT_GRADIENT;
