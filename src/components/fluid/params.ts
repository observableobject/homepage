/**
 * params.ts — Navier-Stokes Fluid Simulation Configuration
 *
 * Sub-AC 2b-ii Jupiter-storm horizontal banding calibration:
 *   - velocityDissipation 0.9975 → momentum lasts ~8s at 60fps (up from 0.997)
 *   - densityDissipation  0.9995 → dye persists ~10s before halving
 *   - densityDiffusion    0.0   → crisp band boundaries
 *   - curl / confinementEpsilon 0.38 → strong vortex retention, GRS-scale eddies
 *   - buoyancy            0.0   → no vertical convection (horizontal banding dominates)
 *   - viscosity           8e-5  → gas-giant inviscid regime; shear layers stay sharp
 *
 * Design targets (visual): Jupiter storm bands, layered shear flow, stable vortex retention.
 * Horizontal banding from near-zonal Mode 0 stream function + strongly zonal anchor forces.
 *
 * Key contrast to prior "lava-lamp" aesthetic (Sub-AC 2b-i):
 *   Lava lamp: buoyancy=1.2, curl=0.18, viscosity=2.5e-4 → vertical blobs
 *   Jupiter:   buoyancy=0.0, curl=0.38, viscosity=8e-5  → horizontal bands + stable vortices
 */

export type PaletteIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const PALETTE_COUNT = 7 as const;
/** Default palette: Jovian (index 0) */
export const DEFAULT_PALETTE_INDEX: PaletteIndex = 0;

// ─── Configuration Interface ──────────────────────────────────────────────────

export interface FluidConfig {
  // ── Grid resolution ──────────────────────────────────────────────────────
  /** Velocity / pressure solver grid width (pixels). */
  simWidth: number;
  /** Velocity / pressure solver grid height (pixels). */
  simHeight: number;
  /** Dye texture width — can be higher than sim for visual smoothness. */
  dyeWidth: number;
  /** Dye texture height. */
  dyeHeight: number;

  // ── SUB-AC 3a: Thick-gas parameters ──────────────────────────────────────

  /**
   * Velocity dissipation factor applied each advection step.
   *
   * Controls how long fluid momentum persists:
   *   1.000 = infinite (no decay — unstable over time)
   *   0.999 = gas-giant; 60% momentum after 1 s, 37% after 1.7 s
   *   0.995 = thick gas; 60% after 1.67 s   ← TARGET
   *   0.980 = heavy liquid; 60% after 0.42 s
   *   0.950 = water-like; 60% after 0.17 s  ← explicitly avoided
   *   0.900 = snappy/thin; snaps back immediately ← explicitly avoided
   *
   * At 60 fps, frame dt ≈ 16 ms.
   * 0.995^60 ≈ 0.74 → ~74% momentum retained after 1 second.
   */
  velocityDissipation: number;

  /**
   * Dye spatial diffusion per advection step (Gaussian spread factor).
   *
   * 0.0 = no spatial spreading; crisp sharp blob boundaries (lava lamp)
   * 0.5 = heavy fog; blobs bleed into each other immediately
   *
   * Target: 0.0 — sharp colour regions.  Numerical diffusion from
   * bilinear sampling already introduces a gentle implicit smoothing.
   */
  densityDiffusion: number;

  /**
   * Dye intensity decay multiplier applied each frame.
   *
   * Controls how long injected colour remains visible:
   *   0.999 = ~7 s before 50% fade (lava lamp)  ← TARGET
   *   0.995 = ~2.3 s
   *   0.990 = ~1.15 s
   *
   * At 60 fps: 0.999^420 ≈ 0.65 → 65% dye remains after 7 s.
   */
  densityDissipation: number;

  /**
   * Vorticity confinement strength (dimensionless multiplier).
   *
   * Amplifies existing curl in the velocity field to counteract
   * numerical dissipation and maintain spinning eddies.
   *
   *   0   = no confinement; vortices decay in seconds
   *  15   = gentle swirl; mild persistent eddies
   *  30   = strong; visible long-lived vortex structures
   *  40   = very strong; Jupiter Great Red Spot scale ← TARGET
   *  60+  = aggressive; may cause numerical instability
   *
   * This is the primary driver of the "always-moving hypnotic" aesthetic.
   */
  curl: number;

  /**
   * Buoyancy force per unit of warm–cool dye temperature differential.
   *
   * Positive buoyancy: warm dye (R channel) rises, cool dye (G) sinks.
   * Creates lava-lamp convection cells without any user interaction.
   *
   *   0.0 = no buoyancy; fluid flows only from velocity
   *   0.8 = gentle convection
   *   1.2 = lava-lamp convection  ← TARGET
   *   2.0 = vigorous bubbling
   */
  buoyancy: number;

  /**
   * Kinematic viscosity ν — controls velocity diffusion per solver step.
   *
   * Physical meaning: rate at which momentum spreads across the fluid.
   * Lower = thicker gas (Jupiter, lava lamp); Higher = honey/glycerin.
   *
   * Jacobi parameter α = 1/(ν·dt).  Large α (small ν) means diffusion barely
   * changes the velocity field — the iteration quickly converges to the source.
   *
   *   0.0   = inviscid — skip diffusion entirely (best performance)
   *   1e-5  = gas giant / outer atmosphere — nearly imperceptible smoothing
   *   1e-4  = thick gas — removes grid-scale aliasing without damping vortices
   *   1e-3  = moderately viscous — visible diffusion of sharp velocity gradients
   *   1e-2  = glycerin-like — heavy damping of sub-grid oscillations
   *
   * Sub-AC 3.2 target: 1e-4 (desktop), 1e-4 (mobile) — mild noise suppression.
   */
  viscosity: number;

