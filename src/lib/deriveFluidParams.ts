/**
 * deriveFluidParams.ts — Deterministic Fluid Parameter Derivation
 *
 * Pure function that maps a 32-bit sector seed to per-sector fluid simulation
 * parameters.  The derivation is:
 *
 *   1. Hash the base seed once per sub-system (via `subSeed`) so that
 *      viscosity and turbulence draw from orthogonal random streams.
 *   2. Run a single xorshift32 step to get a uniform 32-bit integer.
 *   3. Map that integer to [min, max) via linear interpolation.
 *   4. Clamp to ensure GPU uniforms always stay in range.
 *
 * ## Guarantees
 *
 *   - **Deterministic**: same seed → same output on every device and JS engine.
 *   - **Stable across sub-systems**: viscosity stream is independent of
 *     turbulence stream; adding a new sub-system does not shift existing ones.
 *   - **Bounded**: all outputs are clamped to `FLUID_PARAM_RANGES`.
 *   - **No side effects**: pure function, no global state.
 *
 * @module
 */

import {
  SectorRng,
  sectorSeed,
  subSeed,
  sectorSubRng,
  GRID_COLS,
  GRID_ROWS,
} from './sectorSeed';

import {
  FluidParams,
  FLUID_PARAM_RANGES,
  DEFAULT_FLUID_PARAMS,
  clampFluidParams,
} from './fluidParams';

// Re-export for consumers that only want this module.
export type { FluidParams };
export { FLUID_PARAM_RANGES, DEFAULT_FLUID_PARAMS, clampFluidParams };

// ─── Core Derivation ─────────────────────────────────────────────────────────

/**
 * Derive `FluidParams` from a raw 32-bit unsigned sector seed.
 *
 * This is the single source of truth for how a seed maps to fluid behaviour.
 * All parameters are drawn from independent sub-seed streams so that changing
 * the viscosity range does not affect turbulence values (or vice versa).
 *
 * @param seed  32-bit unsigned integer from `sectorSeed(col, row)`.
 *              May also be any hand-crafted seed for testing.
 *              If `0` is passed the xorshift PRNG substitutes `0xdeadbeef`.
 *
 * @returns     Fully clamped `FluidParams` object.
 *
 * @example
 * ```ts
 * import { deriveFluidParamsFromSeed } from '@/lib/deriveFluidParams';
 * import { sectorSeed } from '@/lib/sectorSeed';
 *
 * const params = deriveFluidParamsFromSeed(sectorSeed(3, 1));
 * // params.viscosity  ∈ [1e-5, 5e-4]
 * // params.turbulence ∈ [0.10,  0.55]
 * ```
 */
export function deriveFluidParamsFromSeed(seed: number): FluidParams {
  const s = seed >>> 0; // ensure unsigned 32-bit

  // Each sub-system gets its own child seed so streams are orthogonal.
  const viscosityRng   = new SectorRng(subSeed(s, 'FLUID_VISCOSITY'));
  const turbulenceRng  = new SectorRng(subSeed(s, 'FLUID_CURL'));
  const dissipRng      = new SectorRng(subSeed(s, 'FLUID_DISSIPATION'));
  const densityRng     = new SectorRng(subSeed(s, 'FLUID_DENSITY'));
  const buoyancyRng    = new SectorRng(subSeed(s, 'FLUID_BUOYANCY'));

  const raw: FluidParams = {
    viscosity:           viscosityRng.range(
                           FLUID_PARAM_RANGES.viscosity.min,
                           FLUID_PARAM_RANGES.viscosity.max,
                         ),
    turbulence:          turbulenceRng.range(
                           FLUID_PARAM_RANGES.turbulence.min,
                           FLUID_PARAM_RANGES.turbulence.max,
                         ),
    velocityDissipation: dissipRng.range(
                           FLUID_PARAM_RANGES.velocityDissipation.min,
                           FLUID_PARAM_RANGES.velocityDissipation.max,
                         ),
    densityDissipation:  densityRng.range(
                           FLUID_PARAM_RANGES.densityDissipation.min,
                           FLUID_PARAM_RANGES.densityDissipation.max,
                         ),
    buoyancy:            buoyancyRng.range(
                           FLUID_PARAM_RANGES.buoyancy.min,
                           FLUID_PARAM_RANGES.buoyancy.max,
                         ),
  };

  return clampFluidParams(raw);
}

/**
 * Convenience overload: derive `FluidParams` directly from sector coordinates.
 *
 * Wraps `sectorSeed(col, row)` then calls `deriveFluidParamsFromSeed`.
 * Coordinates are wrapped mod GRID_COLS / GRID_ROWS before hashing, so
 * `deriveFluidParams(-1, 0)` === `deriveFluidParams(GRID_COLS - 1, 0)`.
 *
 * @param col  Sector column (may be negative or ≥ GRID_COLS).
 * @param row  Sector row   (may be negative or ≥ GRID_ROWS).
 *
 * @example
 * ```ts
 * import { deriveFluidParams } from '@/lib/deriveFluidParams';
 *
 * const params = deriveFluidParams(0, 0); // top-left sector
 * ```
 */
export function deriveFluidParams(col: number, row: number): FluidParams {
  return deriveFluidParamsFromSeed(sectorSeed(col, row));
}

// ─── Sector Snapshot ─────────────────────────────────────────────────────────

/**
 * Pre-computed fluid parameters for every sector in the grid.
 *
 * Returned as a flat `Map<string, FluidParams>` keyed by `"col,row"` strings.
 * Useful for build-time baking or debugging the full grid at once.
 *
 * @example
 * ```ts
 * const all = allSectorFluidParams();
 * const homeSector = all.get('2,2');
 * ```
 */
export function allSectorFluidParams(): Map<string, FluidParams> {
  const map = new Map<string, FluidParams>();
  for (let row = 0; row < GRID_ROWS; row++) {
    for (let col = 0; col < GRID_COLS; col++) {
      map.set(`${col},${row}`, deriveFluidParams(col, row));
    }
  }
  return map;
}
