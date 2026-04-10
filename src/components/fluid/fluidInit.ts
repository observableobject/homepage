/**
 * fluidInit.ts — CPU-side initial conditions for Navier-Stokes fluid simulation
 *
 * Generates Float32Array data for the initial GPU texture uploads.
 * Two fields are seeded here:
 *   1. Velocity field  — large-scale rotational vortices (Sub-AC 2a: visible from frame 0)
 *   2. Dye field       — Jupiter-band / lava-lamp color blobs
 *
 * ─── Velocity initialization strategy ────────────────────────────────────────
 *
 * We superpose N Gaussian vortices, each defined by:
 *   center (cx, cy)  — normalized [0, 1]
 *   σ (sigma)        — Gaussian width in normalized units (wide = gentle rotation)
 *   ω (omega)        — angular velocity in radians/second
 *
 * Gaussian vortex tangential velocity (avoids singularity at r=0):
 *   r²  = (x−cx)² + (y−cy)²        (normalized units)
 *   envelope = exp(−r²/(2σ²))      (Gaussian; peaks 1.0 at center)
 *   ux  = −(y−cy) · ω · envelope · gridHeight   [grid-cells/sec]
 *   uy  = +(x−cx) · ω · envelope · gridWidth    [grid-cells/sec]
 *
 * Derivation: for a vortex at (cx,cy) with angular velocity ω, the
 * tangential velocity at radius r is v_t = ω·r. In normalized coordinates,
 * r_cells = r_norm × gridSize. The tangential direction (CCW) is
 * (-dy/r_norm, dx/r_norm). Therefore:
 *   ux = -(dy/r_norm) × ω × r_norm × gridH = -dy × ω × gridH
 *   uy = +(dx/r_norm) × ω × r_norm × gridW = +dx × ω × gridW
 * The r_norm cancels, eliminating the singularity. The Gaussian envelope
 * concentrates the rotation within radius σ and smoothly attenuates beyond.
 *
 * ─── Units and CFL stability ─────────────────────────────────────────────────
 *
 * Velocity is stored in grid-cells/step (DT=1.0 units). The advection shader:
 *   prevUV = v_uv − vel × texelSize × dt
 * where dt=1.0 (DT constant), texelSize=1/gridSize.
 *
 * CFL condition at DT=1.0: |vel| × DT ≤ 1 grid cell per step
 *   → |vel| ≤ 1.0 grid-cell/step  (MAX_VEL=0.95 for 5% safety margin)
 *
 * Pixels displaced per frame = |vel| / gridSize × screenW:
 *   For vel = 0.696 cells/step: 0.696/512 = 0.00136 UV/step
 *   → 0.00136 × 60fps × 1920px ≈ 157 px/sec → visible majestic sweep ✓
 *
 * Target: 0.5–1.0 pixels/frame for "visible from frame 0" slow vortex rotation.
 *
 * ─── "Low Reynolds number, wide curl radius" interpretation ──────────────────
 *
 * Low Re: wide σ (0.30+) → large-radius, gradual rotation (no turbulence)
 * Wide curl: σ fills 30–60% of domain → rotation visible across the full screen
 * Slow ω: 0.40–0.60 rad/sec → one rotation every 10–16 seconds (stately pace)
 *
 * ─── Vortex layout ───────────────────────────────────────────────────────────
 *
 *   (0,1)─────────────────(1,1)
 *     │   [B] CW σ=0.20    │
 *     │    ●               │
 *     │     [A] CCW σ=0.32 │   ← Primary GRS analog (large, dominant)
 *     │          ●         │
 *     │              ● [C] │   ← Secondary CW eddy (southern analog)
 *     │          CW σ=0.18 │
 *   (0,0)─────────────────(1,0)
 *
 * Signs: positive ω → CCW, negative ω → CW.
 */

// ─── Vortex descriptor ─────────────────────────────────────────────────────────

