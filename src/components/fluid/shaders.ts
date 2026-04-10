/**
 * shaders.ts — GLSL source strings for the Navier-Stokes fluid solver.
 *
 * Pipeline (one fullscreen quad per pass, ping-pong render-to-texture):
 *   1. advectVelocity  — semi-Lagrangian advection of velocity field
 *   2. addForces       — inject external forces (user splats, autonomous drivers)
 *   3. divergence      — compute ∇·u (divergence of velocity)
 *   4. pressureSolve   — iterative Jacobi relaxation: ∇²p = ∇·u  (~30 iters)
 *   5. gradSubtract    — u' = u - ∇p  (project to divergence-free field)
 *   6. advectDye       — semi-Lagrangian advection of RGBA dye/color field
 *   7. display         — map dye to screen with palette tonemapping
 *
 * Sub-AC 1: stubs compile without errors and produce a dark base colour.
 * Full solver logic fills in Sub-AC 2+.
 */

// ─── Shared vertex shader ──────────────────────────────────────────────────────
// Used by every pass — renders a fullscreen clip-space quad.

export const VERT_SRC = /* glsl */ `#version 300 es
precision highp float;

in vec2 a_position;   // clip-space [-1, 1]
out vec2 v_uv;        // texture coords [0, 1]

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

// ─── Shared GLSL bilinear helper (inlined per shader — no cross-shader includes) ──
//
// bilerp(tex, uv, texelSize):
//   Explicit 4-tap bilinear interpolation, independent of texture filter mode.
//   Works correctly even when the sampler uses NEAREST filtering.
//
//   Method:
//     1. Map uv → sub-texel coordinate: st = uv / texelSize − 0.5
//        (−0.5 centers the grid so texel centres are at integer values)
//     2. floor(st) → lower-left texel index i; fract(st) → fractional offset f
//     3. Reconstruct UV for the 4 texel centres in the 2×2 neighbourhood
//     4. Sample all 4, bilinear-mix: lerp across x, then across y
//
//   Boundary / wrapping:
//     The sampler handles wrapping (REPEAT or CLAMP) automatically.
//     The 4-sample UVs may fall outside [0,1] — the GPU wraps them.
//
const BILERP_GLSL = /* glsl */ `
// Explicit 4-tap bilinear interpolation helper.
// tex:       any RGBA sampler
// uv:        lookup UV in [0,1]² (wraps via sampler state)
// texelSize: vec2(1/W, 1/H) — one texel in UV space
vec4 bilerp(sampler2D tex, vec2 uv, vec2 texelSize) {
  // Convert UV to sub-texel coordinate space (one unit = one texel)
  vec2 st = uv / texelSize - 0.5;
  vec2 i = floor(st);          // lower-left texel integer index
  vec2 f = fract(st);          // fractional position inside the 2×2 cell

  // Reconstruct UV for all four texel centres
  vec2 uv00 = (i + 0.5) * texelSize;            // bottom-left
  vec2 uv10 = uv00 + vec2(texelSize.x, 0.0);    // bottom-right
  vec2 uv01 = uv00 + vec2(0.0, texelSize.y);    // top-left
  vec2 uv11 = uv00 + texelSize;                 // top-right

  // Sample the four neighbours
  vec4 c00 = texture(tex, uv00);
  vec4 c10 = texture(tex, uv10);
  vec4 c01 = texture(tex, uv01);
  vec4 c11 = texture(tex, uv11);

  // Bilinear blend: first across x (horizontal), then across y (vertical)
  return mix(
    mix(c00, c10, f.x),
    mix(c01, c11, f.x),
    f.y
  );
}
`;

// ─── Pass 1: Velocity Advection ────────────────────────────────────────────────
// Semi-Lagrangian advection: trace backwards along velocity to find source.
// u_new(x) = u_old(x - dt * u_old(x))
//
// This is velocity self-advection: the velocity field is both the transport
// velocity and the field being advected — u_velocity serves both roles.
//
// Euler backward trace (single step):
//   uvBack = v_uv − velocity(v_uv) × texelSize × dt
//
// velocity units: grid-cells / simulation-step
// × texelSize  → converts to UV-space offset (fraction of texture)
// × dt         → scales by timestep (typically 0.5–1.0)

export const ADVECT_VELOCITY_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_velocity;   // current velocity field (RG = ux, uy; grid-cells/step)
uniform vec2      u_texelSize;  // 1.0 / vec2(width, height)
uniform float     u_dt;         // simulation timestep scalar
uniform float     u_rdx;        // 1.0 / dx (unused in Euler path, kept for interface compat)
uniform float     u_dissipation;// velocity dissipation ∈ (0, 1) — damps energy each step

out vec4 outColor;

${BILERP_GLSL}

void main() {
  // ── Step 1: Sample velocity at the current fragment position ────────────────
  // bilerp gives sub-texel precision even though velocity uses NEAREST filtering.
  vec2 vel = bilerp(u_velocity, v_uv, u_texelSize).xy;

  // ── Step 2: Single Euler backward trace ────────────────────────────────────
  // Where did the fluid at v_uv come FROM one timestep ago?
  //   uvBack = current_pos − velocity × (texel_in_UV_space) × dt
  //
  // vel is in grid-cells/step → multiply by texelSize to get UV-space offset
  // Negative: we trace BACKWARD (from destination → source)
  vec2 uvBack = v_uv - vel * u_texelSize * u_dt;

  // ── Step 3: Sample velocity field at source position ───────────────────────
  // For self-advection the source field IS the velocity field (u_velocity).
  // Texture REPEAT wrap ensures seamless toroidal domain at boundaries.
  vec4 advected = bilerp(u_velocity, uvBack, u_texelSize);

  // ── Step 4: Apply dissipation and output ───────────────────────────────────
  // Slight energy reduction each step keeps the field bounded over time.
  outColor = vec4(advected.xy * u_dissipation, 0.0, 1.0);
}
`;

// ─── Pass 2: Force Injection ───────────────────────────────────────────────────
// Add user splat forces and autonomous vortex-driving impulses.

