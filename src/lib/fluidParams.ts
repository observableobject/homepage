/**
 * fluidParams.ts — Per-Sector Fluid Simulation Parameters
 *
 * Defines the `FluidParams` type — the subset of Navier-Stokes simulation
 * parameters that vary per sector.  Every sector in the 5×5 grid gets a
 * unique `FluidParams` derived deterministically from its seed (via
 * `sectorSeed` / `sectorSubRng`).  Invariant structural parameters (grid
 * resolution, iteration counts, splat radius) live in `FluidConfig`
 * (src/components/fluid/params.ts) and are not repeated here.
 *
 * ## Design principles
 *
 *   - **Standalone** — no imports from FluidConfig or WebGL internals.
 *     Any consuming module (sector data model, GPU solver, UI labels) can
 *     import `FluidParams` without pulling in renderer dependencies.
 *
 *   - **Annotated ranges** — every field carries `@min`, `@max`, and
 *     `@default` JSDoc tags that are the authoritative source of truth for
 *     procedural generation bounds.  The seed-to-params derivation function
 *     MUST stay within these bounds.
 *
 *   - **Named sub-seed slots** — the derivation order is locked to the
 *     `SUB_SEED` constants in `sectorSeed.ts`.  Adding a new field here
 *     requires a matching `SUB_SEED` entry; removing one requires a
 *     tombstone comment to preserve existing sector appearances.
 *
 * ## Terminology
 *
 *   - **viscosity** (`ν`) — kinematic viscosity, controls momentum diffusion.
 *     Low values = thin gas; high values = glycerin-like damping.
 *     Matches the `viscosity` field of `FluidConfig`.
 *
 *   - **turbulence** — vorticity confinement strength (`curl` in the solver).
 *     Amplifies existing curl to counteract numerical dissipation and
 *     maintain spinning eddies.  Higher values → more chaotic, energetic flow.
 *     Matches the `curl` field of `FluidConfig`.
 *
 * @module
 */

// ─── Core Type ────────────────────────────────────────────────────────────────

/**
 * Per-sector fluid simulation parameters.
 *
 * Describes how the Navier-Stokes solver behaves in a specific grid sector.
 * Values are deterministically derived from the sector's 32-bit seed and
 * must fall within the documented `@min` / `@max` bounds.
 *
 * All numeric fields are dimensionless simulation-space values unless a
 * physical unit is noted in the field's JSDoc.
 *
 * @example
 * ```ts
 * import type { FluidParams } from '@/lib/fluidParams';
 * import { DEFAULT_FLUID_PARAMS }   from '@/lib/fluidParams';
 * import { sectorSubRng }           from '@/lib/sectorSeed';
 *
 * function deriveFluidParams(col: number, row: number): FluidParams {
 *   return {
 *     viscosity:          sectorSubRng(col, row, 'FLUID_VISCOSITY').range(FLUID_PARAM_RANGES.viscosity.min,  FLUID_PARAM_RANGES.viscosity.max),
 *     turbulence:         sectorSubRng(col, row, 'FLUID_CURL').range(FLUID_PARAM_RANGES.turbulence.min, FLUID_PARAM_RANGES.turbulence.max),
 *     velocityDissipation:sectorSubRng(col, row, 'FLUID_DISSIPATION').range(FLUID_PARAM_RANGES.velocityDissipation.min, FLUID_PARAM_RANGES.velocityDissipation.max),
 *     densityDissipation: sectorSubRng(col, row, 'FLUID_DENSITY').range(FLUID_PARAM_RANGES.densityDissipation.min, FLUID_PARAM_RANGES.densityDissipation.max),
 *     buoyancy:           sectorSubRng(col, row, 'FLUID_BUOYANCY').range(FLUID_PARAM_RANGES.buoyancy.min, FLUID_PARAM_RANGES.buoyancy.max),
 *   };
 * }
 * ```
 */
export interface FluidParams {
  // ── Viscosity ─────────────────────────────────────────────────────────────

  /**
   * Kinematic viscosity `ν` — rate at which velocity momentum spreads
   * across the fluid via diffusion.
   *
   * **Unit**: m²/s (simulation-space; dimensionless in the GPU solver).
   *
   * **Physical intuition**:
   *   - Low  `ν` → thin gas / outer atmosphere — shear layers stay sharp,
   *     vortex boundaries well-defined, long-lived eddies.
   *   - High `ν` → thick liquid — rapid velocity smoothing, eddies decay
   *     quickly, flow looks viscous / sluggish.
   *
   * **Solver note**: Jacobi diffusion pass uses `α = 1 / (ν · dt)`.
   * Very small `ν` (e.g. `1e-5`) converges in < 5 iterations.
   * At the upper bound (`5e-4`) the solver needs all 20 desktop iterations
   * for < 1% residual.
   *
   * @min     1e-5   — near-inviscid gas giant; imperceptible smoothing
   * @max     5e-4   — thick gas; visible but not glycerin-like damping
   * @default 8e-5   — Jupiter-storm baseline (home sector and fallback)
   */
  viscosity: number;