interface Vortex {
  /** Center X in normalized [0, 1] */
  cx: number;
  /** Center Y in normalized [0, 1] */
  cy: number;
  /**
   * Gaussian half-width in normalized units.
   * σ = 0.30 means velocity reaches 1/e of peak at 30% of domain width.
   * Larger σ → larger radius, wider rotation.
   */
  sigma: number;
  /**
   * Angular velocity in grid-cells/step (DT=1.0 units).
   * Positive = CCW, negative = CW.
   *
   * CFL stability: peak velocity = |ω| × σ × exp(-0.5) × gridSize
   *   must satisfy peak ≤ MAX_VEL = 0.95 grid-cells/step.
   * With σ=0.32, gridSize=512:
   *   safe max |ω| ≈ 0.95 / (0.32 × exp(-0.5) × 512) ≈ 0.0095
   */
  omega: number;
}

// ─── Vortex configuration ──────────────────────────────────────────────────────

/**
 * Solver timestep constant — must match DT in FluidScene.tsx.
 * Used for CFL-aware velocity clamping.
 *
 * Sub-AC 3a: DT=1.0 (dimensionless scale). Velocity is stored in grid-cells
 * per simulation step (not per second). Displacement per step:
 *   uvBack = v_uv − vel × texelSize × DT = v_uv − vel × (1/512) × 1.0
 *
 * CFL limit at DT=1.0: max |vel| = 1.0 grid-cell/step (MAX_VEL below).
 *
 * Omega values below are scaled to produce velocities in [0, MAX_VEL]:
 *   old_omega (g.c./sec) × DT_old (0.016) = new_omega (g.c./step)
 *   Example: omega=0.45 × 0.016 = 0.0072 ≈ 0.007 (see primary vortex).
 */
const DT = 1.0;

/**
 * Vortex layout tuned for Jupiter / lava-lamp aesthetic:
 *   - One dominant CCW vortex (GRS analog) filling ~60% of domain
 *   - Two counter-rotating CW eddies (Jovian band structure)
 *   - Small CCW trailing eddy (typical GRS wake phenomenon)
 *
 * Omega values in grid-cells/step (DT=1.0 units):
 *   Primary ω=0.007 → peak vel ≈ 0.007 × 0.32 × 512 × 0.607 = 0.696 g.c./step
 *   → displacement = 0.696 × (1/512) ≈ 0.00136 UV/step → 0.082 UV/sec at 60fps
 *   → ~8% of domain width per second: stately, gas-giant sweep. ✓
 */
const VORTEX_CONFIG: Vortex[] = [
  // ─── Primary vortex: Jupiter Great Red Spot analog ──────────────────────
  // Large CCW anticyclone centered slightly left of screen center.
  // σ=0.32 → rotation fills 64% of domain. ω=0.007 → 0.696 g.c./step peak.
  // Displacement ≈ 0.00136 UV/step → 0.082 UV/sec → full rotation ~77 s (stately).
  { cx: 0.42, cy: 0.48, sigma: 0.32, omega: 0.007 },

  // ─── Upper-left eddy: counter-rotating (CW) ─────────────────────────────
  { cx: 0.20, cy: 0.73, sigma: 0.18, omega: -0.005 },

  // ─── Lower-right eddy: counter-rotating (CW) ────────────────────────────
  { cx: 0.76, cy: 0.27, sigma: 0.16, omega: -0.004 },

  // ─── Trailing CCW eddy: GRS wake vortex ─────────────────────────────────
  { cx: 0.80, cy: 0.72, sigma: 0.11, omega: 0.003 },
];

// ─── CFL safety limit for initial velocity upload ─────────────────────────────

/**
 * Maximum velocity magnitude in grid-cells/step.
 *
 * CFL condition at DT=1.0: |vel| × DT ≤ 1.0 grid cell per step.
 * → max |vel| = 1.0 / DT = 1.0 / 1.0 = 1.0 grid-cell/step.
 *
 * Set to 0.95 for a 5% safety margin below the strict CFL limit.
 * Overlapping vortex centers may briefly exceed this; clamped here.
 */
