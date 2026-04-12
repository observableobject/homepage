/**
 * sectorSeed.ts — Deterministic sector coordinate hash & PRNG
 *
 * Single source of truth for all procedural variation across the sector grid.
 *
 * Design goals:
 *   - sectorSeed(x, y) → stable 32-bit unsigned integer, identical across
 *     sessions, devices, and JS engines (pure integer arithmetic, no Math.random)
 *   - Wraparound-aware: coordinates are normalised mod GRID_COLS / GRID_ROWS
 *     before hashing, so sector [-1,0] === sector [4,0] on a 5-wide grid
 *   - Sub-seeds: derive orthogonal float streams from the base seed so that
 *     different fluid parameters don't correlate with each other
 *   - Grid size, home sector, and content sector positions are all exported
 *     config constants — change them here, everything downstream updates
 *
 * Usage:
 * ```ts
 * import { sectorSeed, sectorRng, GRID_COLS, HOME_SECTOR } from '@/lib/sectorSeed';
 *
 * const seed = sectorSeed(3, 1);          // e.g. 2847392810
 * const rng  = sectorRng(seed);
 * const curl = rng.range(0.15, 0.55);     // stable float ∈ [0.15, 0.55]
 * const hue  = rng.range(0, 360);         // stable hue for this sector
 * ```
 *
 * @note `SectorInfo` embeds `FluidParams` — full construction (with fluid
 * parameter derivation) lives in `sectorData.ts` to avoid a circular
 * dependency with `deriveFluidParams.ts`.  Import `getSectorInfo` from
 * `@/lib/sectorData`, not from this module.
 */

import type { FluidParams } from './fluidParams';

// ─── Grid Configuration ───────────────────────────────────────────────────────

/**
 * Number of columns in the sector grid.
 * Default 5 → 5×5 = 25 unique sectors (before content sector overlay).
 * Change here to resize the entire grid.
 */
export const GRID_COLS = 5 as const;

/**
 * Number of rows in the sector grid.
 * Default 5.  Can differ from GRID_COLS for a non-square grid.
 */
export const GRID_ROWS = 5 as const;

/**
 * [col, row] of the home sector — pure fluid sim, no content overlay.
 * Rocket spawns here.  Coordinates are 0-based.
 */
export const HOME_SECTOR: readonly [number, number] = [2, 2] as const;

/**
 * Named content sector coordinates.
 * Each value is [col, row] within the GRID_COLS × GRID_ROWS grid.
 * Change these to relocate portfolio content destinations.
 *
 * Constraints (not enforced at runtime, validated by tests):
 *   - Must be within [0, GRID_COLS) × [0, GRID_ROWS)
 *   - Must not collide with HOME_SECTOR or each other
 */
export const CONTENT_SECTORS = {
  about:   [0, 2] as const,
  work:    [4, 2] as const,
  contact: [2, 0] as const,
} as const;

/** Union of all named content keys. */
export type ContentSectorKey = keyof typeof CONTENT_SECTORS;

// ─── Core Hash ────────────────────────────────────────────────────────────────

/**
 * 32-bit integer finaliser (Thomas Wang hash).
 *
 * Provides good avalanche behaviour — every input bit affects every output bit.
 * Uses only 32-bit integer arithmetic with `| 0` and `>>> 0` to stay within
 * safe JS integer range and remain identical across all JS engines.
 *
 * @internal
 */
function _wang32(n: number): number {
  // Force to signed 32-bit domain before each operation.
  // Final `>>> 0` converts back to unsigned 32-bit for stable range [0, 2³²-1].
  n = n | 0;
  n = ((n ^ 61) ^ (n >>> 16)) | 0;
  n = (n + (n << 3)) | 0;
  n = (n ^ (n >>> 4)) | 0;
  n = Math.imul(n, 0x27d4eb2d) | 0;
  n = (n ^ (n >>> 15)) | 0;
  return n >>> 0; // unsigned
}

/**
 * Compute a stable 32-bit unsigned seed for sector [col, row].
 *
 * - Coordinates are wrapped modulo the grid size before hashing, so negative
 *   or out-of-range values resolve to the same sector as their wrapped peer.
 * - The seed is derived purely from the grid-normalised (col, row) pair —
 *   identical every time, no external state.
 * - Cantor-style pairing followed by Wang finalisation gives good distribution
 *   with no visible correlation between adjacent sectors.
 *
 * @param col  Sector column — may be negative or ≥ GRID_COLS (will be wrapped).
 * @param row  Sector row   — may be negative or ≥ GRID_ROWS (will be wrapped).
 * @returns    Unsigned 32-bit integer ∈ [0, 4 294 967 295].
 *
 * @example
 * sectorSeed(2, 2)  // home sector — always returns the same value
 * sectorSeed(-1, 0) // same as sectorSeed(4, 0) on a 5-wide grid
 */
