/**
 * sectorData.ts — Full Sector Initialization (with embedded FluidParams)
 *
 * This module is the authoritative factory for `SectorInfo` records.  It sits
 * one level above `sectorSeed.ts` and `deriveFluidParams.ts`, importing from
 * both without creating a circular dependency:
 *
 *   sectorSeed.ts     ──┐
 *                       ├──► sectorData.ts  (this file)
 *   deriveFluidParams.ts┘
 *
 * `deriveFluidParams.ts` itself imports from `sectorSeed.ts`, so a direct
 * import of `deriveFluidParams` inside `sectorSeed.ts` would be circular.
 * By placing `getSectorInfo` here instead, both dependencies remain acyclic.
 *
 * ## Exports
 *
 *   - `getSectorInfo(col, row): SectorInfo`
 *       Build a complete, immutable sector descriptor including `fluidParams`.
 *
 *   - `buildSectorGrid(): SectorInfo[][]`
 *       Pre-compute all GRID_ROWS × GRID_COLS sectors and return them as a
 *       row-major 2-D array: `grid[row][col]`.  All values are stable across
 *       repeated calls (deterministic PRNG).
 *
 *   - Re-exports of `SectorInfo`, `GRID_COLS`, `GRID_ROWS`, `HOME_SECTOR`,
 *     `CONTENT_SECTORS` and their helpers for convenient single-import access.
 *
 * ## Usage
 *
 * ```ts
 * import { getSectorInfo, buildSectorGrid } from '@/lib/sectorData';
 *
 * // Single sector
 * const info = getSectorInfo(3, 1);
 * console.log(info.fluidParams.viscosity);   // stable float ∈ [1e-5, 5e-4]
 * console.log(info.fluidParams.turbulence);  // stable float ∈ [0.10, 0.55]
 *
 * // Full 5×5 grid (pre-baked at startup)
 * const grid = buildSectorGrid();
 * const homeSector = grid[2][2]; // HOME_SECTOR = [col=2, row=2]
 * ```
 *
 * @module
 */

import {
  SectorInfo,
  normaliseSector,
  sectorSeed,
  isHomeSector,
  contentSectorKey,
  GRID_COLS,
  GRID_ROWS,
} from './sectorSeed';

import { deriveFluidParamsFromSeed } from './deriveFluidParams';

// Re-export commonly needed symbols so callers can use sectorData as their
// single import source rather than splitting between sectorSeed and sectorData.
export type { SectorInfo };
export {
  GRID_COLS,
  GRID_ROWS,
} from './sectorSeed';

export {
  HOME_SECTOR,
  CONTENT_SECTORS,
  sectorSeed,
  normaliseSector,
  isHomeSector,
  contentSectorKey,
  sectorRng,
  sectorSubRng,
  SectorRng,
  subSeed,
  SUB_SEED,
} from './sectorSeed';

export type { ContentSectorKey, SubSeedName } from './sectorSeed';

// ─── Core Factory ─────────────────────────────────────────────────────────────

/**
 * Build a complete, immutable `SectorInfo` record for sector [col, row].
 *
 * Coordinates are wrapped modulo the grid dimensions before all derived
 * fields are computed, so out-of-range and negative values resolve to their
 * canonical wrapped peers.
 *
 * The `fluidParams` field is populated by the seeded PRNG derivation in
 * `deriveFluidParams.ts` — every call with the same (col, row) pair returns
 * identical values, making this function safe to call multiple times without
 * caching.
 *
 * @param col  Sector column — may be negative or ≥ GRID_COLS (will be wrapped).
 * @param row  Sector row   — may be negative or ≥ GRID_ROWS (will be wrapped).
 * @returns    Fully populated, immutable `SectorInfo`.
 *
 * @example
 * ```ts
 * const info = getSectorInfo(0, 2);  // 'about' content sector
 * info.content    // → 'about'
 * info.isHome     // → false
 * info.fluidParams.viscosity   // → stable float ∈ [1e-5, 5e-4]
 * info.fluidParams.turbulence  // → stable float ∈ [0.10, 0.55]
 * ```
 */
export function getSectorInfo(col: number, row: number): SectorInfo {
  const [gc, gr] = normaliseSector(col, row);
  const seed = sectorSeed(gc, gr);

  return Object.freeze({
    col:        gc,
    row:        gr,
    seed,
    isHome:     isHomeSector(gc, gr),
    content:    contentSectorKey(gc, gr),
    fluidParams: Object.freeze(deriveFluidParamsFromSeed(seed)),
  });
}

// ─── Grid Builder ─────────────────────────────────────────────────────────────

/**
 * Pre-compute `SectorInfo` for every cell in the GRID_ROWS × GRID_COLS grid.
 *
 * Returns a row-major 2-D array: `grid[row][col]`.
 *
 * Calling this function twice produces two structurally identical arrays —
 * the PRNG derivation is deterministic, so there is no need to cache the
 * result across calls, though callers may do so for performance.
 *
 * @returns  `SectorInfo[GRID_ROWS][GRID_COLS]` — all 25 sectors.
 *
 * @example
 * ```ts
 * const grid = buildSectorGrid();
 * // Access home sector (col=2, row=2)
 * const home = grid[2][2];
 * home.isHome                         // → true
 * home.fluidParams.turbulence         // → stable float
 *
 * // Iterate all sectors
 * for (const row of grid) {
 *   for (const sector of row) {
 *     console.log(sector.col, sector.row, sector.fluidParams.viscosity);
 *   }
 * }
 * ```
 */
export function buildSectorGrid(): SectorInfo[][] {
  const grid: SectorInfo[][] = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    const rowArr: SectorInfo[] = [];
    for (let c = 0; c < GRID_COLS; c++) {
      rowArr.push(getSectorInfo(c, r));
    }
    grid.push(rowArr);
  }
  return grid;
}