const MAX_VEL = 0.95; // grid-cells/step, CFL-safe for DT=1.0

// ─── Velocity field generation ─────────────────────────────────────────────────

/**
 * Generates the initial velocity field as a Float32Array for RGBA32F upload.
 *
 * Layout (per RGBA32F texel):
 *   R = ux (x-velocity, grid-cells/second)
 *   G = uy (y-velocity, grid-cells/second)
 *   B = 0 (reserved)
 *   A = 0 (reserved)
 *
 * The field is the superposition of all VORTEX_CONFIG Gaussian vortices.
 * After upload to the GPU, the NS solver will immediately advect the dye
 * field, making the rotational structure visible from the first frame.
 *
 * Visible from frame 0:
 *   The dye is initialized with Jupiter-like bands and GRS blob.
 *   With the velocity field seeded here, the dye begins moving along
 *   the vortex streamlines from the very first solver step.
 *   At the calibrated ω values, the primary vortex moves ~0.00136 UV/step
 *   ≈ 157px/sec on a 1920px screen — clearly perceptible within 10-20 frames.
 *
 * @param width  - Simulation grid width in texels (256 mobile, 512 desktop)
 * @param height - Simulation grid height in texels
 */
export function generateVelocityField(
  width: number,
  height: number
): Float32Array {
  const data = new Float32Array(width * height * 4);

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      // Normalized position in [0, 1] (row 0 = bottom, WebGL UV convention)
      const xn = col / width;
      const yn = row / height;

      let ux = 0.0;
      let uy = 0.0;

      for (const v of VORTEX_CONFIG) {
        const dx = xn - v.cx;  // normalized displacement from vortex center
        const dy = yn - v.cy;
        const r2 = dx * dx + dy * dy;
        const sigma2 = v.sigma * v.sigma;

        // Gaussian envelope: 1.0 at center, decays to 1/e at r=σ, ~0 beyond 3σ
        const envelope = Math.exp(-r2 / (2.0 * sigma2));

        // Tangential velocity (CCW for ω>0, CW for ω<0):
        //   ux = -dy × ω × envelope × height  [grid-cells/sec]
        //   uy = +dx × ω × envelope × width   [grid-cells/sec]
        //
        // The height/width scaling converts from normalized-coordinate differences
        // to grid-cell distances (since dy is normalized but output must be in cells).
        ux += -dy * v.omega * envelope * height;
        uy += dx * v.omega * envelope * width;
      }

      // Clamp to CFL-safe velocity magnitude.
      // Computes magnitude-based clamping (preserves direction under clamp).
      const mag = Math.sqrt(ux * ux + uy * uy);
      if (mag > MAX_VEL) {
        const scale = MAX_VEL / mag;
        ux *= scale;
        uy *= scale;
      }

      const i = (row * width + col) * 4;
      data[i + 0] = ux;
      data[i + 1] = uy;
      data[i + 2] = 0.0;
      data[i + 3] = 0.0;
    }
  }

  return data;
}

// ─── Dye field generation ──────────────────────────────────────────────────────

/**
 * Generates the initial dye field as a Float32Array for RGBA32F upload.
 *
 * The dye encodes the visual starting state:
 *   - 4-5 horizontal bands (Jupiter-like zones and belts)
 *   - Gaussian blobs at vortex centers (GRS core, eddy cores)
 *   - Subtle noise texture for organic appearance
 *
 * RGB channels carry raw color intensities; the display shader maps these
 * through the active palette (Jupiter/Lava/Abyss). The palette transform
 * enriches the colors — the raw dye values just need meaningful contrast.
 *
 * A is 1.0 (fully present dye; dissipation fades it over time but starts full).
 *
 * @param width  - Simulation grid width in texels
 * @param height - Simulation grid height in texels
 */
