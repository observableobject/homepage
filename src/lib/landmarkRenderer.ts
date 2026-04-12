/**
 * landmarkRenderer.ts — World-to-sector coordinate transform + landmark paint pass
 *
 * Pure utility for rendering landmark icons onto a sector canvas layer.
 * Contains no React dependencies — safe to unit-test without a DOM.
 *
 * ## Coordinate model
 *
 *   World space  : 2-D integer grid [col, row] ∈ [0, GRID_COLS) × [0, GRID_ROWS)
 *   Sector space : each sector occupies one full viewport; the current sector's
 *                  centre maps to canvas pixel (canvasW/2, canvasH/2).
 *
 *   For a landmark at world position [lCol, lRow] and current sector [cCol, cRow]:
 *
 *     dx = shortestWrappedDelta(lCol − cCol, GRID_COLS)   // sector columns
 *     dy = shortestWrappedDelta(lRow − cRow, GRID_ROWS)   // sector rows
 *
 *     canvasX = canvasW/2 + dx * canvasW
 *     canvasY = canvasH/2 + dy * canvasH
 *
 *   A landmark is "in view" when |dx| < 0.5 AND |dy| < 0.5 (i.e. it resides in
 *   the current sector).  Landmarks outside this threshold are clipped, since
 *   each sector spans exactly one viewport and neighbouring sectors are not
 *   simultaneously visible.
 *
 * @module
 */

import { GRID_COLS, GRID_ROWS } from './sectorSeed';
import { allLandmarkEntries } from './landmarkConfig';
import { drawLandmarkShape, LandmarkDrawOptions } from './landmarkShapes';

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Visibility half-width in sector units.
 *
 * A landmark with |dx| < VISIBILITY_THRESHOLD and |dy| < VISIBILITY_THRESHOLD
 * is considered "in the current sector" and will be drawn.
 * 0.5 ensures only landmarks exactly in the current sector cell are visible —
 * no partial-sector peek through neighbouring sectors.
 */
export const VISIBILITY_THRESHOLD = 0.5;

/**
 * Default pixel budget as a fraction of min(canvasW, canvasH).
 *
 * Callers multiply by `LandmarkConfigEntry.size` to get the final draw radius.
 * 0.12 = 12% of the shorter viewport dimension — prominent without dominating.
 */
export const DEFAULT_PIXEL_BUDGET_FRACTION = 0.12;

// ─── World-to-sector coordinate transform ─────────────────────────────────────

/**
 * Result of the world-to-sector coordinate transform for a single landmark.
 */
export interface LandmarkCanvasPosition {
  /** Canvas X coordinate (physical pixels, Y-down). */
  x: number;
  /** Canvas Y coordinate (physical pixels, Y-down). */
  y: number;
  /** True when the landmark falls within the current sector's viewport. */
  visible: boolean;
  /** Sector-space column offset (shortest-path wrapped). */
  dx: number;
  /** Sector-space row offset (shortest-path wrapped). */
  dy: number;
}

/**
 * Compute the shortest-path wrapped delta between two grid coordinates.
 *
 * Wraps the raw delta to the range (−gridSize/2, gridSize/2] so the result
 * always represents the shortest path around the toroidal grid.
 *
 * @param rawDelta  Unwrapped difference (landmark coord − current coord).
 * @param gridSize  Grid dimension (GRID_COLS for x, GRID_ROWS for y).
 * @returns         Shortest-path delta ∈ (−gridSize/2, gridSize/2].
 *
 * @example
 * // 5-wide grid: landmark col 0, current col 4 → shortest path is +1 (wrap)
 * shortestWrappedDelta(0 - 4, 5);  // → 1  (not −4)
 *
 * @example
 * // Landmark in same sector → delta is 0
 * shortestWrappedDelta(2 - 2, 5);  // → 0
 */
export function shortestWrappedDelta(rawDelta: number, gridSize: number): number {
  const half = gridSize / 2;
  let d = rawDelta % gridSize;
  // Shift modulo into (−gridSize, gridSize), then centre on zero
  if (d > half)  d -= gridSize;
  if (d < -half) d += gridSize;
  return d;
}

/**
 * Transform a landmark's world grid position into sector-local canvas coordinates.
 *
 * World-to-sector offset math:
 *   1. Compute raw offset: (landmarkCol − currentCol, landmarkRow − currentRow)
 *   2. Wrap to shortest path via `shortestWrappedDelta` for toroidal grid
 *   3. Scale sector offset by canvas dimensions to get pixel position
 *      centred on (canvasW/2, canvasH/2)
 *
 * @param landmarkCol   Landmark world column [0, GRID_COLS).
 * @param landmarkRow   Landmark world row    [0, GRID_ROWS).
 * @param currentCol    Current sector column [0, GRID_COLS).
 * @param currentRow    Current sector row    [0, GRID_ROWS).
 * @param canvasW       Canvas physical pixel width  (canvas.width).
 * @param canvasH       Canvas physical pixel height (canvas.height).
 * @returns             Canvas position, sector offsets, and visibility flag.
 */