export function sectorSeed(col: number, row: number): number {
  // Normalise to [0, GRID_COLS) × [0, GRID_ROWS) — handles negative coords.
  const gc = ((col % GRID_COLS) + GRID_COLS) % GRID_COLS;
  const gr = ((row % GRID_ROWS) + GRID_ROWS) % GRID_ROWS;

  // Cantor pairing encoded as a single integer.
  // Uses primes to avoid diagonal symmetry: (0,1) ≠ (1,0).
  const paired = (gc * 73856093) ^ (gr * 19349663);

  return _wang32(paired);
}

// ─── Seeded PRNG ──────────────────────────────────────────────────────────────

/**
 * Lightweight seeded PRNG derived from a sector seed.
 *
 * Based on a 32-bit xorshift variant — fast, zero-allocation hot path,
 * good period (2³² − 1), and deterministic across all JS environments.
 *
 * Each call to `next()` / `float()` / `range()` advances the internal state,
 * so the Nth call always returns the same value for a given seed.  Create
 * one `SectorRng` per sector and always call methods in the same order to
 * guarantee stability.
 *
 * @example
 * const rng = sectorRng(sectorSeed(3, 1));
 * const curl        = rng.range(0.15, 0.55);   // fluid curl parameter
 * const buoyancy    = rng.range(0.0,  1.2);    // fluid buoyancy
 * const hue         = rng.range(0,    360);    // palette hue offset
 */
export class SectorRng {
  private _state: number;

  /**
   * @param seed  Unsigned 32-bit integer from `sectorSeed()`.
   *              Must not be zero (zero is the xorshift fixed point).
   *              `sectorSeed()` never returns zero because `_wang32` maps
   *              0-input to a non-zero value.
   */
  constructor(seed: number) {
    // Guard: xorshift32 with state=0 is stuck at 0.
    // Use a fallback constant if seed somehow resolves to 0.
    this._state = (seed >>> 0) || 0xdeadbeef;
  }

  /**
   * Advance state and return the next unsigned 32-bit integer.
   * Period: 2³² − 1 (full xorshift period — every non-zero state visited).
   */
  next(): number {
    let x = this._state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this._state = x >>> 0;
    return this._state;
  }

  /**
   * Return a float ∈ [0, 1) derived from the next state step.
   * Divides the 32-bit output by 2³² — uniform distribution.
   */
  float(): number {
    return this.next() / 0x100000000;
  }

  /**
   * Return a float ∈ [min, max) drawn from the next state step.
   *
   * @param min  Inclusive lower bound.
   * @param max  Exclusive upper bound.
   */
  range(min: number, max: number): number {
    return min + this.float() * (max - min);
  }

