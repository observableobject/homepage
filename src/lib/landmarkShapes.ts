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

// ─── Universal landmark — Pulsating blob ─────────────────────────────────────

/**
 * Fixed radial offsets for the organic blob shape.
 * Pre-computed so the shape is consistent across frames —
 * only the radius pulses with glowIntensity.
 */
const BLOB_OFFSETS = [0.12, -0.18, 0.15, -0.10, 0.20, -0.14, 0.10, -0.16];
const BLOB_POINTS  = BLOB_OFFSETS.length;

/**
 * Draw the universal pulsating blob landmark.
 *
 * Used for ALL sector types (about, work, contact) — matches the organic
 * blob aesthetic from the original BlobDeformation component.  The blob
 * radius breathes with `glowIntensity` so the LandmarkCanvas animation
 * clock drives a unified pulsating-sphere effect.
 *
 * @param ctx     2D canvas rendering context.
 * @param x       Centre X in canvas pixels.
 * @param y       Centre Y in canvas pixels.
 * @param radius  Half the available pixel budget.
 * @param opts    Optional style overrides.
 */
export function drawBlobLandmark(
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

  // Radius breathes between 85% and 100% of the budget based on glow phase.
  const pulsedR = radius * (0.85 + 0.15 * glowIntensity);

  const prevAlpha = ctx.globalAlpha;
  ctx.save();
  ctx.fillStyle = color;

  if (glowEnabled && glowIntensity > 0) {
    ctx.shadowColor = color;
    ctx.shadowBlur  = radius * GLOW_BLUR_FACTOR * 1.4 * glowIntensity;
  }

  // ── Outer diffuse halo ────────────────────────────────────────────────────
  ctx.globalAlpha = alpha * 0.10 * glowIntensity;
  ctx.beginPath();
  ctx.arc(x, y, pulsedR * 1.15, 0, Math.PI * 2);
  ctx.fill();

  // ── Middle ring (semi-transparent) ────────────────────────────────────────
  ctx.shadowBlur = 0;
  ctx.globalAlpha = alpha * 0.22;
  ctx.beginPath();
  ctx.arc(x, y, pulsedR * 0.82, 0, Math.PI * 2);
  ctx.fill();

  // ── Organic blob outline via smooth quadratic beziers ─────────────────────
  //
  // Points are placed radially around (x, y) with small deterministic offsets
  // that create an amoeba-like silhouette.  The offset magnitude is scaled by
  // glowIntensity so the shape subtly morphs as it breathes.
  ctx.globalAlpha = alpha * (0.55 + 0.2 * glowIntensity);

  const wobble = 0.45 * glowIntensity; // morphing amplitude

  // Compute all blob vertex positions
  const bx: number[] = [];
  const by: number[] = [];
  for (let i = 0; i < BLOB_POINTS; i++) {
    const angle = (i / BLOB_POINTS) * Math.PI * 2 - Math.PI / 2;
    const r     = pulsedR * (0.78 + BLOB_OFFSETS[i] * wobble);
    bx.push(x + Math.cos(angle) * r);
    by.push(y + Math.sin(angle) * r);
  }

  ctx.beginPath();
  // Smooth closed loop: each segment uses the midpoint of adjacent vertices
  // as the "hard" point, and the vertex itself as the control point —
  // this guarantees C1 continuity with no cusps.
  for (let i = 0; i < BLOB_POINTS; i++) {
    const ni  = (i + 1) % BLOB_POINTS;
    const mx  = (bx[i] + bx[ni]) / 2;
    const my  = (by[i] + by[ni]) / 2;
    if (i === 0) ctx.moveTo(mx, my);
    ctx.quadraticCurveTo(bx[i], by[i], mx, my);
  }
  ctx.closePath();
  ctx.fill();

  // ── Bright core highlight ─────────────────────────────────────────────────
  ctx.shadowBlur = 0;
  ctx.globalAlpha = alpha * (0.70 + 0.20 * glowIntensity);
  ctx.beginPath();
  ctx.arc(x - pulsedR * 0.18, y - pulsedR * 0.18, pulsedR * 0.28, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
  ctx.globalAlpha = prevAlpha;
}

// ─── Legacy named exports (kept for backward compat with radar / tests) ───────

/** @deprecated — use drawBlobLandmark instead */
export function drawRingLandmark(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, radius: number,
  opts: LandmarkDrawOptions = {},
): void { drawBlobLandmark(ctx, x, y, radius, opts); }

/** @deprecated — use drawBlobLandmark instead */
export function drawGateLandmark(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, radius: number,
  opts: LandmarkDrawOptions = {},
): void { drawBlobLandmark(ctx, x, y, radius, opts); }

/** @deprecated — use drawBlobLandmark instead */
export function drawBeaconLandmark(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, radius: number,
  opts: LandmarkDrawOptions = {},
): void { drawBlobLandmark(ctx, x, y, radius, opts); }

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
  // All landmark types render as the same pulsating blob for a unified aesthetic.
  // The shapeType parameter is kept for future differentiation if needed.
  void shapeType;
  drawBlobLandmark(ctx, x, y, radius, opts);
}

