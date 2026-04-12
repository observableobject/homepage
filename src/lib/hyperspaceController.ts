/**
 * hyperspaceController.ts — Imperative API for hyperspace warp transitions.
 *
 * Exposes open(origin, intensity) and close() as the single entry point
 * for triggering warp transitions.  Validates inputs and wires them into
 * the active shader uniform pipeline.
 *
 * ─── Shader uniform pipeline ──────────────────────────────────────────────────
 *
 *   open(origin, intensity)
 *     → setFluidWarpOrigin(origin.x, origin.y)
 *         sets u_warp_origin in the FluidScene display fragment shader
 *     → setFluidWarpIntensity(intensity)
 *         sets u_warp_intensity in the display shader
 *         sets u_effect   in the post-process radial-blur pass (AC 202)
 *         sets u_effect   in the post-process chromatic-aberration pass (AC 203)
 *
 *   close()
 *     → setFluidWarpIntensity(0.0)
 *         resets all of the above to their passthrough (zero-cost) state
 *
 * ─── Additional consumers ─────────────────────────────────────────────────────
 *
 *   The wormhole overlay shader on OverlayGLCanvas uses separate uniforms:
 *     u_wormhole_origin    — focal point in UV space
 *     u_wormhole_intensity — peak displacement magnitude
 *     u_wormhole_sigma     — Gaussian falloff width
 *
 *   Register a callback via onUniformsChanged() to receive validated params
 *   and set these uniforms from the OverlayGLCanvas rAF loop.
 *
 * ─── Animation contract ───────────────────────────────────────────────────────
 *
 *   open/close are NOT animated — they set values immediately.  Callers are
 *   responsible for driving intensity through a ramp:
 *
 *     // Entry (sector crossing):
 *     controller.open({ x: rocketUV.x, y: rocketUV.y }, 0);   // lock origin
 *     // rAF loop: controller.open(origin, eased(t))           // ramp 0 → peak
 *
 *     // Exit:
 *     // rAF loop: controller.open(origin, eased(1 - t))       // ramp peak → 0
 *     controller.close();                                       // snap to idle
 *
 *   This keeps the controller stateless with respect to time — the animation
 *   timeline lives in the caller (sector transition system, AC 4.2+).
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   import { hyperspaceController } from '@/lib/hyperspaceController';
 *
 *   // On sector crossing:
 *   hyperspaceController.open({ x: 0.5, y: 0.42 }, 0.6);
 *
 *   // When transition completes:
 *   hyperspaceController.close();
 *
 *   // Optional: wire OverlayGLCanvas wormhole shader uniforms:
 *   const unsub = hyperspaceController.onUniformsChanged((origin, intensity) => {
 *     gl.uniform2f(locs.u_wormhole_origin, origin.x, origin.y);
 *     gl.uniform1f(locs.u_wormhole_intensity, intensity);
 *   });
 */

import {
  setFluidWarpOrigin,
  setFluidWarpIntensity,
  setFluidWarpSigma,
} from "@/components/fluid/FluidScene";

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * UV-space position for the warp distortion focal point.
 *
 * Coordinates follow the WebGL UV convention:
 *   (0, 0) = bottom-left of the canvas
 *   (1, 1) = top-right of the canvas
 *
 * When deriving from CSS / DOM coordinates (where Y increases downward),
 * flip the Y component: uvY = 1 - (cssY / canvasHeight).
 */
export interface WarpOrigin {
  /** Normalised horizontal position: 0 = left edge, 1 = right edge. */
  x: number;
  /**
   * Normalised vertical position: 0 = bottom edge, 1 = top edge.
   * WebGL UV origin is bottom-left — flip from CSS pixel-space if needed.
   */
  y: number;
}

/**
 * Callback invoked whenever validated warp parameters change.
 *
 * Called synchronously from open() and close() with the validated params.
 * Downstream consumers use this to drive additional shader uniforms (e.g.
 * the wormhole overlay shader on OverlayGLCanvas) without coupling directly
 * to the FluidScene module-level state.
 *
 * @param origin    Validated UV focal point, always in [0,1]².
 * @param intensity Validated displacement magnitude, always in [0, MAX_INTENSITY].
 * @param isOpen    True when the transition is active (open), false when closed.
 */
