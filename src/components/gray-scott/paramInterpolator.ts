/**
 * Gray-Scott Parameter Interpolation State Manager
 *
 * Tracks current / target / start values for the four simulation parameters
 * that must cross-fade smoothly when the user cycles presets:
 *
 *   F     — feed rate
 *   k     — kill rate
 *   diffA — diffusion coefficient of U (activator)
 *   diffB — diffusion coefficient of V (inhibitor)
 *
 * Advances state per-frame by calling `advance(deltaMs)`.
 * Reads the live interpolated snapshot with `getInterpolatedParams()`.
 *
 * Design notes:
 *   • Easing curve is injected at construction — no hard-wired function.
 *   • Duration is configurable per-call to `setTarget()`.
 *   • All arithmetic is scalar lerp — no allocations per frame.
 *   • Module has zero side-effects; safe to use in SSR / test contexts.
 */

import { lerp, clamp01 } from '@/lib/easing';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * The four Gray-Scott parameters managed by the interpolator.
 * Names match the uniform names used in the GLSL simulation shader.
 */
export interface GrayScottParams {
  /** Feed rate — replenishment of U from reservoir */
  F: number;
  /** Kill rate — removal of V from system */
  k: number;
  /** Diffusion coefficient of chemical U (activator) */
  diffA: number;
  /** Diffusion coefficient of chemical V (inhibitor) */
  diffB: number;
}

/**
 * Internal per-parameter tracking record.
 * Kept separate from the public snapshot to avoid allocation on every read.
 */
interface ParamTrack {
  start: number;
  current: number;
  target: number;
}

/**
 * Easing function signature — maps progress t ∈ [0, 1] → [0, 1].
 * Any function from `@/lib/easing` satisfies this.
 */
export type EasingFn = (t: number) => number;

/**
 * Options accepted by `ParamInterpolator` constructor.
 */
export interface ParamInterpolatorOptions {
  /**
   * Initial parameter values. Typically from the default preset.
   */
  initial: GrayScottParams;

  /**
   * Easing function applied to the normalised progress before lerp.
   * Defaults to `easeInOutCubic` from `@/lib/easing` if not provided.
   * Injecting allows callers to swap curves without touching this module.
   */
  easingFn?: EasingFn;

  /**
   * Default transition duration in milliseconds.
   * Used when `setTarget()` is called without an explicit duration.
   * @default 2000
   */
  defaultDurationMs?: number;
}

// ---------------------------------------------------------------------------
// Default easing — cubic in-out for organic, biological feel
// ---------------------------------------------------------------------------

function defaultEasing(t: number): number {
  // Cubic ease-in-out: smooth acceleration + deceleration
  return t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1;
}

// ---------------------------------------------------------------------------
// ParamInterpolator
// ---------------------------------------------------------------------------

/**
 * Stateful manager for smooth Gray-Scott parameter transitions.
 *
 * Usage:
 * ```ts
 * const interp = new ParamInterpolator({ initial: DEFAULT_PRESET_PARAMS });
 *
 * // When user cycles palette:
 * interp.setTarget({ F: 0.035, k: 0.065, diffA: 0.2097, diffB: 0.1050 });
 *
 * // In animation loop (called every frame):
 * interp.advance(deltaMs);
 * const params = interp.getInterpolatedParams();
 * // → upload params to GPU uniforms
 * ```
 */
export class ParamInterpolator {
  // Per-parameter tracks
  private readonly _F: ParamTrack;
  private readonly _k: ParamTrack;
  private readonly _diffA: ParamTrack;
  private readonly _diffB: ParamTrack;

  /** Easing curve used for all transitions */
  private readonly _easingFn: EasingFn;

  /** Default transition duration in milliseconds */
  private readonly _defaultDurationMs: number;

  /**
   * Wall-clock elapsed time for the current transition, in milliseconds.
   * Resets to 0 on every `setTarget()` call.
   */
  private _elapsedMs: number = 0;

  /**
   * Duration of the current transition in milliseconds.
   * Set by `setTarget()`.
   */
  private _durationMs: number;

  /**
   * True when the interpolator has reached its target and is idle.
   * `advance()` is a no-op while idle, costing almost nothing per frame.
   */
  private _isIdle: boolean = true;

  // Cached snapshot — avoids object allocation on every `getInterpolatedParams()` call.
  private _snapshot: GrayScottParams;

