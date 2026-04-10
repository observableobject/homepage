/**
 * fluidSolver.ts — GPU-side Navier-Stokes solver programs
 *
 * Implements the incompressible Navier-Stokes solver as a sequence of
 * render-to-texture (ping-pong) GLSL shader passes.
 *
 * ─── Solver stages per frame ──────────────────────────────────────────────────
 *
 *   1. Advect velocity          — semi-Lagrangian self-advection
 *   2. Apply forces             — external impulses (mouse, mic, vorticity confinement)
 *   3. Compute vorticity        — curl(velocity) for confinement
 *   4. Apply vorticity conf.    — enhance/preserve vortex structures
 *   5. Compute divergence       — ∇·u (should be ~0 after projection)
 *   6. Jacobi pressure solve    — ∇²p = ∇·u (N iterations)
 *   7. Project velocity         — u := u - ∇p (makes field divergence-free)
 *   8. Advect dye               — passive scalar transport
 *
 * ─── Coordinate conventions ──────────────────────────────────────────────────
 *
 *   UV coordinates: [0,1]×[0,1], origin bottom-left (WebGL convention)
 *   Velocity units: grid cells per timestep (dt=1 in solver uniforms)
 *   Texel size: uTexelSize = vec2(1.0/W, 1.0/H)
 *
 *   Semi-Lagrangian backtrack:
 *     uv_back = v_uv - velocity(v_uv) * uTexelSize * dt
 *     (Go back in time by vel × dt grid cells, convert to UV offset)
 *
 * ─── Pressure Jacobi ─────────────────────────────────────────────────────────
 *
 *   Discrete Poisson equation (5-point Laplacian, dx=dy=1 grid cell):
 *     ∇²p = ∇·u
 *     p[i,j] = (p[i+1,j] + p[i-1,j] + p[i,j+1] + p[i,j-1] - div[i,j]) / 4
 *
 *   30–40 iterations per frame gives visually acceptable pressure for
 *   the slow rotational flows this simulation targets. Residual divergence
 *   is small enough to be invisible at the Reynolds numbers we use.
 *
 * ─── Vorticity confinement ───────────────────────────────────────────────────
 *
 *   Prevents numerical dissipation from artificially damping vortices.
 *   Adds a small curl-perpendicular force proportional to |ω| gradient:
 *     N = ∇|ω| / |∇|ω||   (normalized ω magnitude gradient)
 *     f = ε · (N × ω)     (confinement force; ε ≈ 0.2–0.8)
 *
 *   In 2D: ω is a scalar, f = ε · ω · (Ny, -Nx)
 *
 * ─── References ──────────────────────────────────────────────────────────────
 *
 *   Jos Stam, "Stable Fluids" (1999)
 *   GPU Gems, Chapter 38 — Fast Fluid Dynamics Simulation on the GPU
 *   Pavel Dobryakov, WebGL-Fluid-Simulation (reference implementation)
 */

import {
  FluidState,
  PingPong,
  RenderTarget,
  swapPingPong,
  getReadTarget,
  getWriteTarget,
} from "./fluidPingPong";

// ─── Shared Vertex Shader ─────────────────────────────────────────────────────

/** Full-screen quad vertex shader — shared across all solver passes. */
const VERT_SRC = /* glsl */ `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// ─── Fragment Shaders ─────────────────────────────────────────────────────────

/**
 * ADVECT — Semi-Lagrangian advection of any RGBA32F field (Euler, 1st order).
 *
 * For each output texel, traces the velocity field backwards by dt steps
 * and samples the source field at the traced position.
 *
 * Used for dye advection where 1st-order Euler is sufficient.
 *
 * Uniforms:
 *   u_source   — field being advected (RGBA32F)
 *   u_velocity — velocity field (RG = ux, uy; grid cells/step)
 *   u_texelSize— vec2(1/W, 1/H)
 *   u_dt       — timestep scalar (typically 0.5–1.0)
 *   u_dissipation — [0,1] multiplier applied after advection (energy loss)
 */
const ADVECT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_source;
uniform sampler2D u_velocity;
uniform vec2 u_texelSize;
uniform float u_dt;
uniform float u_dissipation;

void main() {
  // Sample velocity at current position (grid cells/step)
  vec2 vel = texture(u_velocity, v_uv).xy;

  // Trace backwards: from where did this fluid parcel come?
  // offset = vel_cells * texel_size = fraction of texture space to back-step
  vec2 uvBack = v_uv - vel * u_texelSize * u_dt;

  // Sample source field at traced-back position
  // REPEAT wrap handles toroidal boundary conditions in the texture sampler
  vec4 advected = texture(u_source, uvBack);

  fragColor = advected * u_dissipation;
}`;

/**
 * ADVECT_VELOCITY_RK2 — Velocity self-advection with 2nd-order Runge-Kutta.
 *
 * Uses the midpoint (RK2) method for the backward semi-Lagrangian trace,
 * giving significantly better accuracy than 1st-order Euler on curved
 * streamlines (vortices, spirals). Critical for preserving coherent
 * rotating structures like the Great Red Spot without excessive numerical
 * damping.
 *
 * Algorithm (backward RK2 / "modified Euler"):
 *   Stage 1 — k1: sample velocity at current fragment position v_uv.
 *             Compute midpoint: uvMid = v_uv − k1 × texelSize × (dt × 0.5)
 *   Stage 2 — k2: sample velocity at the midpoint uvMid.
 *             Full backward trace: uvBack = v_uv − k2 × texelSize × dt
 *   Result:  sample velocity field at uvBack → apply dissipation → output.
 *
 * The two-stage trace follows the curved velocity streamline rather than
 * approximating it with a straight line (Euler). On vortical flows this
 * reduces both dissipation and phase error substantially.
 *
 * This is velocity *self-advection*: u_velocity serves as both the transport
 * field (provides k1, k2 velocities) and the source field being transported
 * (sampled at uvBack for the output).
 *
 * Uniforms:
 *   u_velocity    — current velocity field (RG = ux, uy; grid cells/step)
 *   u_texelSize   — vec2(1/W, 1/H)
 *   u_dt          — timestep scalar (typically 0.5–1.0)
 *   u_dissipation — energy decay per step ∈ (0, 1]; 1.0 = no decay
 */
const ADVECT_VELOCITY_RK2_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_velocity;   // velocity field — both transport and source
uniform vec2      u_texelSize;  // vec2(1/W, 1/H) — one texel in UV space
uniform float     u_dt;         // timestep scalar
uniform float     u_dissipation;// energy decay ∈ (0,1]; 1.0 = conserved

