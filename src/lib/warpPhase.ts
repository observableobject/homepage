/**
 * warpPhase.ts — Warp transition phase primitives.
 *
 * Defines the three-phase hyperspace warp model:
 *
 *   ENTRY  → intensity ramps 0 → peak (rocket crossing sector boundary)
 *   TUNNEL → intensity held at peak (fluid params cross-fade between sectors)
 *   EXIT   → intensity ramps peak → 0 (rocket arrives in new sector)
 *
 * Each phase has a dedicated duration and easing curve, summing to a total
 * transition window of 1–2 s.  All values are configurable — override
 * `WARP_EASING_CONFIG` at the call site or fork `DEFAULT_WARP_EASING_CONFIG`
 * to create a custom preset.
 *
 * ─── Relationship to existing modules ─────────────────────────────────────────
 *
 *   warpAnimator.ts (two-phase open/close) is a lower-level primitive that
 *   drives HyperspaceController intensity.  This file defines the higher-level
 *   three-phase model that orchestrates warpAnimator calls plus sector-param
 *   cross-fading during the tunnel phase.
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   import {
 *     WarpPhase,
 *     WARP_PHASE_DURATIONS_MS,
 *     WARP_TOTAL_DURATION_MS,
 *     DEFAULT_WARP_EASING_CONFIG,
 *     type WarpEasingConfig,
 *   } from '@/lib/warpPhase';
 *
 *   // Check current phase
 *   if (phase === WarpPhase.TUNNEL) { ... }
 *
 *   // Schedule phases
 *   const entryMs  = WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY];
 *   const tunnelMs = WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
 *   const exitMs   = WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT];
 *
 *   // Custom easing
 *   const myConfig: WarpEasingConfig = {
 *     ...DEFAULT_WARP_EASING_CONFIG,
 *     [WarpPhase.ENTRY]: myCustomEase,
 *   };
 */

import {
  easeOutCubic,
  easeInCubic,
  linear,
} from "@/lib/easing";

// ─── Phase enum ───────────────────────────────────────────────────────────────

/**
 * Ordered phases of a hyperspace warp transition.
 *
 * Values are assigned explicit numeric indices so they can be used as
 * array keys in phase-indexed lookup tables (e.g. `WARP_PHASE_DURATIONS_MS`).
 *
 * State machine:
 *
 *   IDLE ──[sector crossing detected]──► ENTRY
 *        ◄──[entry complete]──────────── ENTRY ──► TUNNEL
 *                                        TUNNEL ──► EXIT
 *                                        EXIT ──[exit complete]──► IDLE
 */
export enum WarpPhase {
  /** No warp in progress.  Intensity = 0. */
  IDLE   = 0,
  /**
   * Intensity ramps from 0 → peak.
   *
   * Triggered the moment the rocket crosses a sector boundary.
   * Duration: WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY].
   */
  ENTRY  = 1,
  /**
   * Intensity held at peak while fluid params cross-fade between sectors.
   *
   * This is the "wormhole interior" — maximum visual effect, sector params
   * are blending underneath.
   * Duration: WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL].
   */
  TUNNEL = 2,
  /**
   * Intensity ramps from peak → 0.
   *
   * The rocket has arrived in the new sector; the warp effect dissipates.
   * Duration: WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT].
   */
  EXIT   = 3,
}

// ─── Timing constants ─────────────────────────────────────────────────────────

/**
 * Per-phase duration in milliseconds.
 *
 * Indexed by WarpPhase enum value.  IDLE (0) is not a timed phase and has
 * no entry in this map — accessing it returns `undefined`.
 *
 * Default breakdown:
 *   ENTRY  400 ms — fast punch to peak intensity
 *   TUNNEL 300 ms — brief wormhole hold for cross-fade
 *   EXIT   500 ms — gradual dissipation into the new sector
 *   ─────────────────
 *   TOTAL 1200 ms  (within the 1–2 s design constraint)
 *
 * Aesthetic rationale:
 *   • ENTRY is shortest — the onset should feel sudden (physical "snap in").
 *   • TUNNEL is short but perceptible — enough time to feel the new sector
 *     fluid params bleeding in beneath the warp effect.
 *   • EXIT is longest — the arrival should feel like deceleration, not
 *     an abrupt cut.  Gives the eye time to read the new sector colour.
 */
export const WARP_PHASE_DURATIONS_MS: Readonly<Record<WarpPhase.ENTRY | WarpPhase.TUNNEL | WarpPhase.EXIT, number>> = {
  [WarpPhase.ENTRY]:  400,
  [WarpPhase.TUNNEL]: 300,
  [WarpPhase.EXIT]:   500,
} as const;

/**
 * Total warp transition duration in milliseconds.
 *
 * Always equals the sum of ENTRY + TUNNEL + EXIT durations.
 * Re-computed from `WARP_PHASE_DURATIONS_MS` so they stay in sync.
 *
 * Default: 1200 ms.
 */
export const WARP_TOTAL_DURATION_MS: number =
  WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
  WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL] +
  WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT];

/**
 * Peak warp intensity held during the TUNNEL phase.
 *
 * Shared default so ENTRY ramp target and EXIT ramp start are always
 * consistent.  Override per-transition by passing a custom peakIntensity.
 *
 * 0.8 — strong hyperspace tunnel without extreme wrapping artefacts.
 * See HyperspaceController for the full intensity range reference.
 */
