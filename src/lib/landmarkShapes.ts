/**
 * landmarkShapes.ts — Per-type landmark shape drawing functions
 *
 * Provides distinct canvas draw routines for each landmark/sector type.
 * Each function accepts a `CanvasRenderingContext2D`, a local origin point
 * (the centre of the landmark in canvas pixel coordinates), a pixel radius
 * (half the available budget for the shape), and an optional style options
 * bag.
 *
 * ─── Shape catalogue ──────────────────────────────────────────────────────────
 *
 *  drawRingLandmark    — About sector
 *    A person / silhouette icon: filled circle head + rounded shoulders arc.
 *    Distinctive "identity" read even at small sizes.
 *
 *  drawGateLandmark    — Work sector
 *    A 3×3 grid of small squares (case / grid icon).
 *    Conveys "portfolio grid / projects" at a glance.
 *
 *  drawBeaconLandmark  — Contact sector
 *    An envelope icon: rectangular body with a V-fold flap.
 *    Universally understood "message / email" symbol.
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   import { drawLandmarkShape } from '@/lib/landmarkShapes';
 *
 *   // Generic dispatch (switch on shapeType):
 *   drawLandmarkShape(ctx, x, y, radius, shapeType, { color: '#ffffff' });
 *
 *   // Direct call:
 *   drawRingLandmark(ctx, x, y, radius);
 *
 * ─── Coordinate convention ────────────────────────────────────────────────────
 *
 *   (x, y)  — centre of the shape in canvas pixel space (Y increases downward).
 *   radius  — half the pixel budget; shapes fit within a bounding circle of
 *             this radius.  Callers multiply `LandmarkConfigEntry.size` by
 *             their own pixel budget to derive this value.
 *
 * @module
 */

import { LandmarkShapeType } from './landmarkConfig';

// ─── Style Options ─────────────────────────────────────────────────────────────

/**
 * Optional style overrides for landmark draw routines.
 *
 * All fields are optional — each draw function supplies sensible defaults.
 */
export interface LandmarkDrawOptions {
  /**
   * Primary stroke / fill colour.  CSS colour string.
   * Default: `'#ffffff'`
   */
  color?: string;

  /**
   * Overall opacity multiplier ∈ [0, 1].
   * Applied via `ctx.globalAlpha` and restored after drawing.
   * Default: `1`
   */
  alpha?: number;

  /**
   * Stroke line width in CSS pixels.
   * Default: `1.5`
   */
  lineWidth?: number;

  /**
   * Enable radial glow halo behind the shape via `ctx.shadowBlur`.
   *
   * The glow is rendered by setting `ctx.shadowColor` and `ctx.shadowBlur`
   * inside the `save/restore` block so the state is automatically cleaned up.
   * Does not add any extra `fill()` or `stroke()` calls.
   *
   * Default: `true`
   */
  glowEnabled?: boolean;

  /**
   * Glow intensity multiplier ∈ [0, 1].
   *
   * Scales the `shadowBlur` radius proportionally to the shape's pixel budget.
   * 1.0 = full glow (shadowBlur = radius × GLOW_BLUR_FACTOR).
   * 0.0 = no glow (equivalent to `glowEnabled: false`).
   *
   * Use this to drive animated pulse: vary between ~0.3 and ~1.0 over time.
   *
   * Default: `1.0`
   */
  glowIntensity?: number;
}

// ─── Defaults ──────────────────────────────────────────────────────────────────

const DEFAULT_COLOR      = '#ffffff';
const DEFAULT_ALPHA      = 1;
const DEFAULT_LINE_WIDTH = 1.5;

/**
 * shadowBlur radius as a fraction of the shape's pixel budget (`radius`).
 *
 * 0.7 produces a soft halo that extends ~70% of the landmark's radius beyond
 * its drawn edge — prominent but not overshadowing the fluid sim behind it.
 * Multiplied by `opts.glowIntensity` for animated breathe effect.
 */
const GLOW_BLUR_FACTOR = 0.7;

// ─── About — Person icon ("ring") ─────────────────────────────────────────────

/**
 * Draw the **About** landmark: a person / silhouette icon.
 *
 * Geometry (centred at `(x, y)`, fits within `radius`):
 *   - Filled circle for the head (upper quarter of the bounding box)
 *   - Arc for the shoulders / torso (lower half — open arc from ~210° to ~330°)
 *
 * @param ctx     2D canvas rendering context.
 * @param x       Centre X in canvas pixels.
 * @param y       Centre Y in canvas pixels.
 * @param radius  Half the available pixel budget.
 * @param opts    Optional style overrides.
 */