  constructor(options: ParamInterpolatorOptions) {
    const { initial, easingFn, defaultDurationMs = 2000 } = options;

    this._easingFn = easingFn ?? defaultEasing;
    this._defaultDurationMs = defaultDurationMs;
    this._durationMs = defaultDurationMs;

    // Initialise all tracks at the same start / current / target value.
    this._F = { start: initial.F, current: initial.F, target: initial.F };
    this._k = { start: initial.k, current: initial.k, target: initial.k };
    this._diffA = { start: initial.diffA, current: initial.diffA, target: initial.diffA };
    this._diffB = { start: initial.diffB, current: initial.diffB, target: initial.diffB };

    // Snapshot starts at the initial values.
    this._snapshot = { ...initial };
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Begin a smooth transition to new parameter values.
   *
   * Calling `setTarget()` while a transition is already in progress starts
   * a new transition from the *current interpolated position* — so the
   * motion never jumps, even when the user cycles presets rapidly.
   *
   * @param target     New parameter values to interpolate toward.
   * @param durationMs Transition duration in ms (defaults to `defaultDurationMs`).
   */
  setTarget(target: GrayScottParams, durationMs?: number): void {
    // Capture current interpolated values as the new start points.
    this._F.start = this._F.current;
    this._k.start = this._k.current;
    this._diffA.start = this._diffA.current;
    this._diffB.start = this._diffB.current;

    // Install new targets.
    this._F.target = target.F;
    this._k.target = target.k;
    this._diffA.target = target.diffA;
    this._diffB.target = target.diffB;

    // Reset elapsed counter and set duration.
    this._elapsedMs = 0;
    this._durationMs = durationMs ?? this._defaultDurationMs;
    this._isIdle = false;
  }

  /**
   * Advance the interpolation by `deltaMs` milliseconds.
   *
   * Call once per animation frame with the frame delta time.
   * No-ops when idle (transition complete) — safe to call unconditionally.
   *
   * @param deltaMs Elapsed time since last frame in milliseconds.
   */
  advance(deltaMs: number): void {
    if (this._isIdle) return;

    this._elapsedMs += deltaMs;

    // Compute normalised progress ∈ [0, 1].
    const raw = clamp01(this._elapsedMs / this._durationMs);
    const eased = this._easingFn(raw);

    // Lerp each parameter.
    this._F.current = lerp(this._F.start, this._F.target, eased);
    this._k.current = lerp(this._k.start, this._k.target, eased);
    this._diffA.current = lerp(this._diffA.start, this._diffA.target, eased);
    this._diffB.current = lerp(this._diffB.start, this._diffB.target, eased);

    // Snap to target and go idle when done.
    if (raw >= 1) {
      this._F.current = this._F.target;
      this._k.current = this._k.target;
      this._diffA.current = this._diffA.target;
      this._diffB.current = this._diffB.target;
      this._isIdle = true;
    }

    // Update cached snapshot in-place (no allocation).
    this._snapshot.F = this._F.current;
    this._snapshot.k = this._k.current;
    this._snapshot.diffA = this._diffA.current;
    this._snapshot.diffB = this._diffB.current;
  }

  /**
   * Returns the current interpolated parameter snapshot.
   *
   * The returned object is the *same reference* every call — mutating it
   * externally would corrupt internal state. Treat it as read-only or spread
   * it: `const safe = { ...interp.getInterpolatedParams() }`.
   *
   * @returns Live snapshot of interpolated F / k / diffA / diffB.
   */
  getInterpolatedParams(): Readonly<GrayScottParams> {
    return this._snapshot;
  }

  // -------------------------------------------------------------------------
  // Diagnostic helpers (useful for debugging / dev-tools)
  // -------------------------------------------------------------------------

  /**
   * Normalised progress of the current transition ∈ [0, 1].
   * Returns 1 when idle.
   */
  get progress(): number {
    if (this._isIdle) return 1;
    return clamp01(this._elapsedMs / this._durationMs);
  }

  /** True when no transition is running. */
  get isIdle(): boolean {
    return this._isIdle;
  }

  /** Elapsed time of the current transition in milliseconds. */
  get elapsedMs(): number {
    return this._elapsedMs;
  }

  /** Duration of the current transition in milliseconds. */
  get durationMs(): number {
    return this._durationMs;
  }

  /**
   * Target parameter values for the current (or last completed) transition.
   */
  get target(): Readonly<GrayScottParams> {
    return {
      F: this._F.target,
      k: this._k.target,
      diffA: this._diffA.target,
      diffB: this._diffB.target,
    };
  }

  /**
   * Start parameter values for the current (or last completed) transition.
   */
  get start(): Readonly<GrayScottParams> {
    return {
      F: this._F.start,
      k: this._k.start,
      diffA: this._diffA.start,
      diffB: this._diffB.start,
    };
  }

  /**
   * Immediately snap to target without interpolation.
   * Useful for hard resets (e.g., page load or preset reset keybinding).
   */
  snapToTarget(): void {
    this._F.start = this._F.current = this._F.target;
    this._k.start = this._k.current = this._k.target;
    this._diffA.start = this._diffA.current = this._diffA.target;
    this._diffB.start = this._diffB.current = this._diffB.target;
    this._elapsedMs = this._durationMs;
    this._isIdle = true;

    this._snapshot.F = this._F.current;
    this._snapshot.k = this._k.current;
    this._snapshot.diffA = this._diffA.current;
    this._snapshot.diffB = this._diffB.current;
  }
}

// ---------------------------------------------------------------------------
// Factory helper — converts GrayScottPreset → GrayScottParams
// ---------------------------------------------------------------------------

/**
 * Converts a `GrayScottPreset` object (which uses `Du`/`Dv` naming) into
 * the `GrayScottParams` shape used by `ParamInterpolator` (which uses
 * `diffA`/`diffB` to match GLSL uniform naming conventions).
 *
 * @example
 * ```ts
 * import { DEFAULT_PRESET } from './presets';
 * import { presetToParams } from './paramInterpolator';
 *
 * const interp = new ParamInterpolator({ initial: presetToParams(DEFAULT_PRESET) });
 * interp.setTarget(presetToParams(nextPreset));
 * ```
 */
export function presetToParams(preset: { F: number; k: number; Du: number; Dv: number }): GrayScottParams {
  return {
    F: preset.F,
    k: preset.k,
    diffA: preset.Du,
    diffB: preset.Dv,
  };
}
