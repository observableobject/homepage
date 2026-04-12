/**
 * proximityConstants.ts — Configurable proximity-detection thresholds
 *
 * Single source of truth for all dock-proximity tuning values.
 * Import from here (not from proximityStore) when you need raw constants.
 *
 * ## Platform strategy
 *
 *   Desktop (mouse / trackpad):
 *     DOCK_THRESHOLD_DESKTOP_UV = 0.15 → 15% of viewport extent
 *     At 1080 px this is ≈ 162 px — intentional aim required.
 *
 *   Mobile (touch / coarse pointer):
 *     DOCK_THRESHOLD_MOBILE_MULTIPLIER = 2.5 (within the 2–3× spec range)
 *     DOCK_THRESHOLD_MOBILE_UV = 0.375 → 37.5% of viewport extent
 *     Compensates for fat-finger imprecision and the joystick control model.
 *
 * ## Tuning guide
 *
 *   Desktop threshold:
 *     0.10 — tight (requires deliberate approach)
 *     0.15 — default (comfortable, feels intentional)
 *     0.25 — loose (activates near sector entry)
 *
 *   Mobile multiplier:
 *     2.0  — minimum forgiving (still requires approach)
 *     2.5  — default (generous on small screens)
 *     3.0  — maximum forgiving (activates from sector periphery)
 *
 * @module
 */

// ─── Desktop threshold ─────────────────────────────────────────────────────────

/**
 * Dock-ready proximity threshold for desktop (mouse/keyboard) devices.
 *
 * UV space [0,1]²; 0.15 = 15% of viewport's full extent.
 * Requires deliberate navigation toward the landmark but is not pixel-perfect.
 */
export const DOCK_THRESHOLD_DESKTOP_UV = 0.15;

// ─── Mobile multiplier ─────────────────────────────────────────────────────────

/**
 * Multiplier applied to the desktop threshold on touch/coarse-pointer devices.
 *
 * Spec: 2–3× desktop value.  Default 2.5 — midpoint of the allowed range.
 * Increase toward 3.0 if playtesting reveals mobile users miss the dock zone.
 * Decrease toward 2.0 if mobile docking triggers too eagerly on sector entry.
 */
export const DOCK_THRESHOLD_MOBILE_MULTIPLIER = 2.5;

// ─── Derived mobile threshold ──────────────────────────────────────────────────

/**
 * Dock-ready proximity threshold for mobile (touch/coarse-pointer) devices.
 *
 * Derived: DOCK_THRESHOLD_DESKTOP_UV × DOCK_THRESHOLD_MOBILE_MULTIPLIER.
 * Exported as a pre-computed constant so hot-path code avoids runtime multiply.
 */
export const DOCK_THRESHOLD_MOBILE_UV =
  DOCK_THRESHOLD_DESKTOP_UV * DOCK_THRESHOLD_MOBILE_MULTIPLIER;