export const ADD_FORCES_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_velocity;    // velocity field to modify
uniform vec2      u_splatPos;    // normalised splat centre [0,1]
uniform vec2      u_splatForce;  // force direction + magnitude
uniform float     u_splatRadius; // Gaussian splat radius
uniform float     u_enabled;     // 0.0 = no splat this frame

out vec4 outColor;

void main() {
  vec2 vel = texture(u_velocity, v_uv).rg;

  // Gaussian splat kernel
  if (u_enabled > 0.5) {
    vec2 d = v_uv - u_splatPos;
    float splat = exp(-dot(d, d) / (u_splatRadius * u_splatRadius));
    vel += u_splatForce * splat;
  }

  outColor = vec4(vel, 0.0, 1.0);
}
`;

// ─── Pass 2b: Time-Varying Body Force Field ────────────────────────────────────
//
// Injects a divergence-free, time-varying body force that is a weighted blend
// of two independently divergence-free force sources:
//
//   1. SINUSOIDAL STREAM FUNCTION (Sub-AC 2b-i):
//      Analytically divergence-free by construction (curl of ψ(x,y,t)).
//      Four sinusoidal modes produce Jupiter-like banding + Great Red Spot.
//
//   2. PERLIN NOISE CURL FIELD (Sub-AC 2b-ii):
//      Takes curl of a 3D value noise field n(x, y, time), computed via
//      central finite differences.  Curl of any scalar field is exactly
//      divergence-free: f = (∂n/∂y, −∂n/∂x).
//      The noise evolves slowly in time (u_time × 0.07) producing organic,
//      large-scale vortical structure that complements the sinusoidal modes.
//
//   Blend: f = mix(sineForce, noiseForce, u_noiseMix) × u_forceScale
//
//   u_noiseMix = 0.0 → pure sinusoidal (crisp Jupiter bands)
//   u_noiseMix = 0.5 → equal blend (gas-cloud / lava-lamp aesthetic)
//   u_noiseMix = 1.0 → pure noise curl (organic / atmospheric swirl)
//
// Uniforms:
//   u_time       — elapsed seconds
//   u_forceScale — overall amplitude multiplier
//   u_forceFreq  — sinusoidal spatial frequency base (radians / UV unit)
//   u_noiseMix   — blend weight [0,1]: 0=sine only, 1=noise only

export const BODY_FORCE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_velocity;   // velocity field to accumulate force into
uniform float     u_time;       // elapsed seconds
uniform float     u_forceScale; // overall amplitude multiplier
uniform float     u_forceFreq;  // sinusoidal spatial frequency base (radians / UV unit)
uniform float     u_noiseMix;   // blend: 0 = pure sine, 1 = pure noise curl

out vec4 outColor;

// ── 3D Value Noise (Perlin-style, hash + quintic interpolation) ────────────────
//
// hash13: Maps a 3D float coordinate to a pseudo-random scalar in [0, 1].
// Uses an iterated multiply-and-fract scheme — avoids integer ops for
// maximum portability across GLSL ES 3.00 implementations.
//
// Based on the "Hash without Sine" technique by Dave Hoskins (shadertoy.com).
float hash13(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

// valueNoise3: Smooth 3D value noise via trilinear interpolation of hashed
// corner values with quintic fade (C2 continuous, Perlin 2002).
//
// Quintic fade: f(t) = 6t^5 − 15t^4 + 10t^3
//   → zero first and second derivative at t=0 and t=1
//   → no visible grid artifacts or Mach-band seams at cell boundaries
//
// Returns value in [−1, +1] (re-centred from raw [0,1] hash outputs).
float valueNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  // Quintic interpolant (C2)
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

  // Hash all 8 unit-cell corners
  float v000 = hash13(i);
  float v100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float v010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float v110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float v001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float v101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float v011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float v111 = hash13(i + vec3(1.0, 1.0, 1.0));

  // Trilinear interpolation using quintic weights
  float n = mix(
    mix(mix(v000, v100, u.x), mix(v010, v110, u.x), u.y),
    mix(mix(v001, v101, u.x), mix(v011, v111, u.x), u.y),
    u.z
  );
  return n * 2.0 - 1.0;  // remap [0,1] → [−1,+1]
}

// ── Noise Curl Force ───────────────────────────────────────────────────────────
//
// Computes the curl of a 3D scalar noise field n(x, y, t) at position pos
// using central finite differences in x and y.
//
// Curl in 2D of scalar potential n(x,y):
//   f = (∂n/∂y, −∂n/∂x)
//
// This is *exactly* divergence-free by the identity div(curl·ψ) = 0,
// so no pressure correction is needed for this force term.
//
// Spatial scale (Sub-AC 2b-iii-C calibration):
//   NOISE_SPATIAL_SCALE = 4.5 → one noise cell ≈ 1/4.5 ≈ 0.222 UV wide.
//   This places noise-curl vortices at ~0.22 UV diameter — slightly larger than
//   the GRS reference (0.175 UV) to create a multi-scale hierarchy:
//     Forcing sites:  0.075–0.100 UV radius → GRS-scale roll-up
//     Noise curl:     0.22 UV cell width   → secondary cloud-band eddies
//     Stream modes:   0.33–1.00 UV period  → large-scale banding
//
//   Previous value 2.6 produced ~0.38 UV cells — 2× too large, causing
//   noise-driven vortices to merge with adjacent band vortices.
//
// Temporal scale:
//   NOISE_TIME_SCALE = 0.07 → the noise field drifts ~1 full feature width
//   in ~14 seconds; slow enough for hypnotic drift, fast enough to stay alive.
//
// Finite difference step:
//   EPS = 0.012 in noise coordinate space.  Small relative to the noise
//   feature size (~1.0 unit) but large enough to avoid fp precision loss.
//
// FBM octaves: two octaves of noise (1× + 0.5× amplitude at 2× frequency)
// add fine-scale detail to the large-scale curl field, producing nested
// eddies reminiscent of Jupiter's cloud systems and lava-lamp streaks.

const float NOISE_SPATIAL_SCALE = 4.5;
const float NOISE_TIME_SCALE    = 0.07;
const float NOISE_EPS           = 0.012;

// fbmNoise3: Two-octave fractional Brownian motion for richer curl texture.
float fbmNoise3(vec3 p) {
  float v  = valueNoise3(p);
  float v2 = valueNoise3(p * 2.0 + vec3(31.41, 59.26, 17.73)) * 0.5;
  return (v + v2) / 1.5;  // normalise sum back to approximately [−1,+1]
}

vec2 noiseCurlForce(vec2 pos, float t) {
  // Map UV position + time into 3D noise coordinate space.
  // The slight x-axis warp (+ 0.13 * t) breaks the isotropy of the curl
  // field and introduces a slow large-scale drift — analogous to the
  // differential rotation of Jupiter's atmospheric bands.
  vec3 p = vec3(pos * NOISE_SPATIAL_SCALE + vec2(0.13 * t * NOISE_TIME_SCALE, 0.0),
                t * NOISE_TIME_SCALE);

  // Central finite differences for ∂n/∂x and ∂n/∂y in noise space.
  // The offset is applied in noise coordinates (not UV), so it is
  // resolution-independent and produces consistent feature sizes.
  float ny_p = fbmNoise3(p + vec3(0.0, NOISE_EPS, 0.0));
  float ny_m = fbmNoise3(p - vec3(0.0, NOISE_EPS, 0.0));
  float nx_p = fbmNoise3(p + vec3(NOISE_EPS, 0.0, 0.0));
  float nx_m = fbmNoise3(p - vec3(NOISE_EPS, 0.0, 0.0));

  float dndx = (nx_p - nx_m) / (2.0 * NOISE_EPS);
  float dndy = (ny_p - ny_m) / (2.0 * NOISE_EPS);

  // Curl: (∂n/∂y, −∂n/∂x) — divergence-free by construction.
  return vec2(dndy, -dndx);
}

// ── Stream-function body force (sinusoidal modes) ──────────────────────────────
//
// Each mode is defined by:
//   kx, ky  — spatial wavenumbers (multiples of uForceFreq)
//   omega   — temporal angular frequency (radians/second)
//   phiX, phiY — constant phase offsets (break spatial symmetry)
//   amp     — relative amplitude
//
// Force pair for one mode (stream function = amp * sin(argX) * sin(argY)):
//   u_mode =  amp * ky * sin(argX) * cos(argY)
//   v_mode = -amp * kx * cos(argX) * sin(argY)

vec2 streamForce(vec2 pos, float freq, float t) {
  float px = pos.x * freq;
  float py = pos.y * freq;
  vec2 force = vec2(0.0);

  // ── Mode 0: Planetary banding (large horizontal shear, very slow drift) ────
  {
    float argX = 0.4 * px + 0.07 * t + 0.00;
    float argY = 1.0 * py + 0.07 * t + 1.20;
    force += 0.35 * vec2( 1.0 * sin(argX) * cos(argY),
                         -0.4 * cos(argX) * sin(argY));
  }

  // ── Mode 1: Great Red Spot core (slow counter-clockwise vortex) ────────────
  {
    float argX = 1.0 * px + 0.11 * t + 0.70;
    float argY = 1.0 * py + 0.11 * t + 2.40;
    force += 0.30 * vec2( 1.0 * sin(argX) * cos(argY),
                         -1.0 * cos(argX) * sin(argY));
  }

  // ── Mode 2: Secondary eddies (mid-scale cells, 90° out of phase) ───────────
  {
    float argX = 2.0 * px + 0.19 * t + 1.57;
    float argY = 2.0 * py + 0.19 * t + 3.14;
    force += 0.22 * vec2( 2.0 * sin(argX) * cos(argY),
                         -2.0 * cos(argX) * sin(argY));
  }

  // ── Mode 3: Fine lava-lamp texture (asymmetric wavenumber, diagonal streaks)
  {
    float argX = 3.0 * px + 0.13 * t + 4.71;
    float argY = 1.0 * py + 0.13 * t + 0.55;
    force += 0.13 * vec2( 1.0 * sin(argX) * cos(argY),
                         -3.0 * cos(argX) * sin(argY));
  }

  return force;
}

void main() {
  vec2 vel = texture(u_velocity, v_uv).rg;

  // ── Compute both force components ──────────────────────────────────────────
  vec2 sine  = streamForce(v_uv, u_forceFreq, u_time);
  vec2 noise = noiseCurlForce(v_uv, u_time);

  // ── Weighted blend (Sub-AC 2b-ii) ──────────────────────────────────────────
  // u_noiseMix = 0 → pure sinusoidal; 1 → pure noise curl; 0.5 → equal blend.
  // Both components are divergence-free, so the mix is also divergence-free.
  vec2 f = mix(sine, noise, u_noiseMix) * u_forceScale;

  outColor = vec4(vel + f, 0.0, 1.0);
}
`;