void main() {
  // ── Stage 1 (k1): velocity at current fragment position ─────────────────────
  // This is the "first guess" at the velocity along the backward streamline.
  vec2 k1 = texture(u_velocity, v_uv).xy;

  // Compute RK2 midpoint: half a timestep backward along k1.
  // k1 is in grid-cells/step; multiply by texelSize to convert to UV offset.
  vec2 uvMid = v_uv - k1 * u_texelSize * (u_dt * 0.5);

  // ── Stage 2 (k2): velocity at midpoint position ─────────────────────────────
  // Sampling the velocity at the midpoint gives a better estimate of the
  // average velocity along the curved streamline over the full dt interval.
  // Clamp to [0,1] before sampling to avoid edge artifacts with CLAMP_TO_EDGE.
  vec2 uvMidClamped = fract(uvMid);   // toroidal: fract() wraps seamlessly
  vec2 k2 = texture(u_velocity, uvMidClamped).xy;

  // ── Full backward trace using k2 ────────────────────────────────────────────
  // k2 is the improved velocity estimate; trace the full dt backward from
  // the current position to find the fluid parcel's origin.
  vec2 uvBack = v_uv - k2 * u_texelSize * u_dt;
  vec2 uvBackWrapped = fract(uvBack); // toroidal wrap

  // ── Sample source (velocity) at traced-back position ────────────────────────
  // Self-advection: the velocity field IS the source being transported.
  vec2 advectedVel = texture(u_velocity, uvBackWrapped).xy;

  // ── Dissipation + output ─────────────────────────────────────────────────────
  // Multiply by dissipation to slightly damp kinetic energy each step,
  // preventing unbounded growth and keeping the simulation bounded.
  fragColor = vec4(advectedVel * u_dissipation, 0.0, 1.0);
}`;

/**
 * DIVERGENCE — Computes ∇·u from the velocity field.
 *
 * Central differences over a 5-point stencil:
 *   div = (u_right.x - u_left.x)/(2·dx) + (u_up.y - u_down.y)/(2·dy)
 *
 * With dx=dy=1 grid cell, and velocities in grid cells/step:
 *   div = (u_right - u_left + v_up - v_down) / 2
 *
 * Result stored in R channel; GBA unused.
 */
const DIVERGENCE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_velocity;
uniform vec2 u_texelSize;

void main() {
  float uRight = texture(u_velocity, v_uv + vec2( u_texelSize.x, 0.0)).x;
  float uLeft  = texture(u_velocity, v_uv + vec2(-u_texelSize.x, 0.0)).x;
  float vUp    = texture(u_velocity, v_uv + vec2(0.0,  u_texelSize.y)).y;
  float vDown  = texture(u_velocity, v_uv + vec2(0.0, -u_texelSize.y)).y;

  float div = (uRight - uLeft + vUp - vDown) * 0.5;
  fragColor = vec4(div, 0.0, 0.0, 0.0);
}`;

/**
 * PRESSURE JACOBI — One iteration of the Jacobi pressure solver.
 *
 * Solves the discrete Poisson equation: ∇²p = div
 * Jacobi update (5-point Laplacian, dx=dy=1):
 *   p_new[i,j] = (p[i+1,j] + p[i-1,j] + p[i,j+1] + p[i,j-1] - div[i,j]) / 4
 *
 * Run 30–40 times per frame for acceptable convergence on rotational flows.
 */
const PRESSURE_JACOBI_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_pressure;
uniform sampler2D u_divergence;
uniform vec2 u_texelSize;

void main() {
  float pRight = texture(u_pressure, v_uv + vec2( u_texelSize.x, 0.0)).r;
  float pLeft  = texture(u_pressure, v_uv + vec2(-u_texelSize.x, 0.0)).r;
  float pUp    = texture(u_pressure, v_uv + vec2(0.0,  u_texelSize.y)).r;
  float pDown  = texture(u_pressure, v_uv + vec2(0.0, -u_texelSize.y)).r;
  float div    = texture(u_divergence, v_uv).r;

  // Jacobi: p_new = (neighbors_sum - div) / 4
  float p = (pRight + pLeft + pUp + pDown - div) * 0.25;
  fragColor = vec4(p, 0.0, 0.0, 0.0);
}`;

/**
 * PROJECT — Subtract pressure gradient from velocity to enforce ∇·u = 0.
 *
 * u_new = u - ∇p
 * ∇p (central difference, dx=dy=1):
 *   dp_dx = (p_right - p_left) / 2
 *   dp_dy = (p_up    - p_down) / 2
 */
const PROJECT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_velocity;
uniform sampler2D u_pressure;
uniform vec2 u_texelSize;

void main() {
  float pRight = texture(u_pressure, v_uv + vec2( u_texelSize.x, 0.0)).r;
  float pLeft  = texture(u_pressure, v_uv + vec2(-u_texelSize.x, 0.0)).r;
  float pUp    = texture(u_pressure, v_uv + vec2(0.0,  u_texelSize.y)).r;
  float pDown  = texture(u_pressure, v_uv + vec2(0.0, -u_texelSize.y)).r;

  vec2 gradP = vec2(pRight - pLeft, pUp - pDown) * 0.5;

  vec2 vel = texture(u_velocity, v_uv).xy;
  vel -= gradP;

  fragColor = vec4(vel, 0.0, 0.0);
}`;

/**
 * VORTICITY — Compute curl of velocity field (scalar in 2D).
 *
 * ω = ∂v/∂x - ∂u/∂y   (central differences, dx=dy=1)
 *   = (v_right - v_left)/2 - (u_up - u_down)/2
 */
const VORTICITY_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_velocity;
uniform vec2 u_texelSize;

void main() {
  float vRight = texture(u_velocity, v_uv + vec2( u_texelSize.x, 0.0)).y;
  float vLeft  = texture(u_velocity, v_uv + vec2(-u_texelSize.x, 0.0)).y;
  float uUp    = texture(u_velocity, v_uv + vec2(0.0,  u_texelSize.y)).x;
  float uDown  = texture(u_velocity, v_uv + vec2(0.0, -u_texelSize.y)).x;

  float curl = (vRight - vLeft - uUp + uDown) * 0.5;
  fragColor = vec4(curl, 0.0, 0.0, 0.0);
}`;

/**
 * VORTICITY CONFINEMENT — Add force to enhance and preserve vortex structures.
 *
 * Prevents numerical viscosity from artificially diffusing vortices.
 * Adds a small force tangent to the vorticity gradient:
 *
 *   N = ∇|ω| / (|∇|ω|| + ε)    (normalized gradient of vorticity magnitude)
 *   f = ε_conf · (N × ω)         (confinement force, perpendicular to N)
 *   In 2D: f = ε_conf · ω · (Ny, -Nx)
 *
 * u_curl: vorticity texture (R = ω)
 * u_epsilon: confinement strength (0.1–0.5 typical)
 * u_dt: timestep for proper scaling
 */
const CONFINEMENT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_velocity;
uniform sampler2D u_curl;
uniform vec2 u_texelSize;
uniform float u_epsilon;
uniform float u_dt;

void main() {
  // Sample vorticity magnitude at neighbors for gradient
  float curlRight = abs(texture(u_curl, v_uv + vec2( u_texelSize.x, 0.0)).r);
  float curlLeft  = abs(texture(u_curl, v_uv + vec2(-u_texelSize.x, 0.0)).r);
  float curlUp    = abs(texture(u_curl, v_uv + vec2(0.0,  u_texelSize.y)).r);
  float curlDown  = abs(texture(u_curl, v_uv + vec2(0.0, -u_texelSize.y)).r);

  // Gradient of |ω|
  vec2 N = vec2(curlRight - curlLeft, curlUp - curlDown);
  float Nlen = length(N);
  N = (Nlen > 1e-5) ? N / Nlen : vec2(0.0);

  // Local vorticity value (signed)
  float omega = texture(u_curl, v_uv).r;

  // Confinement force: perpendicular to N, scaled by ω
  // In 2D: cross(N, omega_hat_z) = (N.y, -N.x) * omega
  vec2 force = u_epsilon * omega * vec2(N.y, -N.x);

  vec2 vel = texture(u_velocity, v_uv).xy;
  vel += force * u_dt;

  fragColor = vec4(vel, 0.0, 0.0);
}`;

/**
 * FORCE — Apply an external impulse (mouse/touch push or attract).
 *
 * Adds a Gaussian impulse at (u_center) with radius (u_radius) and
 * direction/magnitude (u_force). Called when user interacts.
 *
 * Uniforms:
 *   u_center  — UV coordinate of impulse center
 *   u_force   — force vector (grid cells/step)
 *   u_radius  — Gaussian radius in UV units (typically 0.02–0.08)
 */
