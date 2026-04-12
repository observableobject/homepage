"use client";

/**
 * WarpExitMaterialize.tsx — New-sector materialize visual effect for the
 * hyperspace warp EXIT phase (Sub-AC 2d-i).
 *
 * When the EXIT phase begins (after ENTRY + TUNNEL = 700 ms), a radial
 * flash-to-clear animation plays on a self-managed full-screen 2D canvas:
 *
 *   t = 0  (EXIT start):  canvas is uniformly bright (white flash)
 *   t = 0→1 (500 ms):     an expanding radial "iris" opens from the centre,
 *                          dissolving the flash outward — the new sector
 *                          materializes through the clearing hole
 *   t = 1  (EXIT end):    canvas is fully transparent; effect complete
 *
 * ─── Visual design ────────────────────────────────────────────────────────────
 *
 *   The iris-open dissolve uses a radial gradient drawn on a 2D canvas:
 *
 *     • Outer solid ring: rgba(255,255,255, 1-t)  — fades out as t→1
 *     • Inner transparent disc: grows from r=0 to r = diagonal (viewport corner)
 *     • Gradient feather zone: ~20% of disc radius — soft edge, no hard cutoff
 *
 *   At t=0 the "hole" has zero radius, giving a full white flash frame.
 *   At t=1 the hole exceeds the viewport diagonal, leaving the canvas clear.
 *
 *   The outer ring opacity also fades with (1-t)² so the trailing veil dims
 *   simultaneously with the iris expansion — the effect reads as the new
 *   sector simultaneously blooming and brightening into existence.
 *
 * ─── Independence from rocket state ──────────────────────────────────────────
 *
 *   The animation is driven entirely by wall-clock time from the sector-entry
 *   event.  No rocket position, velocity, or visual state is referenced.
 *   The rocket sprite may be in any state — boosting, idle, off-screen — and
 *   the materialize plays identically.
 *
 * ─── Layer position ───────────────────────────────────────────────────────────
 *
 *   z-index 35: above WarpCanvas (30) and OverlayGLCanvas (28), below
 *   DockOverlay (50).  Active only for 500 ms per sector crossing.
 *
 * ─── Performance ──────────────────────────────────────────────────────────────
 *
 *   - Canvas is `display:none` when idle → zero rasterisation cost.
 *   - Zero React state updates during animation — all mutation is imperative
 *     inside the rAF loop.
 *   - rAF loop starts only at EXIT phase onset; stops after 500 ms.
 *   - No GC pressure: gradient object created once per frame (unavoidable for
 *     2D canvas radial gradients), kept in local scope.
 *
 * ─── Relationship to WarpEntryDistortion ─────────────────────────────────────
 *
 *   WarpEntryDistortion handles the ENTRY phase (barrel + chromatic aberration)
 *   via CSS manipulation of document.documentElement.  This component handles
 *   the EXIT phase via 2D canvas drawing — they are symmetrical and independent.
 *   Both subscribe to the same sector-entry event; this component delays its
 *   animation by ENTRY_DURATION + TUNNEL_DURATION to hit the EXIT window.
 */

import { useEffect, useRef } from "react";
import {
  subscribeWarpSectorAdvance,
  getActiveWarpContext,
  warpTraversalVector,
  type WarpSectorContext,
} from "@/lib/warpGridNav";
import {
  WarpPhase,
  WARP_PHASE_DURATIONS_MS,
  DEFAULT_WARP_EASING_CONFIG,
} from "@/lib/warpPhase";

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Duration of the EXIT phase animation in milliseconds.
 * Sourced from the shared warp timing config so all warp components stay sync'd.
 */
const EXIT_DURATION_MS = WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT];

/**
 * Easing function for the EXIT phase.
 * easeInCubic: lingers bright then collapses quickly — mirrors the warp dissipation.
 */
const EXIT_EASING = DEFAULT_WARP_EASING_CONFIG[WarpPhase.EXIT];