export function worldToSectorCanvas(
  landmarkCol: number,
  landmarkRow: number,
  currentCol: number,
  currentRow: number,
  canvasW: number,
  canvasH: number,
): LandmarkCanvasPosition {
  const dx = shortestWrappedDelta(landmarkCol - currentCol, GRID_COLS);
  const dy = shortestWrappedDelta(landmarkRow - currentRow, GRID_ROWS);

  const x = canvasW / 2 + dx * canvasW;
  const y = canvasH / 2 + dy * canvasH;

  const visible =
    Math.abs(dx) < VISIBILITY_THRESHOLD && Math.abs(dy) < VISIBILITY_THRESHOLD;

  return { x, y, visible, dx, dy };
}

// ─── Landmark paint pass ───────────────────────────────────────────────────────

/**
 * Options for `paintLandmarksForSector`.
 */
export interface PaintLandmarksOptions {
  /**
   * Pixel budget fraction — fraction of min(canvasW, canvasH) used as the
   * maximum landmark radius before scaling by `entry.size`.
   *
   * Default: `DEFAULT_PIXEL_BUDGET_FRACTION` (0.12)
   */
  pixelBudgetFraction?: number;

  /**
   * Glow intensity multiplier ∈ [0, 1] forwarded to each shape's glow pass.
   *
   * Drive this from an animation clock to produce the breathe/pulse effect:
   *   glowIntensity = GLOW_MIN + (GLOW_MAX - GLOW_MIN) * sin(phase * 2π)
   *
   * At `1.0` (default) the glow is at maximum brightness.
   * At `0.0` the glow is suppressed (shape icon still drawn).
   *
   * Default: `1.0`
   */
  glowIntensity?: number;

  /** Style overrides forwarded to each `drawLandmarkShape` call. */
  drawOptions?: LandmarkDrawOptions;
}

/**
 * Paint all visible landmarks for the given sector onto `ctx`.
 *
 * This is the **sector paint pass** entry point.  It:
 *   1. Clears the canvas to transparent.
 *   2. Iterates all landmark config entries (`allLandmarkEntries()`).
 *   3. Calls `worldToSectorCanvas` to transform each landmark's grid position
 *      into sector-local canvas pixel coordinates.
 *   4. Skips landmarks whose `visible` flag is false (outside current sector).
 *   5. Calls `drawLandmarkShape(ctx, x, y, radius, shapeType, opts)` for each
 *      visible landmark, where radius = maxBudget × entry.size.
 *
 * @param ctx         2D canvas rendering context.
 * @param canvasW     Physical pixel width  (canvas.width  — not CSS width).
 * @param canvasH     Physical pixel height (canvas.height — not CSS height).
 * @param dpr         Device pixel ratio (used to scale `lineWidth`).
 * @param currentCol  Current sector column [0, GRID_COLS).
 * @param currentRow  Current sector row    [0, GRID_ROWS).
 * @param opts        Optional rendering overrides.
 *
 * @example
 * // In a React component subscribed to sector-entry events:
 * subscribeSectorEntry((col, row) => {
 *   const { ctx, width, height, dpr } = canvasHandle;
 *   paintLandmarksForSector(ctx, width, height, dpr, col, row);
 * });
 */
export function paintLandmarksForSector(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  dpr: number,
  currentCol: number,
  currentRow: number,
  opts: PaintLandmarksOptions = {},
): void {
  // Always clear — even when there is nothing to draw (sector may have changed
  // from a landmark sector to a non-landmark sector).
  ctx.clearRect(0, 0, canvasW, canvasH);

  if (canvasW === 0 || canvasH === 0) return;

  const fraction = opts.pixelBudgetFraction ?? DEFAULT_PIXEL_BUDGET_FRACTION;
  const minDim   = Math.min(canvasW, canvasH);
  const maxBudget = minDim * fraction;

  // Merge caller overrides on top of sensible defaults.
  // glowIntensity from PaintLandmarksOptions is forwarded so the animation
  // clock in LandmarkCanvas can drive the pulse without exposing LandmarkDrawOptions.
  const drawOpts: LandmarkDrawOptions = {
    color:        '#ffffff',
    alpha:        0.75,
    lineWidth:    Math.max(1.5, 1.5 * dpr),
    glowEnabled:  true,
    glowIntensity: opts.glowIntensity ?? 1.0,
    ...opts.drawOptions,
  };

  for (const entry of allLandmarkEntries()) {
    const pos = worldToSectorCanvas(
      entry.col, entry.row,
      currentCol, currentRow,
      canvasW, canvasH,
    );

    if (!pos.visible) continue;

    const radius = maxBudget * entry.size;
    drawLandmarkShape(ctx, pos.x, pos.y, radius, entry.shapeType, drawOpts);
  }
}