const FORCE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_velocity;
uniform vec2 u_center;
uniform vec2 u_force;
uniform float u_radius;

void main() {
  vec2 vel = texture(u_velocity, v_uv).xy;

  vec2 d = v_uv - u_center;
  float r2 = dot(d, d);
  float falloff = exp(-r2 / (u_radius * u_radius));

  vel += u_force * falloff;

  fragColor = vec4(vel, 0.0, 0.0);
}`;

/**
 * DYE INJECT — Inject dye color at a point (mouse/touch interaction).
 *
 * Adds a Gaussian dye blob at u_center with color u_color.
 */
const DYE_INJECT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_dye;
uniform vec2 u_center;
uniform vec3 u_color;
uniform float u_radius;
uniform float u_strength;

void main() {
  vec4 dye = texture(u_dye, v_uv);

  vec2 d = v_uv - u_center;
  float r2 = dot(d, d);
  float falloff = exp(-r2 / (u_radius * u_radius)) * u_strength;

  dye.rgb = mix(dye.rgb, u_color, falloff);

  fragColor = dye;
}`;

/**
 * MACCORMACK DYE ADVECTION — Two-pass MacCormack scheme for dye transport.
 *
 * MacCormack (Selle et al. 2008) gives second-order accuracy in smooth regions
 * while the error-correction clamp suppresses spurious oscillations at sharp
 * colour boundaries (lava-lamp blobs, Jupiter bands).  Compared to 1st-order
 * Euler advection this preserves dye saturation and boundary sharpness for
 * significantly more frames — critical for the thick-gas / lava-lamp aesthetic.
 *
 * ─── Two-pass algorithm ────────────────────────────────────────────────────────
 *
 *   Pass 1 — predictor (reuses existing ADVECT_FRAG):
 *     q̂(x) = q^n(x − v(x)·dt)          ← standard semi-Lagrangian backward trace
 *     Written to dyeTemp scratch buffer.
 *
 *   Pass 2 — corrector (MACCORMACK_CORRECTION_FRAG, this shader):
 *     q_check(x) = q̂(x + v(x)·dt)       ← semi-Lagrangian forward trace of q̂
 *     q_new(x)   = q̂(x) + ½·(q^n(x) − q_check(x))   ← error correction
 *     q_new      = clamp(q_new, min_nb, max_nb)        ← neighborhood clamp
 *     output     = q_new · dissipation
 *
 *   Neighborhood clamp: find 4 texels of q^n surrounding x_back = x − v·dt,
 *   clamp q_new component-wise into [min, max].  This is the key stabilisation
 *   step that prevents MacCormack from creating ringing artifacts.
 *
 * Uniforms:
 *   u_dyeN       — q^n:  original dye field before this frame's advection
 *   u_dyeHat     — q̂:   forward-advected dye (written by Pass 1)
 *   u_velocity   — divergence-free velocity field
 *   u_texelSize  — vec2(1/W, 1/H)
 *   u_dt         — timestep scalar (same value used in Pass 1)
 *   u_dissipation— dye fade multiplier ∈ (0,1)
 */
const MACCORMACK_CORRECTION_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_dyeN;       // q^n — dye field at start of this frame
uniform sampler2D u_dyeHat;     // q̂  — result of Pass 1 (standard semi-Lagrangian)
uniform sampler2D u_velocity;   // divergence-free velocity (RG = ux, uy)
uniform vec2 u_texelSize;       // vec2(1/W, 1/H)
uniform float u_dt;             // timestep scalar
uniform float u_dissipation;    // dye fade per step ∈ (0,1]

void main() {
  // ── Velocity at current fragment ────────────────────────────────────────────
  // Used for both the forward trace and to locate the backward-trace neighbourhood.
  vec2 vel = texture(u_velocity, v_uv).xy;

  // ── Pass-2 step A: q̂ at current position ───────────────────────────────────
  // This is already the standard semi-Lagrangian result from Pass 1.
  vec4 q_hat = texture(u_dyeHat, v_uv);

  // ── Pass-2 step B: q^n at current position ──────────────────────────────────
  vec4 q_n = texture(u_dyeN, v_uv);

  // ── Pass-2 step C: forward trace of q̂ → error estimate ────────────────────
  // Trace FORWARD from x using the same velocity (positive dt).
  // Sampling q̂ at x + v·dt approximates reconstructing q^n from q̂.
  // The difference (q^n - q_check) is the advection error; adding half of it
  // gives 2nd-order accuracy (central-difference in time).
  vec2 uvFwd  = fract(v_uv + vel * u_texelSize * u_dt);
  vec4 q_check = texture(u_dyeHat, uvFwd);

  // ── Pass-2 step D: MacCormack correction ────────────────────────────────────
  vec4 q_new = q_hat + 0.5 * (q_n - q_check);

  // ── Pass-2 step E: Neighbourhood clamp (anti-ringing) ──────────────────────
  // Locate x_back — the backward-traced origin of this fragment.
  // Sample q^n at the 2×2 neighbourhood around x_back to find the valid range.
  // Clamping q_new into that range prevents overshoot oscillations.
  vec2 uvBack = fract(v_uv - vel * u_texelSize * u_dt);

  vec4 q00 = texture(u_dyeN, uvBack);
  vec4 q10 = texture(u_dyeN, fract(uvBack + vec2(u_texelSize.x, 0.0)));
  vec4 q01 = texture(u_dyeN, fract(uvBack + vec2(0.0, u_texelSize.y)));
  vec4 q11 = texture(u_dyeN, fract(uvBack + u_texelSize));

  vec4 qMin = min(min(q00, q10), min(q01, q11));
  vec4 qMax = max(max(q00, q10), max(q01, q11));

  // Component-wise clamp: each RGBA channel independently bounded.
  q_new = clamp(q_new, qMin, qMax);

  // ── Output: apply dissipation to gently fade dye over time ─────────────────
  fragColor = q_new * u_dissipation;
}`;

/**
 * DIFFUSE VELOCITY — Viscous diffusion via iterative Jacobi relaxation (Sub-AC 3.2).
 *
 * Solves the implicit (backward Euler) viscous diffusion equation for the
 * incompressible Navier-Stokes momentum equation:
 *
 *   (I − ν·dt·∇²) u_new = u_old
 *
 * Discretised with a 5-point Laplacian (dx=dy=1 unit grid), rearranged to
 * the Jacobi update rule:
 *
 *   u_{k+1}[i,j] = (u_k[i+1,j] + u_k[i-1,j] + u_k[i,j+1] + u_k[i,j-1]
 *                   + α · u_source[i,j])  ×  rBeta
 *
 * where:
 *   α     = dx² / (ν·dt) = 1 / (ν·dt)   for unit grid (dx=1)
 *   rBeta = 1 / (4 + α)                  Jacobi normalisation factor
 *
 * ── Uniform parameters (configurable viscosity and iteration count) ────────────
 *
 *   u_velocity  — current Jacobi iterate x_k  (ping-pong read buffer, updates per iter)
 *   u_source    — fixed RHS: pre-diffusion velocity x_0  (constant during loop)
 *   u_texelSize — vec2(1/W, 1/H)
 *   u_alpha     — α = 1/(viscosity × dt);  CPU-precomputed to avoid per-fragment division
 *   u_rBeta     — 1/(4+α);                 CPU-precomputed
 *
 * ── Physical interpretation ───────────────────────────────────────────────────
 *
 *   Viscosity ν controls how quickly momentum diffuses laterally.
 *   ν → 0  (inviscid): α → ∞  → rBeta → 0  → result ≈ x_source (identity)
 *   ν → ∞  (viscous):  α → 0  → rBeta → 0.25 → result = average of 4 neighbors
 *
 *   For Jupiter/lava-lamp aesthetic (nearly inviscid, ν ≈ 1e-4):
 *     α = 10000 >> 4  → each iterate barely deviates from source
 *     Even 5 iterations gives near-exact solution at low ν
 *     → Large-scale vortex structures preserved, grid-scale noise damped
 *
 * ── Usage in solver pipeline ──────────────────────────────────────────────────
 *
 *   Called by stepDiffuseVelocity() N times (N = diffusionIterations).
 *   The fixed source (u_source) must be pre-copied from velocity.read before
 *   the loop begins; the solver borrows state.divergence as the scratch buffer.
 *
 * References:
 *   Jos Stam, "Stable Fluids" (1999) — Section 4: The Diffusion Step
 *   GPU Gems Ch.38 — Fast Fluid Dynamics Simulation on the GPU
 */
const DIFFUSE_VELOCITY_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

// ── Current iterate and fixed source ─────────────────────────────────────────
uniform sampler2D u_velocity;   // Jacobi iterate x_k (ping-pong read; updated each iter)
uniform sampler2D u_source;     // fixed RHS x_0 = pre-diffusion velocity (constant)
uniform vec2 u_texelSize;       // vec2(1/simWidth, 1/simHeight)

// ── Configurable viscosity uniforms ──────────────────────────────────────────
// Precomputed on CPU from viscosity (ν) and timestep (dt):
//   alpha = 1.0 / (nu * dt)     — reciprocal of scaled viscosity
//   rBeta = 1.0 / (4.0 + alpha) — Jacobi normalization denominator (reciprocal)
uniform float u_alpha;          // α = 1/(ν·dt); high = low viscosity; low = high viscosity
uniform float u_rBeta;          // 1/(4+α);      Jacobi normalization factor

void main() {
  // ── 5-point stencil: 4 cardinal neighbors of the current Jacobi iterate ──────
  // Read from u_velocity (ping-pong read buffer, updates each iteration).
  // REPEAT wrap: toroidal domain, consistent with all other solver passes.
  vec2 xL = texture(u_velocity, v_uv + vec2(-u_texelSize.x,  0.0         )).xy;
  vec2 xR = texture(u_velocity, v_uv + vec2( u_texelSize.x,  0.0         )).xy;
  vec2 xB = texture(u_velocity, v_uv + vec2( 0.0,           -u_texelSize.y)).xy;
  vec2 xT = texture(u_velocity, v_uv + vec2( 0.0,            u_texelSize.y)).xy;

  // ── Fixed source: pre-diffusion velocity (RHS term, constant during loop) ────
  // Stored in a separate scratch buffer (state.divergence) so it is not overwritten
  // as we ping-pong the velocity buffers during Jacobi iteration.
  vec2 x0 = texture(u_source, v_uv).xy;

  // ── Jacobi update: x_{k+1} = (Σneighbors + α · x_source) / (4 + α) ─────────
  //   = (xL + xR + xB + xT + alpha * x0) * rBeta
  //
  // For very low viscosity (large α):
  //   result ≈ alpha * x0 / (4 + alpha) ≈ x0   (≈ identity; barely any smoothing)
  // For high viscosity (small α):
  //   result ≈ (xL + xR + xB + xT) / 4          (pure average of neighbors)
  vec2 result = (xL + xR + xB + xT + u_alpha * x0) * u_rBeta;

  // BA unused by velocity solver; set to (0, 1) for WebGL completeness
  fragColor = vec4(result, 0.0, 1.0);
}`;