  /**
   * Return an integer ∈ [min, max] (inclusive on both ends).
   *
   * @param min  Inclusive lower bound (integer).
   * @param max  Inclusive upper bound (integer).
   */
  intRange(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /**
   * Pick one element uniformly at random from an array.
   *
   * @param arr  Non-empty array of any type.
   * @returns    One element from `arr`.
   */
  pick<T>(arr: readonly T[]): T {
    return arr[this.intRange(0, arr.length - 1)];
  }
}

/**
 * Convenience factory — construct a `SectorRng` from raw [col, row] coordinates.
 *
 * Equivalent to `new SectorRng(sectorSeed(col, row))`.
 *
 * @param col  Sector column (wrapped automatically).
 * @param row  Sector row   (wrapped automatically).
 */
export function sectorRng(col: number, row: number): SectorRng {
  return new SectorRng(sectorSeed(col, row));
}

// ─── Sub-seed Namespacing ──────────────────────────────────────────────────────

/**
 * Named sub-seed indices — each name maps to a deterministic secondary hash
 * derived from the base sector seed.  Using separate sub-seeds ensures that
 * fluid.curl and fluid.buoyancy are orthogonal random streams even though
 * both come from the same sector.
 *
 * Add new names here when new procedural systems need independent variation.
 * Existing names must never be reordered or renamed — doing so would change
 * all existing sector appearances.
 */
export const SUB_SEED = {
  FLUID_CURL:         0,
  FLUID_BUOYANCY:     1,
  FLUID_DISSIPATION:  2,
  FLUID_DENSITY:      3,
  FLUID_VISCOSITY:    4,
  PALETTE_HUE:        5,
  PALETTE_SATURATION: 6,
  AUTO_STIR_PHASE:    7,
  WARP_TINT:          8,
  /** Stop count + harmony strategy selection for the sector color palette. */
  PALETTE_SCHEME:     9,
  /** Lightness jitter stream for the sector color palette stops. */
  PALETTE_LIGHTNESS: 10,
} as const;

export type SubSeedName = keyof typeof SUB_SEED;

/**
 * Derive a child seed for a specific named sub-system from a base sector seed.
 *
 * Each sub-system gets its own independent 32-bit seed so that varying the
 * fluid curl parameter doesn't accidentally correlate with the palette hue.
 *
 * The child seed is computed via:
 *   child = wang32( baseSeed ^ wang32(subSeedIndex + 1) )
 *
 * This construction ensures:
 *   - Different base seeds → different child seeds for the same sub-system.
 *   - Same base seed, different sub-system → different child seeds.
 *   - Algebraically independent from the base seed's own xorshift stream.
 *
 * @param baseSeed  Output of `sectorSeed(col, row)`.
 * @param subKey    Named sub-system key from `SUB_SEED`.
 * @returns         Unsigned 32-bit child seed.
 *
 * @example
 * const base = sectorSeed(3, 1);
 * const curlRng = new SectorRng(subSeed(base, 'FLUID_CURL'));
 * const hueRng  = new SectorRng(subSeed(base, 'PALETTE_HUE'));
 * const curl = curlRng.range(0.15, 0.55);
 * const hue  = hueRng.range(0, 360);
 */
export function subSeed(baseSeed: number, subKey: SubSeedName): number {
  const idx = SUB_SEED[subKey];
  return _wang32((baseSeed >>> 0) ^ _wang32(idx + 1));
}

/**
 * Convenience: return a `SectorRng` pre-seeded for a specific sub-system.
 *
 * @param col     Sector column.
 * @param row     Sector row.
 * @param subKey  Named sub-system key.
 *
 * @example
 * const curl = sectorSubRng(3, 1, 'FLUID_CURL').range(0.15, 0.55);
 */
export function sectorSubRng(col: number, row: number, subKey: SubSeedName): SectorRng {
  const base = sectorSeed(col, row);
  return new SectorRng(subSeed(base, subKey));
}

// ─── Sector Identity Helpers ──────────────────────────────────────────────────

/**
 * Normalise [col, row] to the canonical grid coordinates (wrapped).
 *
 * @returns  `[gc, gr]` where gc ∈ [0, GRID_COLS) and gr ∈ [0, GRID_ROWS).
 */
export function normaliseSector(col: number, row: number): [number, number] {
  const gc = ((col % GRID_COLS) + GRID_COLS) % GRID_COLS;
  const gr = ((row % GRID_ROWS) + GRID_ROWS) % GRID_ROWS;
  return [gc, gr];
}

/**
 * Returns true if [col, row] (after wrapping) is the home sector.
 */
export function isHomeSector(col: number, row: number): boolean {
  const [gc, gr] = normaliseSector(col, row);
  return gc === HOME_SECTOR[0] && gr === HOME_SECTOR[1];
}

/**
 * Returns the `ContentSectorKey` if [col, row] maps to a content sector,
 * or `null` if it is not a content destination.
 *
 * @example
 * contentSectorKey(0, 2)  // → 'about'
 * contentSectorKey(2, 2)  // → null  (home sector)
 * contentSectorKey(99, 2) // → 'about' (wraps to [0,2] on a 5-wide grid)
 */
export function contentSectorKey(col: number, row: number): ContentSectorKey | null {
  const [gc, gr] = normaliseSector(col, row);
  for (const key of Object.keys(CONTENT_SECTORS) as ContentSectorKey[]) {
    const [cc, cr] = CONTENT_SECTORS[key];
    if (gc === cc && gr === cr) return key;
  }
  return null;
}

// ─── Sector Info Record ───────────────────────────────────────────────────────

/**
 * Complete descriptor for a single sector, derived deterministically from its
 * coordinates.  All consuming systems (fluid params, warp renderer, radar)
 * should use this record as their single dependency rather than calling
 * `sectorSeed` / `sectorRng` directly — this ensures consistent derivation
 * order and simplifies testing.
 *
 * @note `fluidParams` is embedded here so every downstream system has a
 * single object to pass around.  Construction (including the PRNG-driven
 * fluid parameter derivation) is performed by `getSectorInfo` in
 * `sectorData.ts`, which can import `deriveFluidParams` without creating a
 * circular dependency.
 */
export interface SectorInfo {
  /** Grid column (normalised, ∈ [0, GRID_COLS)). */
  col: number;
  /** Grid row (normalised, ∈ [0, GRID_ROWS)). */
  row: number;
  /** Base 32-bit unsigned seed. */
  seed: number;
  /** True if this is the home sector [HOME_SECTOR]. */
  isHome: boolean;
  /** Content destination key, or null if not a content sector. */
  content: ContentSectorKey | null;
  /**
   * Per-sector fluid simulation parameters, deterministically derived from
   * `seed` via the PRNG sub-seed mechanism.
   *
   * Computed once at sector construction time and stable across repeated
   * calls for the same coordinates.  Consuming systems (GPU solver, warp
   * renderer) read these values; they never mutate this object.
   */
  fluidParams: FluidParams;
}

/**
 * Build a `SectorInfo` record for the given coordinates.
 *
 * @deprecated  Import `getSectorInfo` from `@/lib/sectorData` instead.
 *              That version correctly populates `fluidParams` without
 *              creating a circular dependency.  This stub is retained
 *              only so TypeScript does not report missing exports during
 *              incremental compilation.
 *
 * @internal  DO NOT call this function — it throws at runtime.
 */
export function getSectorInfo(_col: number, _row: number): SectorInfo {
  throw new Error(
    'getSectorInfo: use the version exported from @/lib/sectorData — ' +
    'this stub exists only to satisfy the SectorInfo type shape.',
  );
}