// ─── Pass 2b-iii-A/B: Forcing Injection Sites ─────────────────────────────────
//
// Sub-AC 2b-iii-A: 6 screen-region anchor points inject velocity impulses at
// specific UV positions, creating persistent localised stirring in atmospheric zones.
//
// Sub-AC 2b-iii-B: Per-site calibration — each site has:
//   • u_anchorAmp[6]   — individual peak amplitude (relative to global scale)
//   • u_anchorFreq[6]  — oscillation frequency in rad/s (site pulsation rate)
//   • u_anchorPhase[6] — initial phase offset (radians, desynchronise sites)
//   • u_time           — elapsed seconds (drives time-varying modulation)
//
// Amplitude modulation per site:
//   amp_i(t) = u_anchorAmp[i] × (0.70 + 0.30 × sin(u_anchorFreq[i]×t + u_anchorPhase[i]))
//   → range [0.40, 1.00] × amp — force never drops to zero (persistent stirring)
//
// Angular wobble per site:
//   wobble(t) = 0.18 × sin(u_anchorFreq[i]×t×0.618 + u_anchorPhase[i] + π/2)
//   → ±0.18 rad (≈ ±10°) directional drift — seeds differential vorticity
//   → 0.618 ≈ 1/φ (golden ratio) avoids harmonic resonance with amplitude pulsation
//   → Forces stay mostly zonal (east-west), consistent with Jupiter belt physics
//
// Zone layout (UV coordinates, origin bottom-left):
//   0. North polar cap       (0.50, 0.88)  westward (polar vortex)
//   1. North temperate jet   (0.22, 0.73)  eastward (jet stream)
//   2. North subtropical     (0.74, 0.61)  westward (Hadley return flow)
//   3. Equatorial zone       (0.45, 0.50)  strong eastward (superrotation)
//   4. South subtropical     (0.64, 0.37)  westward (mirrors zone 2)
//   5. South temperate/polar (0.32, 0.15)  eastward (south polar jet)
//
// Configurable uniforms:
//   u_anchorPos[6]   — UV-space centre of each injection site
//   u_anchorForce[6] — base force direction × magnitude (grid-cells/step)
//   u_anchorRadius   — shared Gaussian falloff radius (UV units)
//   u_anchorScale    — global amplitude multiplier (tune relative to bodyForce)