  /**
   * Vorticity confinement strength — amplifies existing curl in the velocity
   * field to counteract numerical dissipation and sustain spinning eddies.
   *
   * Also mapped as `curl` in `FluidConfig` / the GPU solver uniforms.
   * Named `turbulence` here to communicate intent to consuming UI layers
   * without exposing solver implementation terminology.
   *
   * **Physical intuition**:
   *   - Low  values → calm, laminar-ish flow; eddies decay within seconds.
   *   - High values → chaotic, energetic; persistent vortices, Jupiter GRS
   *     scale structures.  Very high values risk numerical blow-up.
   *
   * **Visual role**: This is the primary driver of sector personality.
   * A sector with high turbulence looks stormy and kinetic; low turbulence
   * looks serene and cloud-like.
   *
   * @min     0.10   — minimal confinement; nearly laminar flow
   * @max     0.55   — strong confinement; large persistent vortex structures
   * @default 0.38   — Jupiter-storm baseline (home sector and fallback)
   */
  turbulence: number;

  // ── Dissipation ───────────────────────────────────────────────────────────

  /**
   * Velocity dissipation factor applied each advection step.
   *
   * Controls how long fluid momentum persists after an impulse:
   *
   *   At 60 fps (frame dt ≈ 16 ms):
   *   - `0.9990` → ~50% momentum after ~11 s   (drifting gas clouds)
   *   - `0.9975` → ~50% momentum after  ~4.6 s (Jupiter-storm baseline)
   *   - `0.9950` → ~50% momentum after  ~2.3 s (snappier, more energetic)
   *
   * **Note**: values very close to `1.0` can accumulate energy without bound
   * if unchecked — stay within the documented `@max`.
   *
   * @min     0.990  — snappy momentum decay (~0.6 s to 50%)
   * @max     0.999  — very persistent; momentum lingers for ~11 s
   * @default 0.9975 — Jupiter-storm baseline
   */
  velocityDissipation: number;

  /**
   * Dye intensity decay multiplier applied each frame.
   *
   * Controls how long injected colour / density remains visible before fading:
   *
   *   At 60 fps:
   *   - `0.9999` → ~50% dye after ~23 s (extremely persistent)
   *   - `0.9995` → ~50% dye after  ~9.6 s (Jupiter-storm baseline)
   *   - `0.9990` → ~50% dye after  ~4.8 s (faster turnover)
   *   - `0.9980` → ~50% dye after  ~2.4 s (fast-fading, ethereal look)
   *
   * @min     0.996  — fast-fading dye; sector feels airy / ephemeral
   * @max     0.9998 — near-permanent; colour builds up to saturation
   * @default 0.9995 — Jupiter-storm baseline
   */
  densityDissipation: number;

  // ── Buoyancy ──────────────────────────────────────────────────────────────

  /**
   * Buoyancy force per unit warm–cool dye temperature differential.
   *
   * Positive buoyancy: warm dye (R channel) rises, cool dye (G channel) sinks.
   * Creates convection cells without user interaction, driving the autonomous
   * "alive" quality of each sector.
   *
   *   - `0.0` → no convection; flow purely from velocity impulses (horizontal
   *              zonal banding — Jupiter baseline)
   *   - `0.8` → gentle lava-lamp convection; soft rising blobs
   *   - `1.2` → vigorous convection; classic lava-lamp aesthetic
   *   - `2.0` → aggressive bubbling; may appear unstable
   *
   * @min     0.0    — no buoyancy; purely momentum-driven flow
   * @max     1.5    — strong convection; visible vertical thermal plumes
   * @default 0.0    — Jupiter-storm baseline (horizontal banding dominates)
   */
  buoyancy: number;
}

// ─── Value Ranges ─────────────────────────────────────────────────────────────

/**
 * Authoritative min / max / default bounds for each `FluidParams` field.
 *
 * The procedural derivation function (`deriveFluidParams` in the sector data
 * module) MUST clamp outputs to these ranges.  UI sliders / debug panels
 * should use these bounds for their extents.
 *
 * Structured as `{ [field]: { min, max, default } }` so consuming code can
 * reference bounds without duplicating magic numbers.
 *
 * @example
 * ```ts
 * const { min, max } = FLUID_PARAM_RANGES.viscosity;
 * const v = rng.range(min, max);
 * ```
 */
