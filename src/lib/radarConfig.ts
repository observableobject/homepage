/**
 * radarConfig.ts — Radar overlay configuration constants
 *
 * Single source of truth for all radar display parameters.
 * Change values here; all consuming systems update automatically.
 *
 * ## Design intent
 *   v1: Arrow-only mode — one directional arrow per content sector,
 *   pointing from the current sector toward each destination via the
 *   shortest wrapped path on the 5×5 toroidal grid.
 *
 *   Architected for extensibility: `RadarMode` is a union type so
 *   future modes (mini-map, distance rings, etc.) can be added by
 *   extending the union and branching in `RadarOverlay`.
 *
 * @module
 */

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Corner anchor for the radar HUD.
 * Change `RADAR_CONFIG.position` to relocate the overlay.
 */
export type RadarPosition =
  | 'bottom-right'
  | 'top-right'
  | 'bottom-left'
  | 'top-left';

/**
 * Display mode for the radar.
 * v1 supports 'arrow' only. Extend this union for future modes.
 */
export type RadarMode = 'arrow';

// ─── Configuration ────────────────────────────────────────────────────────────

/**
 * Radar display configuration.
 *
 * All values are read by `RadarOverlay` at render time.
 * Changing a value here takes effect on the next React render.
 */
export const RADAR_CONFIG = {
  /**
   * Enable / disable the radar overlay entirely.
   * When false, `RadarOverlay` renders nothing (no DOM node).
   */
  enabled: true,

  /**
   * Radar display mode.
   * 'arrow' — directional arrow per content sector (v1 default).
   */
  mode: 'arrow' as RadarMode,

  /**
   * Corner anchor for the radar HUD.
   * 'bottom-right' positions the radar above the mobile joystick area.
   */
  position: 'bottom-right' as RadarPosition,

  /**
   * Radius of the radar ring circle in CSS pixels.
   * Arrows radiate from center; ring is drawn at this radius.
   */
  ringRadiusPx: 28,

  /**
   * Arrow shaft starts at this fraction of `ringRadiusPx` from center.
   * 0.25 = 25% of ring radius → leaves a small gap around center point.
   */
  arrowInsetFraction: 0.25,

  /**
   * Whether to render the faint outer ring circle.
   * Provides a visual frame for the arrows.
   */
  showRing: true,

  /**
   * Whether to render sector name labels at arrow tips.
   * Labels are rendered in a small monospace font past the ring edge.
   */
  showLabels: true,

  /**
   * Padding from arrow tip to label center, in CSS pixels.
   * Controls how far outside the ring the label text sits.
   */
  labelOffsetPx: 13,

  /**
   * Margin from the screen edge to the radar overlay container, in CSS pixels.
   * Also applied as safe-area inset offset on mobile.
   */
  marginPx: 20,

  /**
   * Global opacity of the radar overlay (0 = invisible, 1 = fully opaque).
   * Keeps the radar subtle so it complements rather than dominates the fluid sim.
   */
  opacity: 0.55,
} as const;

export type RadarConfig = typeof RADAR_CONFIG;