// ─── Shader compilation helpers ───────────────────────────────────────────────

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error("[FluidSolver] createShader failed");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`[FluidSolver] Shader compile error:\n${log}`);
  }
  return s;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  frag: string
): WebGLProgram {
  const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fragShader = compileShader(gl, gl.FRAGMENT_SHADER, frag);
  const prog = gl.createProgram();
  if (!prog) throw new Error("[FluidSolver] createProgram failed");
  gl.attachShader(prog, vert);
  gl.attachShader(prog, fragShader);
  gl.linkProgram(prog);
  gl.deleteShader(vert);
  gl.deleteShader(fragShader);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`[FluidSolver] Program link error:\n${log}`);
  }
  return prog;
}

function loc(gl: WebGL2RenderingContext, prog: WebGLProgram, name: string): WebGLUniformLocation {
  const l = gl.getUniformLocation(prog, name);
  if (!l) throw new Error(`[FluidSolver] Uniform '${name}' not found`);
  return l;
}

// ─── Types ────────────────────────────────────────────────────────────────────

/** Full-screen quad geometry, shared across all solver passes. */
export interface SolverQuad {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
}

/** Complete collection of compiled solver GPU programs. */
export interface SolverPrograms {
  advect: {
    prog: WebGLProgram; aPos: number;
    uSource: WebGLUniformLocation; uVelocity: WebGLUniformLocation;
    uTexelSize: WebGLUniformLocation; uDt: WebGLUniformLocation;
    uDissipation: WebGLUniformLocation;
  };
  /**
   * RK2 velocity self-advection pass.
   * Replaces the Euler advect pass for the velocity field to preserve
   * vortex structures with less numerical dissipation.
   */
  advectVelocityRK2: {
    prog: WebGLProgram; aPos: number;
    uVelocity: WebGLUniformLocation;
    uTexelSize: WebGLUniformLocation;
    uDt: WebGLUniformLocation;
    uDissipation: WebGLUniformLocation;
  };
  divergence: {
    prog: WebGLProgram; aPos: number;
    uVelocity: WebGLUniformLocation; uTexelSize: WebGLUniformLocation;
  };
  pressureJacobi: {
    prog: WebGLProgram; aPos: number;
    uPressure: WebGLUniformLocation; uDivergence: WebGLUniformLocation;
    uTexelSize: WebGLUniformLocation;
  };
  project: {
    prog: WebGLProgram; aPos: number;
    uVelocity: WebGLUniformLocation; uPressure: WebGLUniformLocation;
    uTexelSize: WebGLUniformLocation;
  };
  vorticity: {
    prog: WebGLProgram; aPos: number;
    uVelocity: WebGLUniformLocation; uTexelSize: WebGLUniformLocation;
  };
  confinement: {
    prog: WebGLProgram; aPos: number;
    uVelocity: WebGLUniformLocation; uCurl: WebGLUniformLocation;
    uTexelSize: WebGLUniformLocation; uEpsilon: WebGLUniformLocation;
    uDt: WebGLUniformLocation;
  };
  force: {
    prog: WebGLProgram; aPos: number;
    uVelocity: WebGLUniformLocation; uCenter: WebGLUniformLocation;
    uForce: WebGLUniformLocation; uRadius: WebGLUniformLocation;
  };
  dyeInject: {
    prog: WebGLProgram; aPos: number;
    uDye: WebGLUniformLocation; uCenter: WebGLUniformLocation;
    uColor: WebGLUniformLocation; uRadius: WebGLUniformLocation;
    uStrength: WebGLUniformLocation;
  };
  /**
   * MacCormack dye advection corrector (Sub-AC 3.1c).
   *
   * Pass 2 of the two-pass MacCormack scheme:
   *   inputs:  u_dyeN (q^n), u_dyeHat (q̂ from Pass 1), u_velocity
   *   output:  corrected + clamped dye → dye.write
   */
  macCormackCorrection: {
    prog: WebGLProgram; aPos: number;
    uDyeN: WebGLUniformLocation;
    uDyeHat: WebGLUniformLocation;
    uVelocity: WebGLUniformLocation;
    uTexelSize: WebGLUniformLocation;
    uDt: WebGLUniformLocation;
    uDissipation: WebGLUniformLocation;
  };
  /**
   * Viscous velocity diffusion — Jacobi solver for (I - ν·dt·∇²)u = u_old.
   *
   * Sub-AC 3.2: Configurable viscosity (ν) and iteration count.
   * One shader invocation per Jacobi iteration; called N times by stepDiffuseVelocity.
   *
   * Inputs:
   *   u_velocity — current Jacobi iterate x_k (ping-pong read; swapped between iterations)
   *   u_source   — fixed pre-diffusion velocity x_0 (stored in divergence scratch buffer)
   *
   * Configurable uniforms:
   *   u_alpha  — α = 1/(viscosity × dt);  CPU-precomputed from viscosity and dt
   *   u_rBeta  — 1/(4 + α);              CPU-precomputed normalization factor
   *
   * Relationship: α large (low ν) → near-identity; α small (high ν) → heavy smoothing.
   */
  diffuseVelocity: {
    prog: WebGLProgram; aPos: number;
    uVelocity: WebGLUniformLocation;   // current iterate x_k (ping-pong read)
    uSource: WebGLUniformLocation;     // fixed x_0 (pre-diffusion velocity)
    uTexelSize: WebGLUniformLocation;  // vec2(1/W, 1/H)
    uAlpha: WebGLUniformLocation;      // α = 1/(ν·dt) — configurable viscosity param
    uRBeta: WebGLUniformLocation;      // 1/(4+α) — configurable normalization
  };
}