export type WarpUniformsCallback = (
  origin: WarpOrigin,
  intensity: number,
  isOpen: boolean,
) => void;

// ─── Validation constants ─────────────────────────────────────────────────────

/**
 * Maximum allowed warp intensity.
 *
 * Values above 3.0 produce extreme full-screen distortion that wraps the
 * entire fluid texture.  3.0 is an intentional hard cap — callers that
 * need subtle effects should use 0.25–0.6; extreme tunnel at 0.8–1.5.
 */
export const WARP_INTENSITY_MAX = 3.0;

/** Minimum intensity (must be ≥ 0 — negative values are meaningless). */
export const WARP_INTENSITY_MIN = 0.0;

/**
 * Maximum Gaussian falloff width σ (in UV space).
 * σ > 1.0 is wider than the entire screen diagonal.
 */
const WARP_SIGMA_MAX = 2.0;

/** Minimum σ — prevents division-by-zero in the Gaussian exponent. */
const WARP_SIGMA_MIN = 0.01;

/** Default Gaussian falloff width — medium warp cone. */
const DEFAULT_SIGMA = 0.35;

// ─── HyperspaceController ─────────────────────────────────────────────────────

/**
 * HyperspaceController — manages the hyperspace warp transition state and
 * wires validated parameters into the shader uniform pipeline.
 *
 * Open/close methods are synchronous and stateless with respect to time —
 * they update the uniform values immediately.  Animation (ramp up/down) is
 * the responsibility of the caller.
 *
 * Instanced rather than a plain object to allow multiple independent test
 * instances.  In production, use the exported `hyperspaceController` singleton.
 */
export class HyperspaceController {
  // ── Internal state ──────────────────────────────────────────────────────────

  /** Whether a transition is currently open (active). */
  private _isOpen = false;

  /** Last validated origin — defaults to screen centre. */
  private _origin: WarpOrigin = { x: 0.5, y: 0.5 };

  /** Last validated intensity — 0 when closed. */
  private _intensity: number = 0.0;

  /** Gaussian falloff width σ — affects spatial extent of the warp cone. */
  private _sigma: number = DEFAULT_SIGMA;

  /** Registered uniform-change callbacks. */
  private _callbacks = new Set<WarpUniformsCallback>();

  // ── Public API ──────────────────────────────────────────────────────────────

  /**
   * Open the hyperspace transition at the given UV origin with the given intensity.
   *
   * Input validation guarantees that the values reaching the shader uniforms
   * are always finite numbers in their valid ranges, regardless of what the
   * caller provides.
   *
   * Calling open() while already open (e.g. mid-animation) is safe — it
   * updates the origin and intensity in place with no discontinuity.
   *
   * @param origin    Warp focal point in UV [0,1]² space.
   *                  Non-finite values default to 0.5.
   *                  Out-of-range values are clamped to [0, 1].
   * @param intensity Peak displacement magnitude.
   *                  NaN → 0.0.  +Infinity → WARP_INTENSITY_MAX.  -Infinity → 0.0.
   *                  Finite values clamped to [WARP_INTENSITY_MIN, WARP_INTENSITY_MAX].
   *
   * Recommended intensity values:
   *   0.0        no effect (fast-path in shader — zero GPU cost)
   *   0.1–0.3    subtle lens distortion
   *   0.4–0.8    strong hyperspace tunnel (recommended peak)
   *   > 1.0      extreme — wraps large portions of the fluid image
   */
  open(origin: WarpOrigin, intensity: number): void {
    // ── Validate inputs ──────────────────────────────────────────────────────
    const validOrigin    = this._clampOrigin(origin);
    const validIntensity = this._clampIntensity(intensity);

    // ── Update internal state ────────────────────────────────────────────────
    this._isOpen    = true;
    this._origin    = validOrigin;
    this._intensity = validIntensity;

    // ── Wire into FluidScene shader uniform pipeline ─────────────────────────
    //
    // setFluidWarpOrigin → sets module-level _fluidWarpOriginX/Y which the
    //   render loop reads every rAF tick and uploads to u_warp_origin in the
    //   display fragment shader (DISPLAY_FRAG).
    //
    // setFluidWarpIntensity → sets module-level _fluidWarpIntensity which:
    //   (a) uploads to u_warp_intensity in the display fragment shader
    //   (b) passes as u_effect to the radial blur composite (AC 202)
    //   (c) passes as u_effect to the chromatic aberration composite (AC 203)
    //
    // All three pipelines take a zero-cost fast path when intensity ≤ 1e-5,
    // so calling open(origin, 0) is equivalent to close() (no GPU overhead).
    setFluidWarpOrigin(validOrigin.x, validOrigin.y);
    setFluidWarpIntensity(validIntensity);

    // ── Notify additional consumers (wormhole overlay shader, etc.) ──────────
    this._fireCallbacks();
  }