export const WARP_PEAK_INTENSITY = 0.8;

// ─── Easing config ────────────────────────────────────────────────────────────

/**
 * Per-phase easing configuration for a warp transition.
 *
 * Each key maps a WarpPhase to a scalar easing function `(t: number) => number`
 * where t ∈ [0, 1] → [0, 1].
 *
 * Only the active phases (ENTRY, TUNNEL, EXIT) require easing functions.
 * The TUNNEL easing governs how the intensity is maintained across the hold
 * phase — typically `linear` since the intensity should be constant.
 *
 * @example
 * // Custom entry with a dramatic elastic feel:
 * const myConfig: WarpEasingConfig = {
 *   ...DEFAULT_WARP_EASING_CONFIG,
 *   [WarpPhase.ENTRY]: easeOutElastic,
 * };
 */
export interface WarpEasingConfig {
  /** Easing for the 0 → peak intensity ramp during ENTRY. */
  [WarpPhase.ENTRY]:  (t: number) => number;
  /**
   * Easing applied while the intensity is "held" at peak during TUNNEL.
   * Almost always `linear` — the point of the tunnel is constant intensity.
   * Provided for completeness in case of artistic variations.
   */
  [WarpPhase.TUNNEL]: (t: number) => number;
  /** Easing for the peak → 0 intensity ramp during EXIT. */
  [WarpPhase.EXIT]:   (t: number) => number;
}

/**
 * Default per-phase easing curves.
 *
 * ENTRY  — easeOutCubic: fast initial punch → smooth arrival at peak.
 *   Rationale: the onset of a warp should feel sudden — easeOut front-loads
 *   the acceleration so the effect "snaps in" rather than fading in gently.
 *
 * TUNNEL — linear: constant hold at peak.
 *   Rationale: the wormhole interior is at maximum intensity throughout;
 *   no interpolation needed.  Linear is a no-op identity for constant values.
 *
 * EXIT   — easeInCubic: smooth departure → fast final snap to zero.
 *   Rationale: mirrors the physics of leaving a warp field.  The distortion
 *   lingers for a moment then collapses quickly, reinforcing the sense of
 *   "passing through" rather than a slow fade.
 *
 * Override individual phases:
 *   const custom: WarpEasingConfig = {
 *     ...DEFAULT_WARP_EASING_CONFIG,
 *     [WarpPhase.EXIT]: easeOutCubic,  // gentle landing instead
 *   };
 */
export const DEFAULT_WARP_EASING_CONFIG: WarpEasingConfig = {
  [WarpPhase.ENTRY]:  easeOutCubic,
  [WarpPhase.TUNNEL]: linear,
  [WarpPhase.EXIT]:   easeInCubic,
} as const;

// ─── Helper: compute phase at elapsed time ────────────────────────────────────

/**
 * Given an elapsed time within a warp transition, return the current phase
 * and the normalised progress t ∈ [0, 1] within that phase.
 *
 * @param elapsedMs   Milliseconds elapsed since the transition started.
 * @param durations   Per-phase durations (defaults to WARP_PHASE_DURATIONS_MS).
 * @returns           `{ phase, t }` — current WarpPhase and progress within it.
 *
 * @example
 * const { phase, t } = warpPhaseAtTime(elapsed, WARP_PHASE_DURATIONS_MS);
 * if (phase === WarpPhase.ENTRY) {
 *   const intensity = lerp(0, WARP_PEAK_INTENSITY, easingConfig[phase](t));
 * }
 */
export function warpPhaseAtTime(
  elapsedMs: number,
  durations: Readonly<Record<WarpPhase.ENTRY | WarpPhase.TUNNEL | WarpPhase.EXIT, number>> = WARP_PHASE_DURATIONS_MS,
): { phase: WarpPhase; t: number } {
  const entryEnd  = durations[WarpPhase.ENTRY];
  const tunnelEnd = entryEnd + durations[WarpPhase.TUNNEL];
  const exitEnd   = tunnelEnd + durations[WarpPhase.EXIT];

  if (elapsedMs < 0) {
    return { phase: WarpPhase.IDLE, t: 0 };
  }

  if (elapsedMs < entryEnd) {
    const t = durations[WarpPhase.ENTRY] > 0
      ? elapsedMs / durations[WarpPhase.ENTRY]
      : 1;
    return { phase: WarpPhase.ENTRY, t: Math.min(1, t) };
  }

  if (elapsedMs < tunnelEnd) {
    const t = durations[WarpPhase.TUNNEL] > 0
      ? (elapsedMs - entryEnd) / durations[WarpPhase.TUNNEL]
      : 1;
    return { phase: WarpPhase.TUNNEL, t: Math.min(1, t) };
  }

  if (elapsedMs < exitEnd) {
    const t = durations[WarpPhase.EXIT] > 0
      ? (elapsedMs - tunnelEnd) / durations[WarpPhase.EXIT]
      : 1;
    return { phase: WarpPhase.EXIT, t: Math.min(1, t) };
  }

  // Past the end of the transition
  return { phase: WarpPhase.IDLE, t: 1 };
}