export const ANCHOR_SITES_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_velocity;     // velocity field to accumulate impulses into

// ── 6 configurable anchor points ──────────────────────────────────────────────
uniform vec2  u_anchorPos[6];     // UV centre of each injection site [0,1]²
uniform vec2  u_anchorForce[6];   // base force direction × peak magnitude

// ── Gaussian radius for all anchor sites ────────────────────────────────────
// Shared radius — 0.13 UV creates broad "band" coverage, partial overlap between
// adjacent sites produces the smooth Jovian banding effect.
uniform float u_anchorRadius;     // shared Gaussian falloff radius (UV units)
uniform float u_anchorScale;      // global amplitude multiplier

// ── Sub-AC 2b-iii-B: Per-site time-varying calibration ────────────────────────
uniform float u_time;             // elapsed seconds — drives amplitude pulsation
uniform float u_anchorAmp[6];     // per-site amplitude multiplier (relative scale)
uniform float u_anchorFreq[6];    // per-site oscillation frequency (rad/s)
                                  // Slow periods: 55–120 s → Jupiter belt dynamics
uniform float u_anchorPhase[6];   // per-site phase offset (radians)
                                  // Distributed to prevent simultaneous amplitude peaks

out vec4 outColor;

void main() {
  vec2 vel = texture(u_velocity, v_uv).rg;

  // ── Accumulate time-varying Gaussian impulse from each anchor site ─────────
  //
  // Each site's contribution:
  //   1. Gaussian spatial falloff: exp(-|d|² / R²)  — R now per-site (Sub-AC 2b-iii-C)
  //   2. Amplitude pulsation: 0.70 + 0.30 × sin(freq×t + phase)
  //      → range [0.40, 1.00] of peak amp; force never goes to zero
  //   3. Angular wobble: ±0.18 rad directional drift at 0.618× pulsation rate
  //      → seeds differential vorticity between adjacent bands

  for (int i = 0; i < 6; i++) {
    vec2  d    = v_uv - u_anchorPos[i];
    float falloff = exp(-dot(d, d) / (u_anchorRadius * u_anchorRadius));

    // ── Per-site amplitude pulsation ────────────────────────────────────────
    // phase_i drives both amplitude and angular wobble (at different rates).
    float phase_i = u_anchorFreq[i] * u_time + u_anchorPhase[i];
    float amp_i   = u_anchorAmp[i] * (0.70 + 0.30 * sin(phase_i));

    // ── Small angular wobble (±0.18 rad ≈ ±10°) ─────────────────────────────
    // 0.618 (≈ 1/φ) makes wobble frequency irrational relative to amplitude,
    // preventing synchronisation and producing quasi-random vortex seeding.
    // π/2 offset (1.5708) keeps wobble phase-shifted from amplitude peak —
    // maximum wobble occurs at mid-amplitude, mimicking natural instability.
    float wobble  = 0.18 * sin(phase_i * 0.618 + 1.5708);
    float cosW    = cos(wobble);
    float sinW    = sin(wobble);

    // Rotate the base force vector by the wobble angle
    vec2 baseF    = u_anchorForce[i];
    vec2 rotForce = vec2(baseF.x * cosW - baseF.y * sinW,
                         baseF.x * sinW + baseF.y * cosW);

    vel += rotForce * (falloff * u_anchorScale * amp_i);
  }

  outColor = vec4(vel, 0.0, 1.0);
}
`;

// ─── Pass 3: Divergence ────────────────────────────────────────────────────────
//
// Computes the discrete divergence of the velocity field u = (u_x, u_y):
//
//   ∇·u = ∂u_x/∂x + ∂u_y/∂y
//
// Discrete central-difference approximation (5-point stencil, Δx = Δy = 1):
//
//   ∇·u[i,j] = (u_x[i+1,j] − u_x[i−1,j] + u_y[i,j+1] − u_y[i,j−1]) / (2Δx)
//             = u_halfRdx × ((u_x_right − u_x_left) + (u_y_top − u_y_bottom))
//
// Boundary conditions (Neumann, zero-flux):
//   At domain edges, out-of-bounds neighbors are clamped to the current texel.
//   This makes ∇·u = 0 at walls, consistent with the no-penetration boundary
//   condition used by the pressure solve and gradient subtraction stages.
//
// Output: R channel = scalar divergence (GBA always 0).
//   Positive divergence → local expansion (source).
//   Negative divergence → local compression (sink).
//   The Jacobi pressure solve reads this as RHS: ∇²p = ∇·u.
//
// Uniform   u_halfRdx = 0.5 / Δx (= 0.5 for unit grid, scaled by physical dx).

export const DIVERGENCE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_velocity;  // velocity field: RG = (u_x, u_y) in grid-cells/step
uniform vec2      u_texelSize; // (1/width, 1/height) — one texel in UV space
uniform float     u_halfRdx;  // 0.5 / Δx — central-difference scale factor

out vec4 outColor;

void main() {
  // ── 5-point stencil neighbours (clamped at domain boundary) ──────────────
  // Clamp UVs to [0,1] so boundary texels read their own value for out-of-
  // bounds neighbours — this enforces Neumann (zero-flux) boundary conditions:
  // the normal velocity component at each wall is treated as zero, giving
  // ∇·u = 0 there, which is consistent with the no-penetration constraint.

  vec2 uvL = clamp(v_uv - vec2(u_texelSize.x, 0.0), vec2(0.0), vec2(1.0));
  vec2 uvR = clamp(v_uv + vec2(u_texelSize.x, 0.0), vec2(0.0), vec2(1.0));
  vec2 uvB = clamp(v_uv - vec2(0.0, u_texelSize.y), vec2(0.0), vec2(1.0));
  vec2 uvT = clamp(v_uv + vec2(0.0, u_texelSize.y), vec2(0.0), vec2(1.0));

  // Sample x-component of velocity from left/right neighbours → ∂u_x/∂x
  float uL = texture(u_velocity, uvL).r;
  float uR = texture(u_velocity, uvR).r;

  // Sample y-component of velocity from bottom/top neighbours → ∂u_y/∂y
  float vB = texture(u_velocity, uvB).g;
  float vT = texture(u_velocity, uvT).g;

  // ── Discrete divergence ∂u_x/∂x + ∂u_y/∂y ───────────────────────────────
  // u_halfRdx = 0.5/Δx encodes the central-difference denominator (2Δx).
  // For unit grid (Δx = 1): u_halfRdx = 0.5, so div = (uR-uL + vT-vB) * 0.5.
  float div = u_halfRdx * ((uR - uL) + (vT - vB));

  // Write scalar divergence to R channel; GBA unused (0).
  // This texture is read as u_divergence by the Jacobi pressure pass (Pass 4)
  // to solve the Poisson equation ∇²p = ∇·u.
  outColor = vec4(div, 0.0, 0.0, 1.0);
}
`;