// ─── Solver program creation ──────────────────────────────────────────────────

/**
 * Compiles and links all Navier-Stokes solver shader programs.
 * Returns null on any compilation failure.
 */
export function createSolverPrograms(
  gl: WebGL2RenderingContext
): SolverPrograms | null {
  try {
    const advectProg = linkProgram(gl, ADVECT_FRAG);
    const advectVelRK2Prog = linkProgram(gl, ADVECT_VELOCITY_RK2_FRAG);
    const divProg = linkProgram(gl, DIVERGENCE_FRAG);
    const jacobiProg = linkProgram(gl, PRESSURE_JACOBI_FRAG);
    const projectProg = linkProgram(gl, PROJECT_FRAG);
    const vorticityProg = linkProgram(gl, VORTICITY_FRAG);
    const confineProg = linkProgram(gl, CONFINEMENT_FRAG);
    const forceProg = linkProgram(gl, FORCE_FRAG);
    const dyeInjectProg = linkProgram(gl, DYE_INJECT_FRAG);
    const macCormackProg = linkProgram(gl, MACCORMACK_CORRECTION_FRAG);
    // Sub-AC 3.2: Viscous diffusion Jacobi solver
    const diffuseVelProg = linkProgram(gl, DIFFUSE_VELOCITY_FRAG);

    return {
      advect: {
        prog: advectProg,
        aPos: gl.getAttribLocation(advectProg, "a_pos"),
        uSource:      loc(gl, advectProg, "u_source"),
        uVelocity:    loc(gl, advectProg, "u_velocity"),
        uTexelSize:   loc(gl, advectProg, "u_texelSize"),
        uDt:          loc(gl, advectProg, "u_dt"),
        uDissipation: loc(gl, advectProg, "u_dissipation"),
      },
      advectVelocityRK2: {
        prog: advectVelRK2Prog,
        aPos:         gl.getAttribLocation(advectVelRK2Prog, "a_pos"),
        uVelocity:    loc(gl, advectVelRK2Prog, "u_velocity"),
        uTexelSize:   loc(gl, advectVelRK2Prog, "u_texelSize"),
        uDt:          loc(gl, advectVelRK2Prog, "u_dt"),
        uDissipation: loc(gl, advectVelRK2Prog, "u_dissipation"),
      },
      divergence: {
        prog: divProg,
        aPos: gl.getAttribLocation(divProg, "a_pos"),
        uVelocity:  loc(gl, divProg, "u_velocity"),
        uTexelSize: loc(gl, divProg, "u_texelSize"),
      },
      pressureJacobi: {
        prog: jacobiProg,
        aPos: gl.getAttribLocation(jacobiProg, "a_pos"),
        uPressure:   loc(gl, jacobiProg, "u_pressure"),
        uDivergence: loc(gl, jacobiProg, "u_divergence"),
        uTexelSize:  loc(gl, jacobiProg, "u_texelSize"),
      },
      project: {
        prog: projectProg,
        aPos: gl.getAttribLocation(projectProg, "a_pos"),
        uVelocity:  loc(gl, projectProg, "u_velocity"),
        uPressure:  loc(gl, projectProg, "u_pressure"),
        uTexelSize: loc(gl, projectProg, "u_texelSize"),
      },
      vorticity: {
        prog: vorticityProg,
        aPos: gl.getAttribLocation(vorticityProg, "a_pos"),
        uVelocity:  loc(gl, vorticityProg, "u_velocity"),
        uTexelSize: loc(gl, vorticityProg, "u_texelSize"),
      },
      confinement: {
        prog: confineProg,
        aPos: gl.getAttribLocation(confineProg, "a_pos"),
        uVelocity:  loc(gl, confineProg, "u_velocity"),
        uCurl:      loc(gl, confineProg, "u_curl"),
        uTexelSize: loc(gl, confineProg, "u_texelSize"),
        uEpsilon:   loc(gl, confineProg, "u_epsilon"),
        uDt:        loc(gl, confineProg, "u_dt"),
      },
      force: {
        prog: forceProg,
        aPos: gl.getAttribLocation(forceProg, "a_pos"),
        uVelocity: loc(gl, forceProg, "u_velocity"),
        uCenter:   loc(gl, forceProg, "u_center"),
        uForce:    loc(gl, forceProg, "u_force"),
        uRadius:   loc(gl, forceProg, "u_radius"),
      },
      dyeInject: {
        prog: dyeInjectProg,
        aPos: gl.getAttribLocation(dyeInjectProg, "a_pos"),
        uDye:      loc(gl, dyeInjectProg, "u_dye"),
        uCenter:   loc(gl, dyeInjectProg, "u_center"),
        uColor:    loc(gl, dyeInjectProg, "u_color"),
        uRadius:   loc(gl, dyeInjectProg, "u_radius"),
        uStrength: loc(gl, dyeInjectProg, "u_strength"),
      },
      macCormackCorrection: {
        prog: macCormackProg,
        aPos:         gl.getAttribLocation(macCormackProg, "a_pos"),
        uDyeN:        loc(gl, macCormackProg, "u_dyeN"),
        uDyeHat:      loc(gl, macCormackProg, "u_dyeHat"),
        uVelocity:    loc(gl, macCormackProg, "u_velocity"),
        uTexelSize:   loc(gl, macCormackProg, "u_texelSize"),
        uDt:          loc(gl, macCormackProg, "u_dt"),
        uDissipation: loc(gl, macCormackProg, "u_dissipation"),
      },
      // Sub-AC 3.2: Viscous velocity diffusion (Jacobi solver)
      diffuseVelocity: {
        prog:       diffuseVelProg,
        aPos:       gl.getAttribLocation(diffuseVelProg, "a_pos"),
        uVelocity:  loc(gl, diffuseVelProg, "u_velocity"),
        uSource:    loc(gl, diffuseVelProg, "u_source"),
        uTexelSize: loc(gl, diffuseVelProg, "u_texelSize"),
        uAlpha:     loc(gl, diffuseVelProg, "u_alpha"),
        uRBeta:     loc(gl, diffuseVelProg, "u_rBeta"),
      },
    };
  } catch (e) {
    console.error("[FluidSolver] Failed to create solver programs:", e);
    return null;
  }
}

