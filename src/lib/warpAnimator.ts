/**
 * warpAnimator.ts — Time-based intensity animation for hyperspace warp transitions.
 *
 * Sits on top of HyperspaceController (which is stateless / immediate) and
 * drives the intensity uniform through a rAF-based eased interpolation loop.
 *
 * ─── Responsibilities ─────────────────────────────────────────────────────────
 *
 *   • animateOpen(origin, options?)
 *       Ramps intensity from its current value → peakIntensity using an
 *       entrance easing curve over configurable durationMs.
 *
 *   • animateClose(options?)
 *       Ramps intensity from its current value → 0 using an exit easing curve
 *       over configurable durationMs, then calls controller.close() to snap
 *       all uniform-driven effects to their passthrough idle state.
 *
 *   • cancel()
 *       Stops any in-flight animation without resetting uniforms.
 *       Intensity is left at whatever intermediate value it reached.
 *
 * ─── Easing defaults ──────────────────────────────────────────────────────────
 *
 *   Entrance (open): easeOutCubic — fast initial punch, smooth arrival at peak.
 *       Gives the warp effect a sense of sudden onset that settles into the
 *       full-intensity distortion field.
 *
 *   Exit (close):   easeInCubic  — smooth departure, fast final snap to zero.
 *       Mirrors the physics of leaving a warp field: gradual at first, then
 *       the distortion collapses quickly.
 *
 *   Both curves are configurable via options.easingFn.
 *
 * ─── Animation contract ───────────────────────────────────────────────────────
 *
 *   The animator drives controller.open(origin, intensity) each rAF tick.
 *   On close completion it calls controller.close() to finalise idle state.
 *
 *   Calling animateOpen while animateClose is in flight (or vice versa)
 *   cancels the in-flight animation and starts the new one from the current
 *   intensity — no discontinuity.
 *
 * ─── SSR safety ───────────────────────────────────────────────────────────────
 *
 *   requestAnimationFrame is only called at animation start, never at module
 *   load time.  The module is safe to import in SSR (Next.js server components)
 *   as long as animateOpen/animateClose are not called server-side.
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   import { warpAnimator } from '@/lib/warpAnimator';
 *
 *   // On sector crossing:
 *   warpAnimator.animateOpen({ x: rocketUV.x, y: rocketUV.y }, { peakIntensity: 0.8 });
 *
 *   // After the rocket has landed in the new sector:
 *   warpAnimator.animateClose({ durationMs: 500 });
 *
 *   // Interrupt / abort mid-transition:
 *   warpAnimator.cancel();
 */

import {
  HyperspaceController,
  hyperspaceController,
  type WarpOrigin,
} from "@/lib/hyperspaceController";
import { easeOutCubic, easeInCubic, lerp, clamp01 } from "@/lib/easing";

// ─── Public constants ─────────────────────────────────────────────────────────

/**
 * Default animation duration in milliseconds.
 *
 * 600 ms is long enough to feel intentional but short enough to keep sector
 * transitions snappy.  Override via options.durationMs.
 */
export const DEFAULT_DURATION_MS = 600;

/**
 * Default peak warp intensity used by animateOpen().
 *
 * 0.8 produces a strong hyperspace tunnel (dominant distortion, full-screen
 * visual effect) without extreme wrapping artefacts.
 *
 * Recommended ranges:
 *   0.3–0.5  subtle lens distortion (flyby feel)
 *   0.6–1.0  strong warp tunnel    (sector crossing — this default)
 *   > 1.0    extreme / artistic
 */
export const DEFAULT_PEAK_INTENSITY = 0.8;

/**
 * Default entrance easing function.
 * easeOutCubic: fast initial punch → smooth arrival at peak.
 */
export const DEFAULT_ENTRANCE_EASING = easeOutCubic;

/**
 * Default exit easing function.
 * easeInCubic: smooth departure → fast final snap to zero.
 */
export const DEFAULT_EXIT_EASING = easeInCubic;

// ─── Options types ────────────────────────────────────────────────────────────

/** Options for animateOpen(). */
export interface WarpOpenOptions {
  /**
   * Duration of the entrance ramp in milliseconds.
   * @default DEFAULT_DURATION_MS (600)
   */
  durationMs?: number;