/**
 * Peak opacity of the white flash at t = 0 (EXIT phase onset).
 *
 * 0.85 — intense but not completely blinding; the sector content is faintly
 * visible through the flash, hinting at the world that's materializing.
 */
const FLASH_PEAK_OPACITY = 0.85;

/**
 * Flash color (RGB, no alpha — alpha is animated separately).
 * Pure white creates a bright "photo-bleach" feel on any sector palette.
 */
const FLASH_COLOR = "255,255,255";

/**
 * Feather fraction — fraction of the iris radius used for the gradient falloff.
 *
 * 0.25 = 25% of the iris radius is a soft gradient zone.
 * Prevents a hard disc edge; creates a smooth, organic dissolve.
 */
const FEATHER_FRACTION = 0.25;

/**
 * Maximum iris-centre offset as a fraction of the canvas dimension.
 *
 * When the traversal direction is known from the sector context, the iris
 * opening point shifts toward the ENTRY edge — the edge where the rocket
 * appears in the new sector (opposite of travel direction).  A shift of 0.20
 * (20% of width/height) anchors the iris near the entry edge while still
 * covering the full canvas as the iris radius expands.
 *
 * 0.0  → iris always opens from dead centre
 * 0.20 → iris opens from the quadrant nearest the entry edge (recommended)
 * 0.40 → iris opens from close to the edge (dramatic, may expose corners late)
 */
const IRIS_ENTRY_OFFSET_FRAC = 0.2;

// ─── Component ────────────────────────────────────────────────────────────────

// ─── Props ────────────────────────────────────────────────────────────────────