// ─── Pass 4: Pressure Jacobi Iteration ────────────────────────────────────────
// Solve ∇²p = ∇·u via iterative Jacobi relaxation.
// p[i,j] = (p[i-1,j] + p[i+1,j] + p[i,j-1] + p[i,j+1] - alpha*b[i,j]) / beta

export const PRESSURE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_pressure;   // pressure from previous iteration
uniform sampler2D u_divergence; // divergence field (RHS)
uniform vec2      u_texelSize;
uniform float     u_alpha;      // -dx*dx
uniform float     u_rBeta;      // 1.0 / (4.0) = 0.25 for uniform grid

out vec4 outColor;

void main() {
  float pL = texture(u_pressure, v_uv - vec2(u_texelSize.x, 0.0)).r;
  float pR = texture(u_pressure, v_uv + vec2(u_texelSize.x, 0.0)).r;
  float pB = texture(u_pressure, v_uv - vec2(0.0, u_texelSize.y)).r;
  float pT = texture(u_pressure, v_uv + vec2(0.0, u_texelSize.y)).r;
  float bC = texture(u_divergence, v_uv).r;

  float p = (pL + pR + pB + pT + u_alpha * bC) * u_rBeta;
  outColor = vec4(p, 0.0, 0.0, 1.0);
}
`;

// ─── Pass 5: Gradient Subtraction ─────────────────────────────────────────────
// u = u - ∇p  →  makes velocity divergence-free (incompressible projection)

export const GRAD_SUBTRACT_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_velocity;
uniform sampler2D u_pressure;
uniform vec2      u_texelSize;
uniform float     u_halfRdx;   // 0.5 / dx

out vec4 outColor;

void main() {
  float pL = texture(u_pressure, v_uv - vec2(u_texelSize.x, 0.0)).r;
  float pR = texture(u_pressure, v_uv + vec2(u_texelSize.x, 0.0)).r;
  float pB = texture(u_pressure, v_uv - vec2(0.0, u_texelSize.y)).r;
  float pT = texture(u_pressure, v_uv + vec2(0.0, u_texelSize.y)).r;

  vec2 vel = texture(u_velocity, v_uv).rg;
  vel -= u_halfRdx * vec2(pR - pL, pT - pB);

  outColor = vec4(vel, 0.0, 1.0);
}
`;

// ─── Pass 5b: Single-point Dye Injection ─────────────────────────────────────
//
// Sub-AC 3b: Dense cloud-blob dye injection for user pointer interaction.
// Injects a Gaussian-shaped blob of color at a single UV point.
//
// Design for "cloud-like blobs" vs "thin transparent streaks":
//   - Gaussian falloff (not Dirac) → soft-edged blobs, not points
//   - High u_strength (0.7–0.9) → saturated dense core
//   - Large u_radius (0.05–0.10 UV) → wide blobs covering significant domain
//   - mix() semantics: center becomes injection color; edges blend smoothly
//
// Uniforms:
//   u_dye      — current dye field (RGBA32F ping-pong read)
//   u_center   — injection center in UV [0,1]²
//   u_color    — injection RGB color [0,1]
//   u_radius   — Gaussian radius in UV units (0.05 = tight, 0.12 = very wide)
//   u_strength — blend weight at center [0,1] (0.8 = dense, 0.3 = light wash)

export const DYE_INJECT_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_dye;
uniform vec2  u_center;
uniform vec3  u_color;
uniform float u_radius;
uniform float u_strength;

out vec4 outColor;