export function drawRingLandmark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  opts: LandmarkDrawOptions = {},
): void {
  const color        = opts.color        ?? DEFAULT_COLOR;
  const alpha        = opts.alpha        ?? DEFAULT_ALPHA;
  const lineWidth    = opts.lineWidth    ?? DEFAULT_LINE_WIDTH;
  const glowEnabled  = opts.glowEnabled  ?? true;
  const glowIntensity = opts.glowIntensity ?? 1.0;

  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * alpha;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle   = color;
  ctx.lineWidth   = lineWidth;

  // ── Radial glow pass ──────────────────────────────────────────────────────
  // Uses ctx.shadowBlur so no extra fill/stroke calls are emitted.
  // Automatically cleaned up when ctx.restore() is called.
  if (glowEnabled && glowIntensity > 0) {
    ctx.shadowColor = color;
    ctx.shadowBlur  = radius * GLOW_BLUR_FACTOR * glowIntensity;
  }

  // Head: small filled circle, centred above the middle
  const headRadius = radius * 0.28;
  const headCY     = y - radius * 0.25;

  ctx.beginPath();
  ctx.arc(x, headCY, headRadius, 0, Math.PI * 2);
  ctx.fill();

  // Shoulders: open arc below the head
  // The arc represents the top of the torso/shoulders silhouette
  const shoulderRadius = radius * 0.55;
  const shoulderCY     = y + radius * 0.35;
  const startAngle     = Math.PI + Math.PI * 0.2; // ~216°
  const endAngle       = -Math.PI * 0.2;           // ~-36° = ~324°

  ctx.beginPath();
  ctx.arc(x, shoulderCY, shoulderRadius, startAngle, endAngle, false);
  ctx.stroke();

  ctx.restore();
  ctx.globalAlpha = prevAlpha;
}

// ─── Work — Grid icon ("gate") ────────────────────────────────────────────────

/**
 * Draw the **Work** landmark: a 3×3 grid of small squares (portfolio/case icon).
 *
 * Geometry (centred at `(x, y)`, fits within `radius`):
 *   - Nine small filled squares arranged in a uniform 3×3 grid.
 *   - Grid spans ~90% of the bounding box; cells have equal padding.
 *
 * @param ctx     2D canvas rendering context.
 * @param x       Centre X in canvas pixels.
 * @param y       Centre Y in canvas pixels.
 * @param radius  Half the available pixel budget.
 * @param opts    Optional style overrides.
 */
export function drawGateLandmark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  opts: LandmarkDrawOptions = {},
): void {
  const color        = opts.color        ?? DEFAULT_COLOR;
  const alpha        = opts.alpha        ?? DEFAULT_ALPHA;
  const glowEnabled  = opts.glowEnabled  ?? true;
  const glowIntensity = opts.glowIntensity ?? 1.0;

  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * alpha;

  ctx.save();
  ctx.fillStyle = color;

  // ── Radial glow pass ──────────────────────────────────────────────────────
  // Uses ctx.shadowBlur — no extra fill() calls, so the 9-cell count stays exact.
  // Automatically cleaned up when ctx.restore() is called.
  if (glowEnabled && glowIntensity > 0) {
    ctx.shadowColor = color;
    ctx.shadowBlur  = radius * GLOW_BLUR_FACTOR * glowIntensity;
  }

  // Grid geometry
  const gridSize   = radius * 1.6;       // total bounding box side length
  const cols       = 3;
  const rows       = 3;
  const gap        = gridSize * 0.18;    // gap between cells
  const cellSize   = (gridSize - gap * (cols - 1)) / cols;
  const originX    = x - gridSize / 2;
  const originY    = y - gridSize / 2;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cx = originX + col * (cellSize + gap);
      const cy = originY + row * (cellSize + gap);
      // Rounded square cells
      const r = Math.max(1, cellSize * 0.2);
      roundRect(ctx, cx, cy, cellSize, cellSize, r);
      ctx.fill();
    }
  }

  ctx.restore();
  ctx.globalAlpha = prevAlpha;
}

// ─── Contact — Envelope icon ("beacon") ───────────────────────────────────────

/**
 * Draw the **Contact** landmark: an envelope / email icon.
 *
 * Geometry (centred at `(x, y)`, fits within `radius`):
 *   - Rectangular outline (the envelope body)
 *   - V-shaped flap drawn from the top two corners to the centre-top midpoint
 *     (the classic "open envelope" fold line)
 *
 * @param ctx     2D canvas rendering context.
 * @param x       Centre X in canvas pixels.
 * @param y       Centre Y in canvas pixels.
 * @param radius  Half the available pixel budget.
 * @param opts    Optional style overrides.
 */