  /**
   * Target peak intensity to reach at the end of the entrance ramp.
   * Passed to HyperspaceController.open() — clamped to [0, WARP_INTENSITY_MAX].
   * @default DEFAULT_PEAK_INTENSITY (0.8)
   */
  peakIntensity?: number;

  /**
   * Easing function applied to the normalised time parameter t ∈ [0, 1].
   * Must return a value ∈ [0, 1] for standard behaviour.
   * @default DEFAULT_ENTRANCE_EASING (easeOutCubic)
   */
  easingFn?: (t: number) => number;
}

/** Options for animateClose(). */
export interface WarpCloseOptions {
  /**
   * Duration of the exit ramp in milliseconds.
   * @default DEFAULT_DURATION_MS (600)
   */
  durationMs?: number;

  /**
   * Easing function applied to the normalised time parameter t ∈ [0, 1].
   * Must return a value ∈ [0, 1] for standard behaviour.
   * @default DEFAULT_EXIT_EASING (easeInCubic)
   */
  easingFn?: (t: number) => number;
}

// ─── Phase type ───────────────────────────────────────────────────────────────

/** Current animation phase. */
export type WarpAnimatorPhase = "idle" | "opening" | "closing";

// ─── WarpAnimator class ───────────────────────────────────────────────────────

/**
 * WarpAnimator — drives HyperspaceController intensity through eased rAF loops.
 *
 * Instantiate via the module-level `warpAnimator` singleton for production.
 * Inject a custom controller via the constructor for unit testing.
 *
 * @example
 * const anim = new WarpAnimator(mockController); // tests
 * const anim = warpAnimator;                     // production
 */
export class WarpAnimator {
  // ── Dependencies ──────────────────────────────────────────────────────────

  /** The controller this animator drives. Injected for testability. */
  private readonly _ctrl: HyperspaceController;

  // ── Animation state ────────────────────────────────────────────────────────

  /** Current phase of the animator. */
  private _phase: WarpAnimatorPhase = "idle";

  /** Active rAF handle — 0 when idle. */
  private _rafId = 0;

  /**
   * Wall-clock start timestamp of the current animation.
   * -1 is the sentinel value meaning "not yet initialised" — the real value
   * is captured on the first rAF tick so it accounts for any queuing delay.
   */
  private _startTime = -1;

  /** Duration of the current animation in milliseconds. */
  private _duration = DEFAULT_DURATION_MS;

  /** Warp origin held constant for the duration of the animation. */
  private _origin: WarpOrigin = { x: 0.5, y: 0.5 };

  /** Intensity at the start of the current animation (snapshot on kick-off). */
  private _startIntensity = 0;

  /** Intensity target at the end of the current animation. */
  private _targetIntensity = 0;

  /** Easing function for the current animation. */
  private _easingFn: (t: number) => number = DEFAULT_ENTRANCE_EASING;

  // ── Constructor ────────────────────────────────────────────────────────────