void main() {
  vec4 dye = texture(u_dye, v_uv);

  // Gaussian falloff — soft-edged cloud blob (no hard cutoff)
  vec2 d = v_uv - u_center;
  float falloff = exp(-dot(d, d) / (u_radius * u_radius));

  // Soft-stamp: centre becomes injection color; edges blend smoothly into existing dye.
  // clamp ensures we never overshoot [0,1] even at integer accumulation boundaries.
  float w = clamp(falloff * u_strength, 0.0, 1.0);
  dye.rgb = mix(dye.rgb, u_color, w);

  outColor = dye;
}
`;

// ─── Pass 5c: Multi-point Auto-Band Dye Injection ────────────────────────────
//
// Sub-AC 3b: Batch-inject dye at 6 atmospheric-zone anchor points each frame.
//
// Maintains continuous dense blobs at persistent anchor locations, recreating
// the Jovian band structure with alternating warm (zone) and cool (belt) colors.
// Runs as a single draw call (loop in shader) — cheaper than 6 separate passes.
//
// Colors tuned to hit Jovian palette ranges via luma mapping:
//   Warm zones (luma ≈ 0.60): ochre → cream in Jovian palette
//   Cool belts (luma ≈ 0.12): near-black mahogany in Jovian palette
//   GRS storm  (luma ≈ 0.45): warm amber in Jovian palette
//
// What makes blobs, not streaks:
//   u_radius   = 0.10 UV → each blob covers ~10% of domain (atmospheric band width)
//   u_strength = 0.45    → allows color mixing between adjacent bands
//   Injected every frame → replenishes dye carried away by advection
//
// Uniforms:
//   u_dye        — current dye field (RGBA32F ping-pong read)
//   u_centers[6] — injection site UV coordinates [0,1]²
//   u_colors[6]  — injection RGB color per site [0,1]
//   u_radius     — shared Gaussian radius (UV units) for all sites
//   u_strength   — shared blend weight for all sites

export const DYE_BAND_INJECT_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_dye;
uniform vec2  u_centers[6];
uniform vec3  u_colors[6];
uniform float u_radius;
uniform float u_strength;

out vec4 outColor;

void main() {
  vec4 dye = texture(u_dye, v_uv);
  float rSq = u_radius * u_radius;

  // Accumulate Gaussian blend from all 6 injection sites in a single pass.
  // Each site soft-stamps its color; adjacent blobs naturally blend at boundaries,
  // creating the Jovian banding effect — warm and cool zones merging at edges.
  for (int i = 0; i < 6; i++) {
    vec2 d = v_uv - u_centers[i];
    float falloff = exp(-dot(d, d) / rSq);
    float w = clamp(falloff * u_strength, 0.0, 1.0);
    dye.rgb = mix(dye.rgb, u_colors[i], w);
  }

  outColor = dye;
}
`;

// ─── Pass 6: Dye Advection ────────────────────────────────────────────────────
// Advect RGBA dye along the (now divergence-free) velocity field.
//
// Same Euler backward trace as velocity advection, but here:
//   u_dye      = dye field (RGBA colour being transported)
//   u_velocity = velocity field (provides the flow direction)
//
// Both textures use REPEAT wrap for toroidal continuity.

export const ADVECT_DYE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_dye;         // dye RGBA field — passive tracer colour
uniform sampler2D u_velocity;    // divergence-free velocity (RG = ux, uy)
uniform vec2      u_texelSize;   // 1.0 / vec2(width, height)
uniform float     u_dt;          // timestep scalar
uniform float     u_dissipation; // dye fade multiplier ∈ (0,1)

out vec4 outColor;

${BILERP_GLSL}

void main() {
  // ── Step 1: Read velocity at current fragment (for backward trace) ──────────
  // Velocity field is divergence-free after the projection stage.
  // bilerp gives sub-texel accuracy; vel is in grid-cells/step.
  vec2 vel = bilerp(u_velocity, v_uv, u_texelSize).xy;

  // ── Step 2: Single Euler backward trace ────────────────────────────────────
  // Find where the dye at this position originated one timestep ago.
  vec2 uvBack = v_uv - vel * u_texelSize * u_dt;

  // ── Step 3: Sample dye at traced-back position ──────────────────────────────
  // Explicit bilerp for consistent sub-texel smoothness.
  // REPEAT wrap handles toroidal domain boundaries seamlessly.
  vec4 dye = bilerp(u_dye, uvBack, u_texelSize);

  // ── Step 4: Dissipation + output ───────────────────────────────────────────
  // Slight fade keeps dye from accumulating to saturated white over time.
  outColor = dye * u_dissipation;
}
`;

// ─── Pass 2b: Vorticity (Curl) Computation ────────────────────────────────────
// ω = ∂vy/∂x − ∂vx/∂y   (z-component of curl in 2D)
// Sub-AC 3a: curl field feeds into vorticity confinement in the next pass.

export const VORTICITY_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_velocity;
uniform vec2      u_texelSize;

out vec4 outColor;

void main() {
  // Central differences on both partial derivatives
  float dvyDx = 0.5 * (
    texture(u_velocity, v_uv + vec2(u_texelSize.x, 0.0)).y -
    texture(u_velocity, v_uv - vec2(u_texelSize.x, 0.0)).y
  );
  float dvxDy = 0.5 * (
    texture(u_velocity, v_uv + vec2(0.0, u_texelSize.y)).x -
    texture(u_velocity, v_uv - vec2(0.0, u_texelSize.y)).x
  );
  float curl = dvyDx - dvxDy;
  outColor = vec4(curl, 0.0, 0.0, 1.0);
}
`;

// ─── Pass 2c: Vorticity Confinement ───────────────────────────────────────────
// Adds a curl-perpendicular force proportional to |∇ω| to amplify existing spin.
//
// Sub-AC 3a rationale: "thick gas retains momentum" — vorticity confinement
// counteracts the numerical viscosity introduced by the semi-Lagrangian advection
// scheme, allowing large-scale eddies (Jupiter Great Red Spot, lava-lamp blobs)
// to persist for many seconds without external input.
//
// Force: f = ε · ω · (N.y, −N.x)   where N = ∇|ω| / |∇|ω||
//
// u_epsilon = confinement strength.
// Sub-AC 3a target: 0.5 (moderate; keeps vortex alive without over-energizing)
//
// References:
//   Fedkiw, Stam & Jensen, "Visual Simulation of Smoke" (SIGGRAPH 2001)
//   Equation 5: the vorticity-confinement force term.