export const FLUID_PARAM_RANGES = {
  viscosity: {
    /** Near-inviscid gas giant; imperceptible smoothing. */
    min:     1e-5,
    /** Thick gas; visible but not glycerin-like damping. */
    max:     5e-4,
    /** Jupiter-storm baseline — home sector value. */
    default: 8e-5,
    /** Human-readable unit label for debug UIs. */
    unit:    'ν (sim-space)',
  },

  turbulence: {
    /** Minimal confinement; nearly laminar flow. */
    min:     0.10,
    /** Strong confinement; large persistent vortex structures. */
    max:     0.55,
    /** Jupiter-storm baseline — home sector value. */
    default: 0.38,
    /** Human-readable unit label for debug UIs. */
    unit:    'curl strength (dimensionless)',
  },

  velocityDissipation: {
    /** Snappy momentum decay (~0.6 s to 50%). */
    min:     0.990,
    /** Very persistent; momentum lingers for ~11 s. */
    max:     0.999,
    /** Jupiter-storm baseline. */
    default: 0.9975,
    unit:    'multiplier / frame',
  },

  densityDissipation: {
    /** Fast-fading dye; sector feels airy / ephemeral. */
    min:     0.996,
    /** Near-permanent; colour builds up to saturation. */
    max:     0.9998,
    /** Jupiter-storm baseline. */
    default: 0.9995,
    unit:    'multiplier / frame',
  },

  buoyancy: {
    /** No buoyancy; purely momentum-driven flow. */
    min:     0.0,
    /** Strong convection; visible vertical thermal plumes. */
    max:     1.5,
    /** Jupiter-storm baseline (horizontal banding dominates). */
    default: 0.0,
    unit:    'force / ΔT (dimensionless)',
  },
} as const satisfies Record<
  keyof FluidParams,
  { min: number; max: number; default: number; unit: string }
>;

/** Type of a single range entry — useful for generic helpers. */
export type FluidParamRange = (typeof FLUID_PARAM_RANGES)[keyof typeof FLUID_PARAM_RANGES];

// ─── Default Params ───────────────────────────────────────────────────────────

/**
 * Default `FluidParams` — matches the home sector / Jupiter-storm aesthetic.
 *
 * Used as:
 *   - Fallback when procedural derivation fails (e.g. seed = 0).
 *   - Baseline for the home sector [2, 2] (which intentionally uses defaults
 *     rather than seeded variation — pure fluid sim, no sector personality).
 *   - Reference values in unit tests.
 *
 * Every value equals the `default` entry in `FLUID_PARAM_RANGES`.
 */
export const DEFAULT_FLUID_PARAMS: Readonly<FluidParams> = {
  viscosity:           FLUID_PARAM_RANGES.viscosity.default,
  turbulence:          FLUID_PARAM_RANGES.turbulence.default,
  velocityDissipation: FLUID_PARAM_RANGES.velocityDissipation.default,
  densityDissipation:  FLUID_PARAM_RANGES.densityDissipation.default,
  buoyancy:            FLUID_PARAM_RANGES.buoyancy.default,
} as const;

// ─── Clamp Helper ─────────────────────────────────────────────────────────────

/**
 * Clamp every field of a `FluidParams` object to its documented `@min`/`@max`
 * bounds from `FLUID_PARAM_RANGES`.
 *
 * Call this as the last step of any procedural derivation function to
 * guarantee that GPU uniforms never receive out-of-range values.
 *
 * @param p  Raw (potentially unclamped) fluid params.
 * @returns  New `FluidParams` object with all fields within bounds.
 *
 * @example
 * ```ts
 * const raw  = deriveRawParams(col, row);
 * const safe = clampFluidParams(raw); // always safe to pass to GPU
 * ```
 */
export function clampFluidParams(p: FluidParams): FluidParams {
  const clamp = (v: number, min: number, max: number) =>
    Math.min(Math.max(v, min), max);

  return {
    viscosity:           clamp(p.viscosity,           FLUID_PARAM_RANGES.viscosity.min,           FLUID_PARAM_RANGES.viscosity.max),
    turbulence:          clamp(p.turbulence,          FLUID_PARAM_RANGES.turbulence.min,          FLUID_PARAM_RANGES.turbulence.max),
    velocityDissipation: clamp(p.velocityDissipation, FLUID_PARAM_RANGES.velocityDissipation.min, FLUID_PARAM_RANGES.velocityDissipation.max),
    densityDissipation:  clamp(p.densityDissipation,  FLUID_PARAM_RANGES.densityDissipation.min,  FLUID_PARAM_RANGES.densityDissipation.max),
    buoyancy:            clamp(p.buoyancy,            FLUID_PARAM_RANGES.buoyancy.min,            FLUID_PARAM_RANGES.buoyancy.max),
  };
}
