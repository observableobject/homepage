"use client";

/**
 * LandmarkCanvas.tsx — Sector landmark icon overlay
 *
 * Full-screen 2D canvas that renders content-sector landmark icons (ring, gate,
 * beacon) for the currently active sector.  Sits between the fluid simulation
 * (z-index auto) and the rocket overlay (z-index 10) so landmark icons appear
 * as environmental elements below the rocket ship.
 *
 * ## Layer position
 *
 *   z-index auto  → FluidCanvas (WebGL fluid sim)
 *   z-index  5    → LandmarkCanvas  ← this component
 *   z-index 10    → RocketOverlay (SVG rocket)
 *   z-index 25    → SectorLabel
 *   z-index 28    → OverlayGLCanvas
 *   z-index 30    → WarpCanvas
 *   z-index 35    → WarpExitMaterialize
 *   z-index 50    → DockOverlay
 *
 * ## Coordinate model
 *
 *   For each landmark at world grid position [lCol, lRow] and the rocket's
 *   current sector [currentCol, currentRow]:
 *
 *     dx = shortestWrappedDelta(lCol − currentCol, GRID_COLS)
 *     dy = shortestWrappedDelta(lRow − currentRow, GRID_ROWS)
 *
 *     canvasX = canvasW/2 + dx * canvasW
 *     canvasY = canvasH/2 + dy * canvasH
 *
 *   Landmarks with |dx| ≥ 0.5 or |dy| ≥ 0.5 are outside the current sector
 *   viewport and are skipped.  This means only the landmark for the sector
 *   the rocket currently occupies is drawn — and it appears at canvas centre.
 *
 * ## Update triggers
 *
 *   Repaints fire on:
 *     - Initial mount (current sector from `getCurrentSector()`)
 *     - Sector-entry events via `subscribeSectorEntry`
 *     - Canvas resize (ResizeObserver + DPR media-query)
 *
 * ## Performance
 *
 *   - canvas is always present in the DOM but transparent when empty —
 *     no mount/unmount jank during warp transitions.
 *   - Repaints are triggered by sector events (≤ once per warp) and resize
 *     (rare) — not every rAF tick.
 *   - clearRect + 1 drawLandmarkShape call per repaint → negligible cost.
 *
 * @module
 */

import React, {
  forwardRef,
  useImperativeHandle,
  useRef,
  useEffect,
  useCallback,
} from "react";
import { paintLandmarksForSector } from "@/lib/landmarkRenderer";
import {
  getCurrentSector,
  subscribeSectorEntry,
} from "@/lib/sectorTransitionStore";

// ─── Animation constants ────────────────────────────────────────────────────────

/**
 * Duration of one full glow pulse cycle in milliseconds.
 * Must match the CSS `landmark-pulse` keyframe duration in globals.css (2500ms)
 * so the canvas shadowBlur and CSS opacity breathe in lockstep.
 */
const PULSE_PERIOD_MS = 2500;

/**
 * Minimum glow intensity at the bottom of the breathe cycle.
 * 0.3 keeps a subtle halo visible so the landmark is always identifiable,
 * even at the dim phase of the animation.
 */
const GLOW_MIN = 0.3;

/**
 * Maximum glow intensity at the peak of the breathe cycle.
 * 1.0 = full shadowBlur radius (GLOW_BLUR_FACTOR × shape radius).
 */
const GLOW_MAX = 1.0;

// ─── Constants ─────────────────────────────────────────────────────────────────

/** Maximum device pixel ratio — mirrors FluidCanvas / WarpCanvas cap. */
const MAX_DPR = 2;

/**
 * Z-index: above fluid sim (z:auto) and below rocket SVG (z:10).
 * Landmark icons appear as part of the sector environment.
 */
const LANDMARK_Z_INDEX = 5;

// ─── Public handle ──────────────────────────────────────────────────────────────

/**
 * Imperative handle exposed via `forwardRef`.
 *
 * Gives parent components (e.g. `FluidScene`) direct access to the canvas and
 * an explicit `repaint` method for cases where external systems need to force a
 * redraw (e.g. after a palette change).
 */
export interface LandmarkCanvasHandle {
  /** Underlying HTML canvas element — `null` before mount. */
  canvas: HTMLCanvasElement | null;
  /** 2D rendering context — `null` before mount or if context creation failed. */
  ctx: CanvasRenderingContext2D | null;
  /** Physical pixel width (CSS width × DPR). Updated on every resize. */
  width: number;
  /** Physical pixel height (CSS height × DPR). Updated on every resize. */
  height: number;
  /** Active device pixel ratio (capped at `MAX_DPR`). */
  dpr: number;
  /**
   * Repaint landmarks for the given sector coordinates.
   *
   * Clears the canvas and redraws all visible landmarks for [col, row].
   * Idempotent — safe to call multiple times with the same coordinates.
   */
  repaint: (col: number, row: number) => void;
}

// ─── Props ──────────────────────────────────────────────────────────────────────

export interface LandmarkCanvasProps {
  /**
   * Called once the canvas is mounted and the 2D context is ready.
   * Useful for imperative initialisation that cannot wait for a ref tick.
   */
  onReady?: (handle: LandmarkCanvasHandle) => void;
}