export const CONFINEMENT_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_velocity;
uniform sampler2D u_curl;       // vorticity scalar from previous pass
uniform vec2      u_texelSize;
uniform float     u_epsilon;    // confinement strength (Sub-AC 3a: 0.5)
uniform float     u_dt;         // timestep for force integration

out vec4 outColor;

void main() {
  // ── Gradient of |ω| (magnitude of vorticity) ────────────────────────────────
  float cL = abs(texture(u_curl, v_uv - vec2(u_texelSize.x, 0.0)).r);
  float cR = abs(texture(u_curl, v_uv + vec2(u_texelSize.x, 0.0)).r);
  float cB = abs(texture(u_curl, v_uv - vec2(0.0, u_texelSize.y)).r);
  float cT = abs(texture(u_curl, v_uv + vec2(0.0, u_texelSize.y)).r);

  // ∇|ω| — central difference, direction of increasing vorticity magnitude
  vec2 N = vec2(cT - cB, cR - cL);
  float Nlen = length(N);
  // Safe normalise — avoid zero-division at homogeneous regions
  N = (Nlen > 1.0e-5) ? N / Nlen : vec2(0.0);

  // ── Local signed vorticity ────────────────────────────────────────────────────
  float omega = texture(u_curl, v_uv).r;

  // ── Confinement force: perpendicular to N, scaled by ω ───────────────────────
  // In 2D: ẑ × N = (N.y, −N.x)
  // Positive ω (CCW) → force points inward → tightens vortex
  vec2 force = u_epsilon * omega * vec2(N.y, -N.x);

  // ── Apply force to velocity ───────────────────────────────────────────────────
  vec2 vel = texture(u_velocity, v_uv).rg;
  vel += force * u_dt;

  outColor = vec4(vel, 0.0, 1.0);
}
`;

// ─── Pass 2.5: Velocity Viscous Diffusion ─────────────────────────────────────
// Solves the implicit diffusion equation for viscosity: (I − ν·dt·∇²)u_new = u_old
// via iterative Jacobi relaxation on the velocity field (both ux and uy components).
//
// Physics: viscous diffusion smooths velocity gradients proportional to kinematic
// viscosity ν.  For Jupiter/lava-lamp (nearly inviscid thick gas, ν ≈ 0), diffusion
// is a no-op.  For moderate ν (0.0001–0.001) it suppresses grid-scale noise while
// preserving large-scale rotating structures.
//
// Derived from the discrete Poisson equation for implicit diffusion:
//   u[i,j] − ν·dt·(u[i+1,j]+u[i−1,j]+u[i,j+1]+u[i,j−1]−4·u[i,j]) / dx² = u_old[i,j]
//
// Rearranging with dx=1 (unit grid), α = 1/(ν·dt), β = 4+α:
//   u_{k+1}[i,j] = (Σneighbors_k  +  α · u_source[i,j]) / β
//
// where:
//   u_source   = fixed pre-diffusion velocity (RHS, written once before loop)
//   u_velocity = current Jacobi iterate x_k (ping-pong read buffer, updates each step)
//   α = 1/(ν·dt)    — large α = low viscosity (barely changes field)
//   u_rBeta = 1/(4+α) — precomputed reciprocal (avoids per-fragment division)
//
// Convergence characteristics:
//   ·  20 iterations gives < 1% error for typical simulation viscosity ranges.
//   ·  Higher ν → faster convergence (fewer iterations needed).
//   ·  At ν = 0 → skip stage entirely (α → ∞, each iteration is identity).
//
// Boundary: REPEAT wrap → toroidal domain, consistent with all other solver passes.
//
// References:
//   Jos Stam, "Stable Fluids" (1999) — Section 4: The Diffusion Step
//   GPU Gems Ch.38 — Fast Fluid Dynamics Simulation on the GPU

export const DIFFUSE_VELOCITY_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;

// ── Inputs ───────────────────────────────────────────────────────────────────
uniform sampler2D u_velocity;   // current Jacobi iterate x_k (ping-pong read buffer)
uniform sampler2D u_source;     // fixed RHS: pre-diffusion velocity x_0 (constant)
uniform vec2      u_texelSize;  // vec2(1/simWidth, 1/simHeight) — one texel in UV space

// ── Configurable viscosity parameters ───────────────────────────────────────
// Both are precomputed on the CPU and passed as uniforms to avoid per-fragment division.
uniform float     u_alpha;      // α = 1.0 / (viscosity × dt)  — higher = less diffusion
uniform float     u_rBeta;      // 1.0 / (4.0 + α)             — Jacobi normalization

out vec4 outColor;

void main() {
  // ── 5-point stencil: sample 4 cardinal neighbors from the current iterate x_k ──
  // These update each Jacobi step (from the ping-pong read buffer).
  // REPEAT wrap handles toroidal boundaries automatically.
  vec2 xL = texture(u_velocity, v_uv - vec2(u_texelSize.x, 0.0)).rg;   // left
  vec2 xR = texture(u_velocity, v_uv + vec2(u_texelSize.x, 0.0)).rg;   // right
  vec2 xB = texture(u_velocity, v_uv - vec2(0.0, u_texelSize.y)).rg;   // bottom
  vec2 xT = texture(u_velocity, v_uv + vec2(0.0, u_texelSize.y)).rg;   // top

  // ── Fixed source term: pre-diffusion velocity u_old (constant across iterations) ──
  // Written once to a scratch buffer before the Jacobi loop and never modified.
  vec2 x0 = texture(u_source, v_uv).rg;

  // ── Jacobi update: x_{k+1} = (Σneighbors + α·x_source) · (1/(4+α)) ─────────
  //
  // Isolate x[i,j] in the implicit diffusion PDE (see header comment):
  //   x_new = (Σneighbors_k + α·x_source) * rBeta
  //
  // Both RG channels (ux, uy) diffuse identically — viscosity is isotropic.
  vec2 result = (xL + xR + xB + xT + u_alpha * x0) * u_rBeta;

  // ── Output: updated velocity iterate (RG = ux, uy; BA unused by solver) ──────
  outColor = vec4(result, 0.0, 1.0);
}
`;

