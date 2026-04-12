/**
 * radarArrows.ts — Radar arrow direction math
 *
 * Pure utility — no React, no DOM, safe to unit-test without a browser.
 *
 * Computes the directional arrow data for each named content sector
 * relative to the rocket's current sector position on the 5×5 toroidal grid.
 *
 * ## Direction convention
 *
 *   Angle is in radians, measured from the positive X axis (right) and
 *   increasing clockwise in screen space (because screen Y grows downward):
 *
 *     0       → right  (+col direction)
 *     π/2     → down   (+row direction, screen-down)
 *     π / −π  → left   (−col direction)
 *     −π/2    → up     (−row direction, screen-up)
 *
 *   This matches `Math.atan2(dy, dx)` where dy uses screen-space convention
 *   (positive dy = content sector is below = higher row index).
 *
 * ## Shortest-path guarantee
 *
 *   On a 5×5 toroidal grid the shortest path from [2,2] to [0,2] is
 *   −2 columns (go left 2), NOT +3 columns (go right 3 and wrap).
 *   `shortestWrappedDelta` (imported from landmarkRenderer) enforces this
 *   for both axes by clamping the raw delta to (−gridSize/2, gridSize/2].
 *
 * @module
 */

import { shortestWrappedDelta } from './landmarkRenderer';
import {
  GRID_COLS,
  GRID_ROWS,
  CONTENT_SECTORS,
  type ContentSectorKey,
} from './sectorSeed';

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Directional metadata for one content sector's radar arrow.
 */
export interface RadarArrowData {
  /** Content sector identifier. */
  key: ContentSectorKey;

  /**
   * Arrow direction angle in radians (screen-space, clockwise from right).
   * 0 when `atDestination` is true (angle is undefined but safe to ignore).
   */
  angle: number;

  /**
   * Euclidean distance in sector units along the shortest wrapped path.
   * 0 when `atDestination` is true.
   */
  distance: number;

  /**
   * True when the rocket is already in this content sector.
   * Callers should suppress the arrow when this is true.
   */
  atDestination: boolean;

  /**
   * Shortest-path wrapped column delta (target − current).
   * Positive = content sector is to the right; negative = to the left.
   * Zero when at destination.
   */
  dx: number;

  /**
   * Shortest-path wrapped row delta (target − current).
   * Positive = content sector is below (higher row index, screen-down).
   * Negative = content sector is above.
   * Zero when at destination.
   */
  dy: number;
}

// ─── Core function ────────────────────────────────────────────────────────────

/**
 * Compute radar arrow direction data for all content sectors from the
 * rocket's current position.
 *
 * Returns one `RadarArrowData` entry per entry in `CONTENT_SECTORS`,
 * in the same key order (`about`, `work`, `contact`).
 *
 * @param currentCol  Current sector column [0, GRID_COLS).
 * @param currentRow  Current sector row    [0, GRID_ROWS).
 * @returns           Array of arrow data; length === Object.keys(CONTENT_SECTORS).length.
 *
 * @example
 * // From home sector [2,2]:
 * // about   [0,2] → dx=−2, dy=0   → angle = atan2(0, −2) = π  (left)
 * // work    [4,2] → dx=+2, dy=0   → angle = atan2(0, +2) = 0  (right)
 * // contact [2,0] → dx=0,  dy=−2  → angle = atan2(−2, 0) = −π/2 (up)
 * const arrows = computeRadarArrows(2, 2);
 */
export function computeRadarArrows(
  currentCol: number,
  currentRow: number,
): RadarArrowData[] {
  return (Object.keys(CONTENT_SECTORS) as ContentSectorKey[]).map((key) => {
    const [targetCol, targetRow] = CONTENT_SECTORS[key];

    // Shortest-path wrapped deltas — never takes the long way around.
    const dx = shortestWrappedDelta(targetCol - currentCol, GRID_COLS);
    const dy = shortestWrappedDelta(targetRow - currentRow, GRID_ROWS);

    const distance = Math.sqrt(dx * dx + dy * dy);
    const atDestination = dx === 0 && dy === 0;

    // atan2(dy, dx): dy uses screen-space convention (row increases downward),
    // so positive dy → angle points downward. This is correct for screen rendering.
    const angle = atDestination ? 0 : Math.atan2(dy, dx);

    return { key, angle, distance, atDestination, dx, dy };
  });
}