/** Creates the shared full-screen quad geometry. */
export function createSolverQuad(
  gl: WebGL2RenderingContext,
  aPos: number
): SolverQuad | null {
  try {
    // prettier-ignore
    const verts = new Float32Array([
      -1, -1,  1, -1, -1,  1,
       1, -1,  1,  1, -1,  1,
    ]);
    const vbo = gl.createBuffer();
    if (!vbo) throw new Error("createBuffer failed");
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("createVertexArray failed");

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    return { vao, vbo };
  } catch (e) {
    console.error("[FluidSolver] Failed to create solver quad:", e);
    return null;
  }
}

/** Destroys all solver programs and the shared quad. */
export function destroySolverPrograms(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad
): void {
  gl.deleteProgram(progs.advect.prog);
  gl.deleteProgram(progs.advectVelocityRK2.prog);
  gl.deleteProgram(progs.divergence.prog);
  gl.deleteProgram(progs.pressureJacobi.prog);
  gl.deleteProgram(progs.project.prog);
  gl.deleteProgram(progs.vorticity.prog);
  gl.deleteProgram(progs.confinement.prog);
  gl.deleteProgram(progs.force.prog);
  gl.deleteProgram(progs.dyeInject.prog);
  gl.deleteProgram(progs.macCormackCorrection.prog);
  gl.deleteProgram(progs.diffuseVelocity.prog);
  gl.deleteBuffer(quad.vbo);
  gl.deleteVertexArray(quad.vao);
}

// ─── Render helper ────────────────────────────────────────────────────────────

/** Binds the write target FBO, sets viewport, draws the full-screen quad. */
function renderToTarget(
  gl: WebGL2RenderingContext,
  quad: SolverQuad,
  prog: WebGLProgram,
  aPos: number,
  writeFBO: WebGLFramebuffer,
  width: number,
  height: number
): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, writeFBO);
  gl.viewport(0, 0, width, height);
  gl.useProgram(prog);
  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);
}

// ─── Solver step functions ────────────────────────────────────────────────────

/** Bind a texture to a given texture unit and set the uniform. */
function bindTexUnit(
  gl: WebGL2RenderingContext,
  tex: WebGLTexture,
  unit: number,
  loc: WebGLUniformLocation
): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(loc, unit);
}

/**
 * Advects a source field using the velocity field.
 * ping.read → advect with velocity → ping.write → swap
 *
 * Used for both velocity self-advection and dye advection.
 *
 * @param dissipation Energy decay factor [0.99–1.0 typical]. 1.0 = no decay.
 */
export function stepAdvect(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  source: PingPong,
  dt: number,
  dissipation: number
): void {
  const p = progs.advect;
  const readSrc = getReadTarget(source);
  const readVel = getReadTarget(state.velocity);
  const writeTgt = getWriteTarget(source);

  renderToTarget(gl, quad, p.prog, p.aPos, writeTgt.fbo, state.width, state.height);

  bindTexUnit(gl, readSrc.texture, 0, p.uSource);
  bindTexUnit(gl, readVel.texture, 1, p.uVelocity);
  gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);
  gl.uniform1f(p.uDt, dt);
  gl.uniform1f(p.uDissipation, dissipation);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);

  swapPingPong(source);
}

/**
 * RK2 velocity self-advection: advects the velocity field using itself
 * as the transport field, with a 2nd-order Runge-Kutta midpoint trace.
 *
 * Compared to 1st-order Euler advection this significantly reduces
 * numerical dissipation on vortical flows, preserving rotating structures
 * (Great Red Spot, lava lamp blobs) for many more frames before they
 * diffuse away.
 *
 * Flow:
 *   velocity.read → RK2 self-advect → velocity.write → swap
 *
 * @param dt           Timestep scalar (typically 0.5–1.0).
 * @param dissipation  Energy decay per step [0,1]; 0.999 typical.
 */
export function stepAdvectVelocityRK2(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  dt: number,
  dissipation: number
): void {
  const p = progs.advectVelocityRK2;
  const readVel  = getReadTarget(state.velocity);
  const writeVel = getWriteTarget(state.velocity);

  // Bind write FBO + set viewport
  renderToTarget(gl, quad, p.prog, p.aPos, writeVel.fbo, state.width, state.height);

  // u_velocity: source AND transport field (self-advection)
  bindTexUnit(gl, readVel.texture, 0, p.uVelocity);
  gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);
  gl.uniform1f(p.uDt, dt);
  gl.uniform1f(p.uDissipation, dissipation);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);

  // Swap ping-pong so the freshly written buffer becomes the read buffer
  swapPingPong(state.velocity);
}

/**
 * Computes divergence of the current velocity field.
 * Writes result to state.divergence (single scratch texture).
 */
export function stepDivergence(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState
): void {
  const p = progs.divergence;
  const readVel = getReadTarget(state.velocity);

  renderToTarget(gl, quad, p.prog, p.aPos, state.divergence.fbo, state.width, state.height);

  bindTexUnit(gl, readVel.texture, 0, p.uVelocity);
  gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);
}

/**
 * Runs N Jacobi iterations to solve the pressure Poisson equation.
 * Ping-pongs state.pressure internally.
 *
 * @param iterations Number of Jacobi steps (30–40 typical for good convergence)
 */
export function stepPressureSolve(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  iterations: number
): void {
  const p = progs.pressureJacobi;

  for (let i = 0; i < iterations; i++) {
    const readP = getReadTarget(state.pressure);
    const writeP = getWriteTarget(state.pressure);

    renderToTarget(gl, quad, p.prog, p.aPos, writeP.fbo, state.width, state.height);

    bindTexUnit(gl, readP.texture, 0, p.uPressure);
    bindTexUnit(gl, state.divergence.texture, 1, p.uDivergence);
    gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);

    gl.bindVertexArray(quad.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);

    swapPingPong(state.pressure);
  }
}

/**
 * Projects velocity to divergence-free field: u := u - ∇p.
 * velocity.read + pressure.read → velocity.write → swap velocity
 */
export function stepProject(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState
): void {
  const p = progs.project;
  const readVel = getReadTarget(state.velocity);
  const readP = getReadTarget(state.pressure);
  const writeVel = getWriteTarget(state.velocity);

  renderToTarget(gl, quad, p.prog, p.aPos, writeVel.fbo, state.width, state.height);

  bindTexUnit(gl, readVel.texture, 0, p.uVelocity);
  bindTexUnit(gl, readP.texture, 1, p.uPressure);
  gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);

  swapPingPong(state.velocity);
}

/**
 * Computes vorticity (curl) of velocity field.
 * Writes to state.vorticity scratch texture.
 */
export function stepVorticity(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState
): void {
  const p = progs.vorticity;
  const readVel = getReadTarget(state.velocity);

  renderToTarget(gl, quad, p.prog, p.aPos, state.vorticity.fbo, state.width, state.height);

  bindTexUnit(gl, readVel.texture, 0, p.uVelocity);
  gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);
}

/**
 * Applies vorticity confinement: adds curl-perpendicular force to velocity.
 * velocity.read + vorticity → velocity.write → swap velocity
 *
 * @param epsilon Confinement strength (0.1 = subtle, 0.5 = strong vortex preservation)
 */
export function stepVorticityConfinement(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  epsilon: number,
  dt: number
): void {
  const p = progs.confinement;
  const readVel = getReadTarget(state.velocity);
  const writeVel = getWriteTarget(state.velocity);

  renderToTarget(gl, quad, p.prog, p.aPos, writeVel.fbo, state.width, state.height);

  bindTexUnit(gl, readVel.texture, 0, p.uVelocity);
  bindTexUnit(gl, state.vorticity.texture, 1, p.uCurl);
  gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);
  gl.uniform1f(p.uEpsilon, epsilon);
  gl.uniform1f(p.uDt, dt);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);

  swapPingPong(state.velocity);
}