// ─── Pass 7: Display / Palette Rendering ──────────────────────────────────────
// Maps dye field luminance through one of 3 palettes redesigned for fluid flow.
//
// Sub-AC 3a: Palettes redesigned for visual target aesthetics:
//   0 "Jovian"  — Jupiter Great Red Spot: mahogany → ochre → cream → amber
//   1 "Magma"   — Lava lamp: indigo-black → electric magenta → amber → cream
//   2 "CloudAtlas" — Earth orbit / gas nebula: void → midnight → cerulean → white
//
// Velocity shimmer: high-speed regions get a subtle brightness boost so
// the flow structure remains visible even in areas with little dye.
//
// Palette accent colours (matched in paletteStore.ts):
//   0 → warm cream: rgb(244, 220, 160) #F4DC9F
//   1 → amber gold: rgb(245, 185,  50) #F5B932
//   2 → cerulean:   rgb(120, 190, 240) #78BEF0

export const DISPLAY_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_dye;
uniform sampler2D u_velocity;   // for velocity shimmer
uniform int       u_palette;    // 0=Jovian, 1=Magma, 2=CloudAtlas
uniform float     u_time;       // seconds (unused, kept for API compat)

out vec4 outColor;

// ── Palette 0: Jovian ─────────────────────────────────────────────────────────
// Jupiter Great Red Spot + atmospheric bands.
// void-mahogany → deep rust-brown → warm ochre → cream-tan → ivory → amber
vec3 palette_jovian(float t) {
  t = clamp(t, 0.0, 1.0);
  if (t < 0.18) {
    return mix(vec3(0.040, 0.012, 0.005), vec3(0.170, 0.065, 0.022), (t/0.18)*(t/0.18));
  } else if (t < 0.42) {
    float s = (t-0.18)/0.24; return mix(vec3(0.170,0.065,0.022), vec3(0.560,0.340,0.110), s*s);
  } else if (t < 0.66) {
    float s = (t-0.42)/0.24; return mix(vec3(0.560,0.340,0.110), vec3(0.910,0.820,0.620), s);
  } else if (t < 0.84) {
    float s = (t-0.66)/0.18; return mix(vec3(0.910,0.820,0.620), vec3(0.970,0.940,0.880), s);
  } else {
    float s = (t-0.84)/0.16; return mix(vec3(0.970,0.940,0.880), vec3(0.900,0.580,0.160), s*s*s);
  }
}

// ── Palette 1: Magma ──────────────────────────────────────────────────────────
// Lava lamp / molten rock.
// void-black → deep indigo-plum → vivid magenta → hot amber → cream → coral
vec3 palette_magma(float t) {
  t = clamp(t, 0.0, 1.0);
  if (t < 0.20) {
    float s = t/0.20; return mix(vec3(0.020,0.005,0.035), vec3(0.140,0.030,0.220), s*s);
  } else if (t < 0.44) {
    float s = (t-0.20)/0.24; return mix(vec3(0.140,0.030,0.220), vec3(0.760,0.080,0.500), s*s);
  } else if (t < 0.68) {
    float s = (t-0.44)/0.24; return mix(vec3(0.760,0.080,0.500), vec3(0.960,0.700,0.140), s);
  } else if (t < 0.86) {
    float s = (t-0.68)/0.18; return mix(vec3(0.960,0.700,0.140), vec3(0.985,0.955,0.870), s);
  } else {
    float s = (t-0.86)/0.14; return mix(vec3(0.985,0.955,0.870), vec3(0.980,0.580,0.460), s*s);
  }
}

// ── Palette 2: Cloud Atlas ────────────────────────────────────────────────────
// Earth from orbit / gas nebula.
// void-black → midnight navy → deep cerulean → clear sky → ice-blue → white
vec3 palette_cloud(float t) {
  t = clamp(t, 0.0, 1.0);
  if (t < 0.18) {
    float s = t/0.18; return mix(vec3(0.000,0.002,0.020), vec3(0.015,0.040,0.180), s*s);
  } else if (t < 0.42) {
    float s = (t-0.18)/0.24; return mix(vec3(0.015,0.040,0.180), vec3(0.060,0.260,0.680), s*s);
  } else if (t < 0.66) {
    float s = (t-0.42)/0.24; return mix(vec3(0.060,0.260,0.680), vec3(0.480,0.680,0.860), s);
  } else if (t < 0.84) {
    float s = (t-0.66)/0.18; return mix(vec3(0.480,0.680,0.860), vec3(0.860,0.920,0.960), s);
  } else {
    float s = (t-0.84)/0.16; return mix(vec3(0.860,0.920,0.960), vec3(1.000,1.000,1.000), s);
  }
}

void main() {
  // ── Sample dye luminance ─────────────────────────────────────────────────────
  vec4 dye = texture(u_dye, v_uv);
  float luma = dot(dye.rgb, vec3(0.299, 0.587, 0.114));

  // ── Velocity shimmer ─────────────────────────────────────────────────────────
  // High-speed regions stay slightly lit even with low dye, revealing flow.
  vec2 vel = texture(u_velocity, v_uv).rg;
  float speed = length(vel);
  float shimmer = smoothstep(0.0, 0.3, speed) * 0.08;

  float t = clamp(luma + shimmer, 0.0, 1.0);

  // ── Palette lookup ───────────────────────────────────────────────────────────
  vec3 colour;
  if (u_palette == 0)      colour = palette_jovian(t);
  else if (u_palette == 1) colour = palette_magma(t);
  else                     colour = palette_cloud(t);

  // ── Subtle vignette ───────────────────────────────────────────────────────────
  vec2 c = v_uv - 0.5;
  float vignette = 1.0 - dot(c, c) * 1.2;
  colour *= max(vignette, 0.0);

  outColor = vec4(colour, 1.0);
}
`;