  constructor(ctrl: HyperspaceController = hyperspaceController) {
    this._ctrl = ctrl;
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Begin the entrance ramp: animate intensity from its current value up to
   * peakIntensity over durationMs using the entrance easing curve.
   *
   * If an animation is already in flight (opening or closing) it is cancelled
   * and the new ramp starts from the intensity value the controller currently
   * holds — no discontinuity.
   *
   * Calling animateOpen() with durationMs = 0 completes in a single rAF tick
   * (the intensity jumps directly to peak).
   *
   * @param origin     UV-space warp focal point — locked for the duration.
   * @param options    Configurable duration, peak intensity, and easing curve.
   */
  animateOpen(origin: WarpOrigin, options: WarpOpenOptions = {}): void {
    this._cancelRaf();

    this._origin          = { x: origin.x, y: origin.y };
    this._startIntensity  = this._ctrl.intensity;
    this._targetIntensity = options.peakIntensity   ?? DEFAULT_PEAK_INTENSITY;
    this._duration        = options.durationMs      ?? DEFAULT_DURATION_MS;
    this._easingFn        = options.easingFn        ?? DEFAULT_ENTRANCE_EASING;
    this._startTime       = -1; // captured on first tick
    this._phase           = "opening";

    this._rafId = requestAnimationFrame(this._tick);
  }

  /**
   * Begin the exit ramp: animate intensity from its current value down to 0
   * over durationMs using the exit easing curve.  On completion calls
   * controller.close() to finalise the idle shader state.
   *
   * If an animation is already in flight it is cancelled and the exit ramp
   * starts from the intensity value the controller currently holds.
   *
   * If the controller is already closed and idle, this is a no-op — no rAF
   * is scheduled.
   *
   * @param options  Configurable duration and easing curve.
   */
  animateClose(options: WarpCloseOptions = {}): void {
    // Guard: nothing to close if already idle and controller is closed
    if (this._phase === "idle" && !this._ctrl.isOpen) return;

    this._cancelRaf();

    this._origin          = { x: this._ctrl.origin.x, y: this._ctrl.origin.y };
    this._startIntensity  = this._ctrl.intensity;
    this._targetIntensity = 0;
    this._duration        = options.durationMs ?? DEFAULT_DURATION_MS;
    this._easingFn        = options.easingFn   ?? DEFAULT_EXIT_EASING;
    this._startTime       = -1; // captured on first tick
    this._phase           = "closing";

    this._rafId = requestAnimationFrame(this._tick);
  }

  /**
   * Cancel any in-flight animation.
   *
   * Stops the rAF loop immediately.  Intensity is left at whatever value the
   * controller currently holds — no reset.  Phase transitions to "idle".
   *
   * Safe to call when already idle (no-op).
   */
  cancel(): void {
    this._cancelRaf();
    this._phase = "idle";
  }

  // ── State accessors ────────────────────────────────────────────────────────

  /**
   * True when an animation (opening or closing) is currently in flight.
   */
  get isAnimating(): boolean {
    return this._phase !== "idle";
  }

  /**
   * Current animation phase: "idle" | "opening" | "closing".
   */
  get phase(): WarpAnimatorPhase {
    return this._phase;
  }

  // ── Private internals ──────────────────────────────────────────────────────

  /**
   * rAF tick — advances the animation by one frame.
   *
   * Arrow function so `this` is always the WarpAnimator instance, matching
   * the pattern used in RenderLoop._tick.
   */
  private _tick = (timestamp: number): void => {
    // Defensive guard — should not happen, but avoids runaway rAF if cancel()
    // races with a pending frame in the microtask queue.
    if (this._phase === "idle") return;

    // Capture start time on the first tick (avoids accumulated queuing delay
    // between animateOpen/animateClose call and the first rAF dispatch).
    if (this._startTime < 0) {
      this._startTime = timestamp;
    }

    // ── Compute normalised, eased progress ────────────────────────────────────
    const elapsed  = timestamp - this._startTime;
    const t        = clamp01(this._duration > 0 ? elapsed / this._duration : 1);
    const easedT   = this._easingFn(t);
    const intensity = lerp(this._startIntensity, this._targetIntensity, easedT);

    // ── Drive the controller ──────────────────────────────────────────────────
    this._ctrl.open(this._origin, intensity);

    // ── Check for completion ──────────────────────────────────────────────────
    if (t >= 1) {
      if (this._phase === "closing") {
        // Final controller.close() snaps all shader uniforms to idle (zero-cost
        // fast path) and sets isOpen = false.
        this._ctrl.close();
      }
      this._phase  = "idle";
      this._rafId  = 0;
      return; // Do NOT schedule another tick.
    }

    // ── Continue loop ─────────────────────────────────────────────────────────
    this._rafId = requestAnimationFrame(this._tick);
  };

  /**
   * Cancel the active rAF handle if one is pending.
   * Clears _rafId but does NOT set _phase to idle — caller is responsible.
   */
  private _cancelRaf(): void {
    if (this._rafId !== 0) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
  }
}

// ─── Module-level singleton ───────────────────────────────────────────────────

/**
 * Module-level singleton — one warp animator per page.
 *
 * Import and use directly from any client component:
 *
 *   import { warpAnimator } from '@/lib/warpAnimator';
 *
 *   // Sector crossing — full open/close cycle:
 *   warpAnimator.animateOpen({ x: rocketUV.x, y: rocketUV.y });
 *   // ... after rocket arrives in new sector:
 *   warpAnimator.animateClose();
 *
 * Drives the module-level `hyperspaceController` singleton which in turn
 * drives FluidScene's display shader + post-process pipeline.
 */
export const warpAnimator = new WarpAnimator(hyperspaceController);