/**
 * Applies an external velocity impulse at a UV point.
 * velocity.read → force → velocity.write → swap velocity
 *
 * @param uvX, uvY   Impulse center in UV space [0,1]
 * @param forceX, forceY  Force vector in grid cells/step
 * @param radius     Gaussian radius in UV units (0.02 = tight, 0.08 = wide)
 */
export function stepApplyForce(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  uvX: number, uvY: number,
  forceX: number, forceY: number,
  radius: number
): void {
  const p = progs.force;
  const readVel = getReadTarget(state.velocity);
  const writeVel = getWriteTarget(state.velocity);

  renderToTarget(gl, quad, p.prog, p.aPos, writeVel.fbo, state.width, state.height);

  bindTexUnit(gl, readVel.texture, 0, p.uVelocity);
  gl.uniform2f(p.uCenter, uvX, uvY);
  gl.uniform2f(p.uForce, forceX, forceY);
  gl.uniform1f(p.uRadius, radius);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);

  swapPingPong(state.velocity);
}

/**
 * Injects dye at a UV point.
 * dye.read → inject → dye.write → swap dye
 *
 * @param uvX, uvY  Injection center in UV space
 * @param r, g, b   Dye color
 * @param radius    Gaussian radius in UV units
 * @param strength  Injection strength [0–1]
 */
export function stepInjectDye(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  uvX: number, uvY: number,
  r: number, g: number, b: number,
  radius: number,
  strength: number
): void {
  const p = progs.dyeInject;
  const readDye = getReadTarget(state.dye);
  const writeDye = getWriteTarget(state.dye);

  renderToTarget(gl, quad, p.prog, p.aPos, writeDye.fbo, state.width, state.height);

  bindTexUnit(gl, readDye.texture, 0, p.uDye);
  gl.uniform2f(p.uCenter, uvX, uvY);
  gl.uniform3f(p.uColor, r, g, b);
  gl.uniform1f(p.uRadius, radius);
  gl.uniform1f(p.uStrength, strength);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);

  swapPingPong(state.dye);
}

/**
 * Advects the dye field using the two-pass MacCormack scheme (Sub-AC 3.1c).
 *
 * MacCormack gives second-order accuracy in smooth regions by correcting the
 * truncation error of the standard 1st-order Euler semi-Lagrangian advection.
 * A neighbourhood clamp prevents ringing artifacts at sharp dye boundaries.
 *
 * Two passes:
 *   Pass 1 — predictor: standard Euler backward semi-Lagrangian
 *     dye.read (q^n) → advect → dyeTemp (q̂)
 *   Pass 2 — corrector: MacCormack error-correction + clamp
 *     q^n + q̂ + velocity → corrected → dye.write → swap
 *
 * After this function, dye.read holds the corrected q^{n+1} for rendering.
 *
 * @param dt           Timestep scalar (same value used in velocity advection)
 * @param dissipation  Dye fade multiplier per step [0.998–1.0]
 */
export function stepAdvectDyeMacCormack(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  dt: number,
  dissipation: number
): void {
  // ── Pass 1: Standard semi-Lagrangian predictor → dyeTemp (q̂) ─────────────
  //
  // Reuse the generic ADVECT_FRAG program (u_source = dye.read, u_velocity).
  // Renders into dyeTemp.fbo — NOT the dye ping-pong.  No swap here.
  // dissipation = 1.0 for the predictor; dissipation is applied only in Pass 2.
  {
    const p = progs.advect;
    const readDye = getReadTarget(state.dye);     // q^n
    const readVel = getReadTarget(state.velocity);

    renderToTarget(
      gl, quad, p.prog, p.aPos,
      state.dyeTemp.fbo,
      state.width, state.height
    );

    bindTexUnit(gl, readDye.texture, 0, p.uSource);
    bindTexUnit(gl, readVel.texture, 1, p.uVelocity);
    gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);
    gl.uniform1f(p.uDt, dt);
    gl.uniform1f(p.uDissipation, 1.0); // no fade in predictor — corrector handles it

    gl.bindVertexArray(quad.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
    // No ping-pong swap — dyeTemp is a scratch single-target
  }

  // ── Pass 2: MacCormack corrector → dye.write → swap ──────────────────────
  //
  // Inputs:
  //   u_dyeN   = dye.read  (still q^n — NOT swapped yet after Pass 1)
  //   u_dyeHat = dyeTemp   (q̂ written by Pass 1)
  //   u_velocity = velocity field
  //
  // Output: dye.write, then swap so dye.read = corrected q^{n+1}.
  {
    const p = progs.macCormackCorrection;
    const readDye = getReadTarget(state.dye);     // q^n — still readable (not swapped)
    const readVel = getReadTarget(state.velocity);
    const writeDye = getWriteTarget(state.dye);   // q^{n+1} destination

    renderToTarget(
      gl, quad, p.prog, p.aPos,
      writeDye.fbo,
      state.width, state.height
    );

    bindTexUnit(gl, readDye.texture,       0, p.uDyeN);
    bindTexUnit(gl, state.dyeTemp.texture, 1, p.uDyeHat);
    bindTexUnit(gl, readVel.texture,       2, p.uVelocity);
    gl.uniform2f(p.uTexelSize, 1.0 / state.width, 1.0 / state.height);
    gl.uniform1f(p.uDt, dt);
    gl.uniform1f(p.uDissipation, dissipation);

    gl.bindVertexArray(quad.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);

    // Swap: dye.read now points to the freshly corrected q^{n+1}
    swapPingPong(state.dye);
  }
}

/**
 * stepDiffuseVelocity — Sub-AC 3.2: Viscous diffusion via iterative Jacobi solver.
 *
 * Applies implicit viscous diffusion to the velocity field by solving:
 *   (I − ν·dt·∇²) u_new = u_old
 *
 * This stage smooths velocity gradients proportional to kinematic viscosity ν,
 * modelling the physical behaviour of thick-gas / viscous fluid media.
 *
 * ── Algorithm ─────────────────────────────────────────────────────────────────
 *
 *   0. Early-out: if viscosity ≤ 0, skip (inviscid — no GPU cost).
 *
 *   1. Precompute Jacobi parameters from configurable viscosity and dt:
 *        α     = 1/(ν·dt)    — large α = low viscosity (barely changes field)
 *        rBeta = 1/(4 + α)   — Jacobi normalization factor
 *
 *   2. Copy pre-diffusion velocity to scratch buffer (state.divergence):
 *        Uses the generic ADVECT pass with dt=0 (zero-offset → passthrough copy).
 *        state.divergence is safe to use here — it is always completely overwritten
 *        by stepDivergence() later in the pipeline before it is ever read.
 *
 *   3. Run `iterations` Jacobi steps, ping-ponging state.velocity:
 *        Each step reads (velocity.read, divergence as source), writes velocity.write, swaps.
 *        source (divergence) remains constant throughout; only the iterate (velocity) changes.
 *
 *   After this function, velocity.read contains the diffused velocity field.
 *
 * ── Parameter guidance (configurable viscosity and iteration count) ────────────
 *
 *   Viscosity ν:
 *     0        → inviscid; skip entirely (best performance)
 *     1e-5     → gas giant outer atmosphere; nearly imperceptible smoothing
 *     1e-4     → thick gas; removes grid noise, preserves vortex structures  ← default
 *     1e-3     → moderately viscous; mild damping of velocity gradients
 *     1e-2     → glycerin-like; heavy smoothing
 *
 *   Iterations:
 *     10 → good approximation for low-ν thick gas regime (α >> 4 → fast convergence)
 *     20 → accurate; < 1% residual for typical ν values  ← desktop default
 *     30 → near-exact; useful for high-ν validation
 *
 *   Note: at ν = 1e-4, α = 10000, so each iterate barely moves from source.
 *   Convergence is extremely fast — even 5 iterations gives < 0.1% error.
 *
 * ── Pipeline position ─────────────────────────────────────────────────────────
 *
 *   Call AFTER velocity advection (stepAdvectVelocityRK2) and BEFORE force injection.
 *   Stam "Stable Fluids" stage order: advect → diffuse → force → project.
 *
 * @param viscosity        Kinematic viscosity ν ∈ [0, ∞). 0 = skip. 1e-4 = thick gas.
 * @param dt               Timestep scalar — same value used in advection pass.
 * @param iterations       Number of Jacobi iterations. 20 for desktop, 10 for mobile.
 */