export function generateDyeField(
  width: number,
  height: number
): Float32Array {
  const data = new Float32Array(width * height * 4);

  // ── Band structure ───────────────────────────────────────────────────────────
  // N_BANDS alternating warm/cool bands from bottom to top.
  // Non-integer creates a pleasant asymmetry matching real Jupiter imagery.
  const N_BANDS = 4.5;

  // ── Gaussian dye blobs at vortex centers ────────────────────────────────────
  // These correspond to the vortex positions in VORTEX_CONFIG.
  // The blob colors are in [R, G, B] raw space; palette maps them to screen color.
  interface DyeBlob {
    cx: number; cy: number;
    sigma: number;    // blob radius in normalized units
    r: number; g: number; b: number;  // raw dye color (mapped by palette)
    intensity: number;  // blend weight [0, 1]
  }

  const DYE_BLOBS: DyeBlob[] = [
    // Primary GRS core — deep warm orange-red, high contrast against bands
    { cx: 0.42, cy: 0.48, sigma: 0.17, r: 0.95, g: 0.35, b: 0.08, intensity: 0.88 },
    // Upper-left eddy — cooler tone (the "zone" color)
    { cx: 0.20, cy: 0.73, sigma: 0.11, r: 0.65, g: 0.55, b: 0.80, intensity: 0.70 },
    // Lower-right eddy — warm amber
    { cx: 0.76, cy: 0.27, sigma: 0.10, r: 0.88, g: 0.60, b: 0.18, intensity: 0.65 },
    // Trailing small eddy — pale yellow-white
    { cx: 0.80, cy: 0.72, sigma: 0.07, r: 0.90, g: 0.85, b: 0.55, intensity: 0.50 },
  ];

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const xn = col / width;
      const yn = row / height;

      // ── Horizontal band base ───────────────────────────────────────────────
      // Sine wave creates alternating dark/light bands.
      // bandValue ∈ [0.05, 0.95] — never fully black or white for rich palette.
      const bandValue = 0.5 + 0.45 * Math.sin(yn * Math.PI * 2.0 * N_BANDS);

      // Band-based raw RGB: warm (high R, low B) for bright bands, cool (low R, high B) for dark
      let r = bandValue * 0.70 + 0.06;
      let g = bandValue * 0.33 + 0.06;
      let b = (1.0 - bandValue) * 0.42 + 0.07;

      // ── Blob overlay ─────────────────────────────────────────────────────────
      for (const blob of DYE_BLOBS) {
        const dx = xn - blob.cx;
        const dy = yn - blob.cy;
        const r2 = dx * dx + dy * dy;
        const s2 = blob.sigma * blob.sigma;
        const w = blob.intensity * Math.exp(-r2 / (2.0 * s2));

        // Smooth blend: blob color fades into band color at edges
        r = r * (1.0 - w) + blob.r * w;
        g = g * (1.0 - w) + blob.g * w;
        b = b * (1.0 - w) + blob.b * w;
      }

      // ── Subtle deterministic noise (no random — deterministic = reproducible) ─
      // Trig-hash creates smooth organic texture variation without imports.
      const nx = Math.sin(col * 0.618 + row * 1.414) * Math.cos(col * 1.732 - row * 0.577);
      const noiseAmp = 0.025;
      r = Math.max(0.02, Math.min(0.98, r + nx * noiseAmp));
      g = Math.max(0.02, Math.min(0.98, g + nx * noiseAmp * 0.7));
      b = Math.max(0.02, Math.min(0.98, b + nx * noiseAmp * 0.5));

      const i = (row * width + col) * 4;
      data[i + 0] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 1.0;
    }
  }

  return data;
}

// ─── Zero field utility ────────────────────────────────────────────────────────

/**
 * Generates a zeroed RGBA32F field (for pressure, divergence, vorticity scratch).
 * @param width  - Grid width in texels
 * @param height - Grid height in texels
 */
export function generateZeroField(width: number, height: number): Float32Array {
  return new Float32Array(width * height * 4);
}