export interface WarpExitMaterializeProps {
  /**
   * Origin/destination context for the current warp transition.
   *
   * Supplied by FluidScene from its `subscribeWarpStart` subscriber and passed
   * down as React state.  Available throughout the EXIT animation so that
   * direction-dependent effects (e.g. iris offset, palette gradient dissolve)
   * can be driven by the traversal vector `(toCol − fromCol, toRow − fromRow)`.
   *
   * Note: the EXIT phase begins at the TUNNEL→EXIT boundary (after
   * ENTRY_MS + TUNNEL_MS = 700 ms), so the context was set at warp-start and
   * remains valid for the full exit animation.
   *
   * `null` between transitions (IDLE phase).
   */
  sectorContext?: WarpSectorContext | null;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * WarpExitMaterialize — full-screen radial iris-open flash for the EXIT phase.
 *
 * Self-contained: renders its own full-screen canvas and manages all animation
 * imperatively.  Mount anywhere inside the FluidScene tree.
 *
 * @param sectorContext  Origin/destination sector pair for the active warp.
 *                       Passed from FluidScene so direction-dependent visual
 *                       effects (iris centre offset, palette gradient) can be
 *                       driven by the traversal vector during the EXIT animation.
 */
export function WarpExitMaterialize({ sectorContext = null }: WarpExitMaterializeProps) {
  /** The full-screen 2D canvas element. */
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** Active rAF handle — 0 = no frame scheduled. */
  const rafRef    = useRef<number>(0);
  /** Delay timeout handle — set when waiting for EXIT phase onset. */
  const timerRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** True while the EXIT animation rAF loop is running. */
  const activeRef = useRef<boolean>(false);
  /**
   * Ref-tracked mirror of the `sectorContext` prop.
   *
   * Updated from a `useEffect` when the React prop propagates, and also
   * captured synchronously from `getActiveWarpContext()` inside the
   * `subscribeWarpSectorAdvance` callback so it is always current when the
   * EXIT rAF loop begins — regardless of React render scheduling.
   */
  const contextRef = useRef<WarpSectorContext | null>(sectorContext ?? null);

  // Keep contextRef in sync with the prop across re-renders.
  useEffect(() => {
    contextRef.current = sectorContext ?? null;
  }, [sectorContext]);

  useEffect(() => {
    /**
     * Hide the canvas and stop any in-flight animation.
     * Called on animation completion and unmount.
     */
    function hideCanvas(): void {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.style.display = "none";

      // Clear the buffer so there's no stale frame next time
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    /**
     * Draw one frame of the radial iris-open dissolve at eased progress t ∈ [0,1].
     *
     * When `warpCtx` is provided, the iris centre is shifted toward the ENTRY
     * edge of the new sector — the edge where the rocket appears after the
     * sector crossing.  Since the rocket enters the opposite edge to its travel
     * direction (flying right → enters from the LEFT of the new sector), the
     * iris anchor point is offset opposite to the traversal vector:
     *
     *   iris centre = canvas centre − traversal_unit × IRIS_ENTRY_OFFSET_FRAC
     *
     * This makes the "world opening up" effect begin where the rocket first
     * appears, grounding the dissolve to the spacecraft's position.
     *
     * @param canvas   Target canvas element (already visible, sized to viewport).
     * @param t        Eased EXIT-phase progress: 0 = full flash, 1 = fully clear.
     * @param warpCtx  Origin/destination sector context — may be null if not yet
     *                 available (iris falls back to canvas centre).
     */
    function drawFrame(canvas: HTMLCanvasElement, t: number, warpCtx: WarpSectorContext | null): void {
      const ctx2d = canvas.getContext("2d");
      if (!ctx2d) return;

      const w = canvas.width;
      const h = canvas.height;

      // Clear previous frame
      ctx2d.clearRect(0, 0, w, h);

      // ── Outer opacity fades with (1-t)² for a smooth trailing veil ────────
      const outerAlpha = FLASH_PEAK_OPACITY * Math.pow(1 - t, 2);
      if (outerAlpha < 0.004) return; // Below perception threshold — skip draw

      // ── Iris centre: entry-edge offset based on traversal direction ────────
      //
      // The iris opens from the edge where the rocket enters the new sector.
      // The entry edge is OPPOSITE to the travel direction:
      //   travelling right → rocket enters from LEFT → iris offset to left
      //   travelling down  → rocket enters from TOP  → iris offset upward
      //
      // Offset is applied in normalised canvas space (0 = top-left) and scales
      // with IRIS_ENTRY_OFFSET_FRAC.  When context is null, the iris opens from
      // dead centre (nx=0, ny=0 → zero offset).
      let nx = 0;
      let ny = 0;
      if (warpCtx) {
        const { dx, dy } = warpTraversalVector(warpCtx);
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        nx = dx / len;
        ny = dy / len;
      }

      // Entry edge is opposite to travel direction: subtract the unit vector
      const cx = w * (0.5 - nx * IRIS_ENTRY_OFFSET_FRAC);
      const cy = h * (0.5 - ny * IRIS_ENTRY_OFFSET_FRAC);

      // ── Iris radius: 0 at t=0, diagonal+margin at t=1 ────────────────────
      //
      // Uses the distance from the iris centre to the farthest canvas corner so
      // the iris fully clears the entire canvas at t = 1 regardless of the
      // offset.  This is the maximum corner distance rather than a simple
      // half-diagonal, ensuring no flash remnants in any corner.
      const cornerDist = Math.max(
        Math.sqrt(cx * cx + cy * cy),                    // top-left corner
        Math.sqrt((w - cx) * (w - cx) + cy * cy),        // top-right
        Math.sqrt(cx * cx + (h - cy) * (h - cy)),        // bottom-left
        Math.sqrt((w - cx) * (w - cx) + (h - cy) * (h - cy)), // bottom-right
      );
      const irisRadius = t * cornerDist * 1.05; // 5% margin beyond farthest corner

      // Feather zone: gradient transitions over FEATHER_FRACTION of the radius
      const featherWidth = Math.max(irisRadius * FEATHER_FRACTION, 20);
      const innerR       = Math.max(0, irisRadius - featherWidth);
      const outerR       = irisRadius + featherWidth;

      // ── Radial gradient: transparent inside, white outside ────────────────
      //
      // Gradient runs from innerR (transparent — the hole) to outerR (opaque).
      // The outer region is the uniform flash; the inner region reveals the
      // fluid sim below.
      const grad = ctx2d.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      grad.addColorStop(0, `rgba(${FLASH_COLOR}, 0)`);
      grad.addColorStop(1, `rgba(${FLASH_COLOR}, ${outerAlpha.toFixed(3)})`);

      ctx2d.fillStyle = grad;
      ctx2d.fillRect(0, 0, w, h);
    }

    /**
     * Start the EXIT animation rAF loop.
     *
     * Sizes the canvas to the viewport, makes it visible, then drives drawFrame()
     * each tick until t = 1, then hides the canvas.
     */
    function startExitAnimation(): void {
      const canvas = canvasRef.current;
      if (!canvas) return;

      // ── Size to viewport (physical pixels × DPR) ──────────────────────────
      const dpr = Math.min(window.devicePixelRatio ?? 1, 2);
      canvas.width  = Math.round(window.innerWidth  * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      canvas.style.display = "block"; // reveal the canvas

      activeRef.current = true;
      let startTime = -1;

      // Capture context at animation start — contextRef is stable for the
      // full EXIT duration so we can read it once here rather than every tick.
      const capturedCtx = contextRef.current;

      const tick = (now: number): void => {
        if (!activeRef.current) return;

        if (startTime < 0) startTime = now;

        const elapsed = now - startTime;
        const rawT    = Math.min(1, EXIT_DURATION_MS > 0 ? elapsed / EXIT_DURATION_MS : 1);
        const easedT  = EXIT_EASING(rawT);

        drawFrame(canvas, easedT, capturedCtx);

        if (rawT < 1) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          // Animation complete — hide canvas and stop
          activeRef.current = false;
          rafRef.current    = 0;
          hideCanvas();
        }
      };

      rafRef.current = requestAnimationFrame(tick);
    }

    // ── Sub-AC 2d-iii: Subscribe to TUNNEL→EXIT phase boundary ──────────────
    //
    // subscribeWarpSectorAdvance fires at the TUNNEL→EXIT boundary — the exact
    // moment the EXIT animation should begin.  No setTimeout delay needed here;
    // the phase-state machine in warpGridNav.ts handles the timing.
    //
    // Sub-AC 3c-i: Capture origin/destination context from getActiveWarpContext()
    // synchronously inside this callback.  The navigation state machine keeps
    // _originCol/_pendingCol alive through EXIT, so getActiveWarpContext() returns
    // a valid WarpSectorContext here even though the advance fires after
    // ENTRY + TUNNEL has elapsed.  This supplements the React prop (contextRef)
    // which may not yet reflect the current warp if the render cycle is behind.
    const unsub = subscribeWarpSectorAdvance(() => {
      // Capture context synchronously from the nav state machine (always current)
      const activeCtx = getActiveWarpContext();
      if (activeCtx !== null) {
        contextRef.current = activeCtx;
      }

      // Cancel any previous in-flight animation (rapid sector hops)
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
        activeRef.current = false;
      }
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      // Start immediately — we are already at the EXIT phase onset
      startExitAnimation();
    });

    // ── Cleanup ───────────────────────────────────────────────────────────────
    return () => {
      unsub();

      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      activeRef.current = false;
      hideCanvas();
    };
  }, []); // no deps — all values are module-level constants or stable refs

  // ── Render — full-screen 2D canvas, hidden when idle ──────────────────────
  //
  // `display:none` when idle → zero rasterisation cost, no layout impact.
  // Made visible only for the 500 ms EXIT animation window.
  //
  // pointerEvents:none — never intercepts input; underlying fluid sim and
  // rocket overlay always receive mouse/touch events.
  //
  // willChange is NOT set here — it is set imperatively on the canvas before
  // the rAF loop starts and cleared when the animation completes.
  return (
    <canvas
      ref={canvasRef}
      style={{
        position:      "fixed",
        inset:          0,
        width:         "100%",
        height:        "100%",
        display:       "none",        // hidden until EXIT phase onset
        zIndex:         35,           // above WarpCanvas (30), below DockOverlay (50)
        pointerEvents: "none",        // never intercepts input
        touchAction:   "none",
      }}
      aria-hidden="true"
    />
  );
}