export function stepDiffuseVelocity(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  viscosity: number,
  dt: number,
  iterations: number
): void {
  // ── Early-out: inviscid case — skip all GPU work ──────────────────────────
  // At viscosity=0, diffusion has no effect. Skipping saves N full-texture passes.
  if (viscosity <= 0 || iterations <= 0) return;

  // ── Precompute Jacobi parameters (CPU side) ───────────────────────────────
  // α = 1/(ν·dt)  — large = low viscosity; approaches identity as α → ∞
  // rBeta = 1/(4+α) — Jacobi normalization denominator (reciprocal)
  // Precomputed here to avoid redundant per-fragment division in the GLSL shader.
  const alpha = 1.0 / (viscosity * dt);
  const rBeta = 1.0 / (4.0 + alpha);

  const texelSizeX = 1.0 / state.width;
  const texelSizeY = 1.0 / state.height;

  // ── Step 1: Copy pre-diffusion velocity → state.divergence (fixed source) ──
  //
  // The Jacobi solver needs the original (pre-diffusion) velocity as the fixed
  // RHS term x_0, separate from the iterating x_k buffer.
  //
  // Mechanism: borrow the generic ADVECT shader with dt=0.0 and dissipation=1.0.
  //   uvBack = v_uv - vel * texelSize * 0.0  =  v_uv   (zero offset = passthrough)
  //   output = texture(u_source, v_uv) * 1.0  =  source (exact copy)
  //
  // Safety: state.divergence is used ONLY after stepDivergence() writes into it.
  // In the standard pipeline: diffuse → force → divergence → pressure → project.
  // At the time diffusion runs, divergence holds stale data from the previous frame
  // — harmless, since we unconditionally overwrite it here.
  {
    const copyPass = progs.advect;
    const readVel = getReadTarget(state.velocity);

    renderToTarget(
      gl, quad, copyPass.prog, copyPass.aPos,
      state.divergence.fbo, state.width, state.height
    );

    bindTexUnit(gl, readVel.texture, 0, copyPass.uSource);   // source = velocity to copy
    bindTexUnit(gl, readVel.texture, 1, copyPass.uVelocity); // velocity (for uvBack; unused at dt=0)
    gl.uniform2f(copyPass.uTexelSize, texelSizeX, texelSizeY);
    gl.uniform1f(copyPass.uDt, 0.0);          // dt=0 → uvBack = v_uv → passthrough
    gl.uniform1f(copyPass.uDissipation, 1.0); // no fade — exact copy

    gl.bindVertexArray(quad.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
    // No ping-pong swap — divergence is a single scratch target
  }

  // ── Step 2: Jacobi iteration loop (N iterations, ping-pong velocity) ─────
  //
  // Each iteration:
  //   READ  from velocity.read  (x_k — current iterate)
  //   WRITE to   velocity.write (x_{k+1})
  //   SWAP velocity ping-pong
  //
  // state.divergence holds x_0 (fixed source) for all N iterations.
  // After N iterations, velocity.read = x_N ≈ diffused velocity.
  {
    const p = progs.diffuseVelocity;

    for (let i = 0; i < iterations; i++) {
      const readVel  = getReadTarget(state.velocity);
      const writeVel = getWriteTarget(state.velocity);

      renderToTarget(
        gl, quad, p.prog, p.aPos,
        writeVel.fbo, state.width, state.height
      );

      bindTexUnit(gl, readVel.texture,          0, p.uVelocity); // x_k (iterating)
      bindTexUnit(gl, state.divergence.texture, 1, p.uSource);   // x_0 (fixed RHS)
      gl.uniform2f(p.uTexelSize, texelSizeX, texelSizeY);
      gl.uniform1f(p.uAlpha, alpha);   // α = 1/(ν·dt)  — configurable viscosity param
      gl.uniform1f(p.uRBeta, rBeta);   // 1/(4+α)       — configurable normalization

      gl.bindVertexArray(quad.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);

      // Swap: what we just wrote becomes the new read buffer for the next iteration
      swapPingPong(state.velocity);
    }
  }

  // After N iterations, velocity.read contains the diffused velocity u_new.
  // The caller proceeds to force injection and projection unchanged.
}

// ─── Full solver step ─────────────────────────────────────────────────────────

/** Parameters controlling the NS solver behavior per frame. */
export interface SolverParams {
  /** Timestep — how many grid cells the fluid moves per step. Default 0.5 */
  dt: number;
  /** Velocity dissipation — energy lost per step [0.98–1.0]. Default 0.998 */
  velocityDissipation: number;
  /** Dye dissipation — dye fading per step [0.98–1.0]. Default 0.995 */
  dyeDissipation: number;
  /** Pressure Jacobi iterations per frame [20–40]. Default 30 */
  pressureIterations: number;
  /** Vorticity confinement strength [0.1–0.5]. Default 0.3 */
  confinementEpsilon: number;
}

export const DEFAULT_SOLVER_PARAMS: SolverParams = {
  dt: 0.5,
  velocityDissipation: 0.998,
  dyeDissipation: 0.995,
  pressureIterations: 30,
  confinementEpsilon: 0.30,
};

/**
 * Runs one complete NS solver frame:
 *   1. Advect velocity
 *   2. Compute vorticity → apply confinement
 *   3. Compute divergence → Jacobi pressure solve → project
 *   4. Advect dye
 *
 * External forces (mouse) are applied separately via stepApplyForce /
 * stepInjectDye before or after this function.
 */
export function stepSolverFrame(
  gl: WebGL2RenderingContext,
  progs: SolverPrograms,
  quad: SolverQuad,
  state: FluidState,
  params: SolverParams
): void {
  const { dt, velocityDissipation, dyeDissipation, pressureIterations, confinementEpsilon } = params;

  // 1. Advect velocity (self-advection) — RK2 for reduced numerical dissipation
  //    Preserves vortex structures (Great Red Spot, lava blobs) far longer
  //    than 1st-order Euler by following curved streamlines more accurately.
  stepAdvectVelocityRK2(gl, progs, quad, state, dt, velocityDissipation);

  // 2. Vorticity confinement (preserves rotating structures)
  stepVorticity(gl, progs, quad, state);
  stepVorticityConfinement(gl, progs, quad, state, confinementEpsilon, dt);

  // 3. Divergence → pressure solve → project (makes field incompressible)
  stepDivergence(gl, progs, quad, state);
  stepPressureSolve(gl, progs, quad, state, pressureIterations);
  stepProject(gl, progs, quad, state);

  // 4. Advect dye — MacCormack 2nd-order scheme (Sub-AC 3.1c)
  //    Two passes: predictor (standard SL → dyeTemp) + corrector (error-correct + clamp → dye)
  //    Preserves dye saturation and blob boundaries far longer than 1st-order Euler.
  stepAdvectDyeMacCormack(gl, progs, quad, state, dt, dyeDissipation);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