  /**
   * Close the hyperspace transition — resets intensity to zero.
   *
   * Sets `u_warp_intensity` (and all `u_effect` pipeline values) to 0.0,
   * which causes every effect shader to take its zero-cost passthrough path.
   *
   * The origin is NOT reset — it retains the last open() value.  This
   * prevents a flash from origin jumping on rapid re-open cycles.
   *
   * It is safe to call close() multiple times or when already closed.
   */
  close(): void {
    this._isOpen    = false;
    this._intensity = 0.0;

    // ── Reset display shader + post-process pipeline to idle ─────────────────
    // Only resets intensity — origin is preserved (see docstring above).
    setFluidWarpIntensity(0.0);

    // ── Notify additional consumers ──────────────────────────────────────────
    this._fireCallbacks();
  }

  /**
   * Set the Gaussian falloff width σ for the warp displacement cone.
   *
   * Only needs to be called when you want non-default cone geometry.
   * May be called before or after open() — the value persists until changed.
   *
   * Clamped to [WARP_SIGMA_MIN, WARP_SIGMA_MAX] to prevent shader instability.
   * Non-finite values are silently ignored.
   *
   * @param sigma  σ in UV space.
   *               0.1  = tight pinhole (focused singularity)
   *               0.35 = medium cone   (default — recommended)
   *               0.7  = wide field    (affects most of the screen)
   */
  setSigma(sigma: number): void {
    if (!isFinite(sigma)) return;
    this._sigma = Math.max(WARP_SIGMA_MIN, Math.min(WARP_SIGMA_MAX, sigma));
    setFluidWarpSigma(this._sigma);
  }

  // ── State accessors ────────────────────────────────────────────────────────

  /**
   * True when a warp transition is currently active (between open() and close()).
   *
   * Note: this reflects the logical open/close state, not the intensity value.
   * open(origin, 0) sets isOpen = true even though intensity = 0.
   */
  get isOpen(): boolean {
    return this._isOpen;
  }

  /**
   * Current validated warp intensity.
   *
   * Returns 0.0 when closed.  Reflects the value most recently set by open()
   * or reset by close().
   */
  get intensity(): number {
    return this._intensity;
  }

  /**
   * Current validated origin in UV [0,1]² space.
   *
   * Preserved across close() — returns the last open() origin.
   * Defaults to (0.5, 0.5) — screen centre — before any open() call.
   */
  get origin(): Readonly<WarpOrigin> {
    return this._origin;
  }

  /**
   * Current Gaussian falloff width σ.
   * Defaults to 0.35 — medium warp cone.
   */
  get sigma(): number {
    return this._sigma;
  }

  // ── Subscriber management ──────────────────────────────────────────────────