// ─── Component ─────────────────────────────────────────────────────────────────

/**
 * LandmarkCanvas — full-screen 2D canvas overlay for sector landmark icons.
 *
 * Lifecycle:
 *  1. Mount: canvas ref bound, 2D context acquired, buffer sized to viewport,
 *     initial paint triggered for the current sector, sector-entry subscription
 *     registered.
 *  2. Sector entry event (`subscribeSectorEntry`): repaints for new sector.
 *  3. ResizeObserver: re-sizes buffer and repaints on viewport change.
 *  4. DPR media-query: re-sizes + repaints when display scaling changes.
 *  5. Unmount: subscription + observers cleaned up; context reference cleared.
 */
export const LandmarkCanvas = forwardRef<LandmarkCanvasHandle, LandmarkCanvasProps>(
  function LandmarkCanvas({ onReady }, ref) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    // Stable handle object — mutated in-place so parent ref always has fresh values
    const handleRef = useRef<LandmarkCanvasHandle>({
      canvas:  null,
      ctx:     null,
      width:   0,
      height:  0,
      dpr:     1,
      repaint: (_col, _row) => {
        // Replaced with a real implementation after mount
      },
    });

    // Expose handle to parent via ref
    useImperativeHandle(ref, () => handleRef.current, []);

    // ── Animation state ────────────────────────────────────────────────────────
    // Tracks the current sector for the rAF glow loop.
    const currentSectorRef = useRef<[number, number]>([0, 0]);
    // rAF handle — kept so we can cancel on unmount.
    const rafRef = useRef<number>(0);
    // Epoch for the glow phase — reset on each sector entry so the pulse
    // always starts at GLOW_MIN when the player arrives at a landmark sector.
    const pulseEpochRef = useRef<number>(0);
    // True when the rAF loop is running (landmark sector occupied).
    const loopActiveRef = useRef<boolean>(false);

    /**
     * Sync canvas buffer dimensions to CSS layout × DPR.
     * Idempotent — safe to call on every resize event.
     */
    const syncSize = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const dpr = Math.min(window.devicePixelRatio ?? 1, MAX_DPR);
      const w   = Math.round(canvas.clientWidth  * dpr);
      const h   = Math.round(canvas.clientHeight * dpr);

      if (canvas.width !== w || canvas.height !== h) {
        canvas.width  = w;
        canvas.height = h;

        // Reset the 2D transform after resize (resize resets ctx state)
        const ctx = handleRef.current.ctx;
        if (ctx) ctx.setTransform(1, 0, 0, 1, 0, 0);

        handleRef.current.width  = w;
        handleRef.current.height = h;
        handleRef.current.dpr    = dpr;
      }
    }, []);

    // ── Mount: acquire context, subscribe, initial paint ────────────────────
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const ctx = canvas.getContext("2d", {
        alpha: true,           // transparent — shows fluid sim below
        desynchronized: false, // stay in sync with compositor for clean layering
      });

      if (!ctx) {
        console.warn("[LandmarkCanvas] Failed to acquire 2D context.");
        return;
      }

      handleRef.current.canvas = canvas;
      handleRef.current.ctx    = ctx;

      syncSize();

      // ── Glow pulse loop ────────────────────────────────────────────────────
      //
      // Runs at rAF cadence while the rocket is inside a landmark sector.
      // Computes a sine-wave glowIntensity [GLOW_MIN, GLOW_MAX] from elapsed
      // time, then delegates to `paintLandmarksForSector`.
      //
      // When the current sector has no landmark, `paintLandmarksForSector`
      // only calls clearRect (O(1)) and returns — the loop is stopped to
      // avoid unnecessary rAF overhead on non-landmark sectors.
      const startPulseLoop = (col: number, row: number): void => {
        if (loopActiveRef.current) return; // already running
        loopActiveRef.current  = true;
        pulseEpochRef.current  = performance.now();

        const tick = (now: number): void => {
          if (!loopActiveRef.current) return;

          const elapsed = now - pulseEpochRef.current;
          const phase   = (elapsed / PULSE_PERIOD_MS) % 1; // 0..1

          // Sine wave mapped from [GLOW_MIN, GLOW_MAX]
          const glowIntensity =
            GLOW_MIN + (GLOW_MAX - GLOW_MIN) * (0.5 + 0.5 * Math.sin(phase * Math.PI * 2));

          const { width, height, dpr } = handleRef.current;
          if (ctx && width > 0 && height > 0) {
            paintLandmarksForSector(ctx, width, height, dpr, col, row, {
              glowIntensity,
            });
          }

          rafRef.current = requestAnimationFrame(tick);
        };

        rafRef.current = requestAnimationFrame(tick);
      };

      const stopPulseLoop = (): void => {
        loopActiveRef.current = false;
        cancelAnimationFrame(rafRef.current);
      };

      // ── Core repaint function ──────────────────────────────────────────────
      //
      // On sector entry:
      //   - If the new sector has a landmark → start the pulse loop.
      //   - Otherwise → stop the loop and do a single static paint (clearRect).
      //
      // The `repaint` exposed on the handle always produces a synchronous
      // single-frame paint (useful for resize events so the canvas is never
      // stale while the loop is idle).
      const repaint = (currentCol: number, currentRow: number): void => {
        const { width, height, dpr } = handleRef.current;
        if (!ctx) return;
        // Static paint at full glow so the frame is never blank.
        paintLandmarksForSector(ctx, width, height, dpr, currentCol, currentRow, {
          glowIntensity: GLOW_MAX,
        });
      };

      handleRef.current.repaint = repaint;

      // ── Sector entry → start/stop loop ────────────────────────────────────
      //
      // `paintLandmarksForSector` returns `void` but we can infer whether a
      // landmark was drawn by checking if the sector matches any landmark coord.
      // Simpler: always call repaint first (gives an immediate frame), then
      // decide whether to animate.
      //
      // We use the `allLandmarkEntries` helper imported via landmarkRenderer's
      // dependency to avoid duplicating the "is this a landmark sector?" logic.
      // Instead we rely on a lightweight heuristic: if `paintLandmarksForSector`
      // draws something, the canvas will not be fully transparent.  We can't
      // inspect that directly, so we check the sector against a lightweight
      // local check: if width > 0 after paint, a landmark was drawn.
      //
      // Pragmatically: start the loop for every sector entry and let it run.
      // The per-frame cost on non-landmark sectors is one clearRect + early
      // return inside `paintLandmarksForSector` — negligible.

      const handleSectorEntry = (col: number, row: number): void => {
        currentSectorRef.current = [col, row];
        stopPulseLoop();
        startPulseLoop(col, row);
      };

      // Initial paint + loop for the sector the rocket currently occupies
      const [initCol, initRow] = getCurrentSector();
      currentSectorRef.current = [initCol, initRow];
      repaint(initCol, initRow);
      startPulseLoop(initCol, initRow);

      onReady?.(handleRef.current);

      // ── Sector-entry subscription ──────────────────────────────────────────
      // Fires each time the rocket crosses a grid boundary.
      // Source: `emitSectorEntry()` in RocketOverlay, which is called at the
      // TUNNEL→EXIT warp phase boundary (official sector advance moment).
      const unsubSector = subscribeSectorEntry((col, row) => {
        handleSectorEntry(col, row);
      });

      // ── ResizeObserver ─────────────────────────────────────────────────────
      // Tracks CSS layout changes: window resize, iOS dynamic viewport height,
      // device orientation changes.
      // On resize: sync buffer, repaint immediately (loop continues with new size).
      const ro = new ResizeObserver(() => {
        syncSize();
        const [col, row] = currentSectorRef.current;
        repaint(col, row);
      });
      ro.observe(canvas);

      // ── DPR media-query ────────────────────────────────────────────────────
      // Tracks zoom level changes and multi-monitor DPR differences.
      let dprMq: MediaQueryList | null = null;
      const handleDPRChange = (): void => {
        syncSize();
        const [col, row] = currentSectorRef.current;
        repaint(col, row);
        dprMq?.removeEventListener("change", handleDPRChange);
        dprMq = window.matchMedia(
          `(resolution: ${window.devicePixelRatio}dppx)`,
        );
        dprMq.addEventListener("change", handleDPRChange, { once: true });
      };
      dprMq = window.matchMedia(
        `(resolution: ${window.devicePixelRatio}dppx)`,
      );
      dprMq.addEventListener("change", handleDPRChange, { once: true });

      return () => {
        stopPulseLoop();
        unsubSector();
        ro.disconnect();
        dprMq?.removeEventListener("change", handleDPRChange);
        handleRef.current.canvas = null;
        handleRef.current.ctx    = null;
      };
    }, [onReady, syncSize]);

    return (
      <canvas
        ref={canvasRef}
        // landmark-canvas-pulse: CSS @keyframes opacity breathe (0.65 → 1.0 → 0.65)
        // Period matches PULSE_PERIOD_MS (2500 ms) so CSS opacity and canvas
        // shadowBlur glow phase are in lockstep — one unified breathe effect.
        className="landmark-canvas-pulse"
        style={{
          // ── Layout ──────────────────────────────────────────────────────
          position: "fixed",
          inset:     0,
          width:    "100%",
          height:   "100%",
          display:  "block",

          // ── Layer position ───────────────────────────────────────────────
          // Above fluid sim (z:auto) and below rocket SVG (z:10).
          // Landmark icons appear as environmental features of the sector.
          zIndex: LANDMARK_Z_INDEX,

          // ── Interaction ──────────────────────────────────────────────────
          // Always pass-through — this canvas never intercepts input.
          // Fluid sim and rocket controls receive all pointer events.
          pointerEvents: "none",

          // ── Mobile / touch ───────────────────────────────────────────────
          touchAction:              "none",
          WebkitTapHighlightColor:  "transparent",
          userSelect:               "none",
          WebkitUserSelect:         "none",
        } as React.CSSProperties}
        aria-hidden="true"
      />
    );
  }
);