  /**
   * Number of Jacobi iterations for the viscous diffusion solver.
   *
   * Each iteration is one full-texture render pass (GPU cost ≈ pressureIterations).
   * More iterations → more accurate diffusion solution.
   *
   *   0  = skip diffusion entirely (same as viscosity = 0)
   *   10 = good approximation; sufficient for low-ν (thick gas) regime
   *   20 = accurate for moderate ν; < 1% residual error ← TARGET desktop
   *   30 = near-exact; useful for high ν (glycerin) validation
   *
   * At very low viscosity (ν = 1e-4), α = 1/(1e-4·1.0) = 10000.
   * With α >> 4, convergence is extremely fast — even 5 iterations is accurate.
   * Increasing iterations beyond ~20 gives diminishing returns at low ν.
   */
  diffusionIterations: number;

  /**
   * Number of Jacobi iterations for the pressure Poisson solver.
   *
   * More iterations → more divergence-free velocity → smoother flow.
   *   10 = fast but slightly compressible
   *   20 = good balance
   *   30 = high quality  ← TARGET desktop
   *   15 = acceptable mobile  ← TARGET mobile
   */
  pressureIterations: number;

  /**
   * Splat radius for interactions, aspect-ratio-corrected UV fraction.
   * Larger → broad sweeping forces (gas-like).
   * Target: 0.28 desktop, 0.32 mobile (coarser grid needs bigger touch).
   */
  splatRadius: number;

  /**
   * Magnitude of auto-stir velocity injections (UV / frame units).
   * Background stirring keeps the simulation alive without interaction.
   * Target: gentle enough not to overwhelm user splats (≈0.00015).
   */
  autoSplatForce: number;

  /**
   * Angular velocity of orbiting auto-stir points (radians / ms).
   * Target: ≈ 1 full orbit per 90 seconds (imperceptibly slow drift).
   */
  autoSplatAngularVelocity: number;
}

// ─── Desktop Configuration ────────────────────────────────────────────────────

/**
 * Desktop: full resolution, high quality, all effects enabled.
 * Tuned for the "thick gas / Jupiter atmosphere" aesthetic.
 */
export const DESKTOP_CONFIG: FluidConfig = {
  simWidth:  512,
  simHeight: 512,
  dyeWidth:  1024,
  dyeHeight: 1024,

  // ── SUB-AC 2b-ii JUPITER-STORM HORIZONTAL BANDING PARAMETERS ──────────────
  velocityDissipation: 0.9975, // momentum lasts ~8 s — zonal jets coast horizontally
  densityDiffusion:    0.0,    // no spatial spread — crisp band boundaries
  densityDissipation:  0.9995, // dye persists ~10 s — bands stay vivid
  curl:                0.38,   // confinementEpsilon — stable band-boundary vortices
  buoyancy:            0.0,    // no vertical convection — horizontal banding dominates

  // ── SUB-AC 2b-ii: Viscosity diffusion (gas-giant inviscid regime) ────────
  // Jupiter regime: ν=8e-5 barely affects the velocity field (α=12500 >> 4),
  // only removing sub-pixel grid-noise aliasing. Shear layers between bands
  // remain sharp, matching the observed planetary-scale jet structure.
  viscosity:           8e-5,   // kinematic viscosity ν — gas-giant inviscid regime
  diffusionIterations: 20,     // Jacobi iterations — still converges in <5 at ν=8e-5

  pressureIterations:  30,    // high-quality incompressibility
  splatRadius:         0.28,

  // Auto-stir: 3 orbiting stir points, slow and continuous
  autoSplatForce:            0.00015,
  autoSplatAngularVelocity:  Math.PI * 2 / 90000, // 1 orbit per 90 s
};

// ─── Mobile Configuration ─────────────────────────────────────────────────────

/**
 * Mobile: reduced resolution and fewer iterations for acceptable performance.
 * Same aesthetic parameters — same thick-gas feel, lower fidelity.
 */
export const MOBILE_CONFIG: FluidConfig = {
  ...DESKTOP_CONFIG,

  simWidth:  192,
  simHeight: 192,
  dyeWidth:  512,
  dyeHeight: 512,

  // Mobile diffusion: same viscosity, fewer iterations (convergence still good at low ν)
  diffusionIterations: 10,      // fewer diffusion iterations on mobile

  pressureIterations: 15,       // fewer Jacobi iterations
  splatRadius:        0.32,     // larger relative touch area on coarser grid

  // Slightly stronger stir on mobile — coarser grid loses energy faster
  autoSplatForce: 0.0002,
};

// ─── Auto-stir Dye Colours ────────────────────────────────────────────────────

/**
 * Each auto-stir orbit point injects dye of a specific warm/cool ratio.
 * [warmDye, coolDye] values → RG channels of the dye texture.
 *
 * Creates the Jupiter banding effect: alternating warm (ochre/orange)
 * and cool (brown/indigo) dye regions flowing past each other.
 */
export const AUTO_STIR_COLORS: readonly [number, number][] = [
  [0.90, 0.10], // Warm — storm band, ochre-orange
  [0.12, 0.88], // Cool — deep band, indigo-brown
  [0.55, 0.45], // Mixed — cream mid-tone, equatorial zone
] as const;

/**
 * Orbital radius of auto-stir points as a fraction of min(width, height).
 * 0.22 places stir points at 22% out from centre.
 */
export const AUTO_STIR_RADIUS = 0.22;

/**
 * Number of auto-stir orbital points (one per colour entry above).
 * Points are evenly spaced at 2π/N angular offsets.
 */
export const AUTO_STIR_COUNT = AUTO_STIR_COLORS.length;