  /**
   * Register a callback to be invoked whenever warp uniform parameters change.
   *
   * The callback fires synchronously from open() and close() with fully
   * validated (origin, intensity, isOpen) values.  Use this to drive
   * additional shader uniforms that the core pipeline doesn't set directly
   * (e.g. the wormhole overlay shader on OverlayGLCanvas):
   *
   * @example
   * const unsub = hyperspaceController.onUniformsChanged((origin, intensity, isOpen) => {
   *   if (!gl || !locs) return;
   *   if (locs.u_wormhole_origin !== null)
   *     gl.uniform2f(locs.u_wormhole_origin, origin.x, origin.y);
   *   if (locs.u_wormhole_intensity !== null)
   *     gl.uniform1f(locs.u_wormhole_intensity, intensity);
   *   if (locs.u_progress !== null)
   *     gl.uniform1f(locs.u_progress, isOpen ? 1.0 : 0.0);
   * });
   *
   * // Later, on unmount:
   * unsub();
   *
   * @param cb  Callback function — called with (origin, intensity, isOpen).
   * @returns   Unsubscribe function — call to stop receiving notifications.
   */
  onUniformsChanged(cb: WarpUniformsCallback): () => void {
    this._callbacks.add(cb);
    return () => { this._callbacks.delete(cb); };
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Clamp and validate a WarpOrigin.
   *
   * Rules:
   *   - Non-finite x/y values are replaced with 0.5 (screen centre).
   *   - x and y are clamped to [0, 1].
   *
   * Returns a new object — does not mutate the input.
   */
  private _clampOrigin(origin: WarpOrigin): WarpOrigin {
    let x = origin.x;
    let y = origin.y;

    // Replace non-finite values with safe screen-centre default
    if (!isFinite(x)) x = 0.5;
    if (!isFinite(y)) y = 0.5;

    return {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
    };
  }

  /**
   * Clamp and validate a warp intensity value.
   *
   * Rules:
   *   - NaN → 0.0 (unknown intent — default to no effect).
   *   - +Infinity → WARP_INTENSITY_MAX (caller wants maximum effect).
   *   - -Infinity → 0.0 (negative infinity has no physical meaning).
   *   - Finite values: clamped to [WARP_INTENSITY_MIN, WARP_INTENSITY_MAX].
   */
  private _clampIntensity(intensity: number): number {
    if (isNaN(intensity)) return 0.0;
    // Math.min/max handle ±Infinity correctly:
    //   Math.min(MAX, +Infinity) = MAX
    //   Math.max(0,   -Infinity) = 0
    return Math.max(WARP_INTENSITY_MIN, Math.min(WARP_INTENSITY_MAX, intensity));
  }

  /**
   * Invoke all registered callbacks with the current validated state.
   * Errors thrown by individual callbacks are caught in development
   * to prevent one bad subscriber from silencing the rest.
   */
  private _fireCallbacks(): void {
    if (this._callbacks.size === 0) return;

    const origin    = this._origin;
    const intensity = this._intensity;
    const isOpen    = this._isOpen;

    for (const cb of this._callbacks) {
      if (process.env.NODE_ENV === "development") {
        try {
          cb(origin, intensity, isOpen);
        } catch (err) {
          console.error("[HyperspaceController] Subscriber threw:", err);
        }
      } else {
        cb(origin, intensity, isOpen);
      }
    }
  }
}

// ─── Module-level singleton ───────────────────────────────────────────────────

/**
 * Module-level singleton — one hyperspace controller per page.
 *
 * Import and use directly from any client component:
 *
 *   import { hyperspaceController } from '@/lib/hyperspaceController';
 *
 *   // On sector crossing — set origin first, then animate intensity:
 *   hyperspaceController.open({ x: rocketUV.x, y: rocketUV.y }, peakIntensity);
 *
 *   // When transition completes:
 *   hyperspaceController.close();
 *
 * The singleton is created at module-load time.  In SSR (Next.js server
 * components / pre-render) this module should NOT be imported at the top
 * level of a server component — use dynamic import() with { ssr: false }
 * or import from a client component ('use client').
 */
export const hyperspaceController = new HyperspaceController();