export function drawBeaconLandmark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  opts: LandmarkDrawOptions = {},
): void {
  const color        = opts.color        ?? DEFAULT_COLOR;
  const alpha        = opts.alpha        ?? DEFAULT_ALPHA;
  const lineWidth    = opts.lineWidth    ?? DEFAULT_LINE_WIDTH;
  const glowEnabled  = opts.glowEnabled  ?? true;
  const glowIntensity = opts.glowIntensity ?? 1.0;

  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * alpha;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle   = 'transparent';
  ctx.lineWidth   = lineWidth;

  // ── Radial glow pass ──────────────────────────────────────────────────────
  // Uses ctx.shadowBlur — no extra stroke() calls emitted.
  // Automatically cleaned up when ctx.restore() is called.
  if (glowEnabled && glowIntensity > 0) {
    ctx.shadowColor = color;
    ctx.shadowBlur  = radius * GLOW_BLUR_FACTOR * glowIntensity;
  }

  // Envelope body
  const w = radius * 1.8;
  const h = radius * 1.2;
  const left   = x - w / 2;
  const top    = y - h / 2;
  const right  = x + w / 2;
  const bottom = y + h / 2;

  // Rectangle body
  ctx.beginPath();
  ctx.rect(left, top, w, h);
  ctx.stroke();

  // V-flap: top-left corner → centre-top midpoint → top-right corner
  // The "V" dips down to ~40% of the envelope height
  const flapDepth = h * 0.4;
  ctx.beginPath();
  ctx.moveTo(left,  top);
  ctx.lineTo(x,     top + flapDepth);
  ctx.lineTo(right, top);
  ctx.stroke();

  ctx.restore();
  ctx.globalAlpha = prevAlpha;
}

// ─── Generic Dispatch ──────────────────────────────────────────────────────────

/**
 * Dispatch to the appropriate per-type draw function based on `shapeType`.
 *
 * This is the primary entry point for rendering systems that hold a
 * `LandmarkConfigEntry` (from `landmarkConfig.ts`) and want to draw the
 * associated shape without a manual switch statement.
 *
 * @param ctx        2D canvas rendering context.
 * @param x          Centre X in canvas pixels.
 * @param y          Centre Y in canvas pixels.
 * @param radius     Half the available pixel budget (px).
 * @param shapeType  The `LandmarkShapeType` variant to draw.
 * @param opts       Optional style overrides.
 *
 * @example
 * const entry = LANDMARK_CONFIG.about;
 * const pixelBudget = 32;  // e.g. radar dot radius
 * drawLandmarkShape(ctx, cx, cy, pixelBudget * entry.size, entry.shapeType);
 */
export function drawLandmarkShape(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  shapeType: LandmarkShapeType,
  opts: LandmarkDrawOptions = {},
): void {
  switch (shapeType) {
    case 'ring':
      drawRingLandmark(ctx, x, y, radius, opts);
      break;
    case 'gate':
      drawGateLandmark(ctx, x, y, radius, opts);
      break;
    case 'beacon':
      drawBeaconLandmark(ctx, x, y, radius, opts);
      break;
    default: {
      // Exhaustive check — TypeScript will surface unhandled variants.
      const _exhaustive: never = shapeType;
      console.warn('[landmarkShapes] unhandled shapeType:', _exhaustive);
    }
  }
}

// ─── Internal Helpers ──────────────────────────────────────────────────────────

/**
 * Draw a rounded rectangle path onto `ctx`.
 *
 * Falls back to `ctx.roundRect` when available (Chrome 99+, Safari 15.4+),
 * otherwise draws four arcs manually so the function works on older WebKit
 * (e.g. older iOS Safari) without any polyfill.
 *
 * The function only creates the path — callers must call `ctx.fill()` or
 * `ctx.stroke()` themselves.
 *
 * @internal
 */
function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  // Guard: radius cannot exceed half of the shortest side
  const safeR = Math.min(r, w / 2, h / 2);

  // Use native roundRect when available (avoids manual arc math)
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, safeR);
    return;
  }

  // Manual fallback: four arcs at each corner
  ctx.beginPath();
  ctx.moveTo(x + safeR, y);
  ctx.lineTo(x + w - safeR, y);
  ctx.arcTo(x + w, y,         x + w,     y + safeR,     safeR);
  ctx.lineTo(x + w, y + h - safeR);
  ctx.arcTo(x + w, y + h,     x + w - safeR, y + h,     safeR);
  ctx.lineTo(x + safeR, y + h);
  ctx.arcTo(x,     y + h,     x,         y + h - safeR, safeR);
  ctx.lineTo(x,     y + safeR);
  ctx.arcTo(x,     y,         x + safeR, y,             safeR);
  ctx.closePath();
}
