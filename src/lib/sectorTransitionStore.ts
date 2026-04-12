/**
 * sectorTransitionStore.ts — Sector-entry event pub/sub
 *
 * Tracks the rocket's current sector position in the 5×5 grid and fires
 * subscriber callbacks whenever the rocket crosses a grid boundary into a
 * new sector.
 *
 * ## Design
 *
 *   - Module-level singleton (mirrors physicsStore / paletteStore patterns).
 *   - Zero React dependencies — safe to import from rAF hot paths.
 *   - `RocketOverlay` calls `emitSectorEntry()` each time the toroidal wrap
 *     fires, passing the new [col, row] delta-based coordinates.
 *   - `FluidScene` subscribes to receive `(col, row)` and can then call
 *     `getSectorInfo()` to retrieve the destination sector's `fluidParams`
 *     (viscosity, turbulence, dissipation, etc.) and forward them to the GPU
 *     solver via `viscosityRef` / `turbulenceBaseRef`.
 *
 * ## Sector → boundary crossing mapping (UV coordinate convention)
 *
 *   UV space: origin bottom-left, x ∈ [0,1] left→right, y ∈ [0,1] bottom→top.
 *
 *   | Rocket exits | Wraps to | Sector delta |
 *   |--------------|----------|--------------|
 *   | right (x≥1)  | x=0      | col + 1      |
 *   | left  (x<0)  | x=1      | col − 1      |
 *   | top   (y≥1)  | y=0      | row − 1      |
 *   | bottom (y<0) | y=1      | row + 1      |
 *
 *   Row decrements when going UP because the grid uses a screen-space row
 *   convention where row 0 is the top row (e.g. `contact` is at [2, 0]).
 *
 * @module
 */

import { HOME_SECTOR, GRID_COLS, GRID_ROWS } from './sectorSeed';

// ─── Internal state ───────────────────────────────────────────────────────────

/** Current sector column — initialised to HOME_SECTOR[0]. */
let _col: number = HOME_SECTOR[0];

/** Current sector row — initialised to HOME_SECTOR[1]. */
let _row: number = HOME_SECTOR[1];

/** Subscriber callbacks fired synchronously on each sector-entry event. */
const _listeners = new Set<(col: number, row: number) => void>();

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Get the rocket's current (last-known) sector coordinates.
 *
 * Returns the wrapped [col, row] from the most recent `emitSectorEntry` call,
 * or HOME_SECTOR before any boundary crossing has occurred.
 *
 * @returns Readonly tuple `[col, row]` — both values ∈ [0, GRID_COLS/ROWS).
 */
export function getCurrentSector(): readonly [number, number] {
  return [_col, _row] as const;
}

/**
 * Emit a sector-entry event for the given [col, row].
 *
 * Updates the internal current-sector state (wrapping coordinates to grid
 * bounds) then synchronously notifies all registered subscribers.
 *
 * Call this whenever the rocket's toroidal wrap fires — pass the *new*
 * sector coordinates (current sector ± 1 in the crossing direction).
 *
 * @param col  Raw sector column — may be negative or ≥ GRID_COLS (will be
 *             wrapped via `((col % GRID_COLS) + GRID_COLS) % GRID_COLS`).
 * @param row  Raw sector row   — may be negative or ≥ GRID_ROWS (same wrap).
 */
export function emitSectorEntry(col: number, row: number): void {
  _col = ((col % GRID_COLS) + GRID_COLS) % GRID_COLS;
  _row = ((row % GRID_ROWS) + GRID_ROWS) % GRID_ROWS;
  for (const fn of _listeners) fn(_col, _row);
}

/**
 * Subscribe to sector-entry events.
 *
 * The callback receives the wrapped [col, row] of the newly entered sector
 * and is invoked synchronously inside `emitSectorEntry`.  Keep callbacks
 * fast — they run on the rAF / physics tick thread.
 *
 * @param fn  `(col: number, row: number) => void` — called on each crossing.
 * @returns   Unsubscribe function — call to remove this listener.
 *
 * @example
 * ```ts
 * const unsub = subscribeSectorEntry((col, row) => {
 *   const info = getSectorInfo(col, row);
 *   fluidHandle.current?.setViscosity(info.fluidParams.viscosity);
 * });
 * // Later:
 * unsub();
 * ```
 */
export function subscribeSectorEntry(
  fn: (col: number, row: number) => void,
): () => void {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}
