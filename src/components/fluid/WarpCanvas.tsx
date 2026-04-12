"use client";

/**
 * WarpCanvas.tsx — Full-screen canvas overlay for hyperspace warp transitions.
 *
 * Sits above the fluid sim (z-index auto), above the rocket SVG (z-index 10),
 * above the sector label (z-index 25), but below the dock overlay (z-index 50).
 *
 * Layer stack:
 *   z-index auto  → FluidCanvas (WebGL fluid sim)
 *   z-index 10    → RocketOverlay (SVG rocket ship)
 *   z-index 25    → SectorLabel (sector identity text)
 *   z-index 30    → WarpCanvas  ← this component
 *   z-index 50    → DockOverlay (full-screen content veil)
 *
 * Pointer-event behaviour:
 *   - Default: pointerEvents = "none" — fully transparent to input so the
 *     underlying fluid sim and rocket input surface remain interactive.
 *   - During an active warp: pointerEvents = "auto" — intercepts all input
 *     so accidental taps/clicks cannot interrupt the warp animation.
 *   - Caller controls this via the `blockInput` prop.
 *
 * Rendering:
 *   - 2D Canvas API (not WebGL) — warp effect is drawn with 2D primitives
 *     (radial gradients, line sweeps, alpha compositing) so it doesn't
 *     conflict with the WebGL2 context owned by FluidCanvas.
 *   - DPR-aware: canvas buffer is scaled by devicePixelRatio (capped at 2)
 *     so warp lines are crisp on retina screens.
 *   - ResizeObserver keeps the buffer in sync with the viewport.
 *
 * Usage:
 *   const warpRef = useRef<WarpCanvasHandle>(null);
 *   <WarpCanvas ref={warpRef} blockInput={isWarping} />
 *
 *   // Imperative draw access:
 *   const { ctx, width, height } = warpRef.current;
 *   ctx.clearRect(0, 0, width, height);
 *   // ... draw warp frame ...
 */

import React, {
  forwardRef,
  useImperativeHandle,
  useRef,
  useEffect,
  useCallback,
} from "react";

// ─── Constants ────────────────────────────────────────────────────────────────

/** Maximum device pixel ratio — caps texture resolution on high-DPI screens. */
const MAX_DPR = 2;

/** Z-index position in the layer stack — above rocket/label, below dock. */
const WARP_Z_INDEX = 30;

// ─── Public handle ────────────────────────────────────────────────────────────

/**
 * Imperative handle exposed via forwardRef.
 * Gives the warp animation system direct canvas access without re-renders.
 */
export interface WarpCanvasHandle {
  /** The underlying HTML canvas element — null before mount. */
  canvas: HTMLCanvasElement | null;
  /** 2D rendering context — null before mount or if context creation failed. */
  ctx: CanvasRenderingContext2D | null;
  /** Physical pixel width (CSS width × DPR). Updated on every resize. */
  width: number;
  /** Physical pixel height (CSS height × DPR). Updated on every resize. */
  height: number;
  /** Active device pixel ratio (capped at MAX_DPR). */
  dpr: number;
  /**
   * Clear the entire canvas to transparent black.
   * Convenience helper so callers don't need to track width/height manually.
   */
  clear: () => void;
}

// ─── Props ────────────────────────────────────────────────────────────────────

export interface WarpCanvasProps {
  /**
   * When true, pointer events are intercepted (blockInput = "auto").
   * When false (default), events pass through to the underlying fluid sim.
   *
   * Set to true during an active warp transition to prevent accidental
   * input from interrupting the animation.
   */
  blockInput?: boolean;
  /**
   * Called once the canvas is mounted and the 2D context is ready.
   * Useful for imperative initialisation that cannot wait for a ref tick.
   */
  onReady?: (handle: WarpCanvasHandle) => void;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * WarpCanvas — full-screen 2D canvas overlay for warp/hyperspace transitions.
 *
 * Lifecycle:
 *  1. Mount: canvas ref bound, 2D context acquired, buffer sized to viewport.
 *  2. ResizeObserver: keeps buffer in sync with CSS layout (orientation, zoom).
 *  3. DPR media-query: re-sizes buffer when display scaling changes.
 *  4. Unmount: observer + listener cleaned up; context reference cleared.
 *
 * The canvas is always present in the DOM but invisible when not actively
 * drawing (cleared to transparent), so there is no mount/unmount jank during
 * warp entry/exit.
 */
export const WarpCanvas = forwardRef<WarpCanvasHandle, WarpCanvasProps>(
  function WarpCanvas({ blockInput = false, onReady }, ref) {
    const canvasRef   = useRef<HTMLCanvasElement>(null);
    const handleRef   = useRef<WarpCanvasHandle>({
      canvas:  null,
      ctx:     null,
      width:   0,
      height:  0,
      dpr:     1,
      clear() {
        const { ctx, width, height } = this;
        if (ctx) ctx.clearRect(0, 0, width, height);
      },
    });

    // Expose handle to parent via ref
    useImperativeHandle(ref, () => handleRef.current, []);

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

        // Re-apply 2D transform after resize (resize resets ctx state)
        const ctx = handleRef.current.ctx;
        if (ctx) {
          // No persistent transform needed — callers work in physical pixels.
          // Just reset to identity so any prior transform is cleared.
          ctx.setTransform(1, 0, 0, 1, 0, 0);
        }

        handleRef.current.width  = w;
        handleRef.current.height = h;
        handleRef.current.dpr    = dpr;
      }
    }, []);

    // ── Mount: acquire context + start observing size ──────────────────────
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const ctx = canvas.getContext("2d", {
        alpha: true,           // transparent background — shows fluid sim below
        desynchronized: false, // keep in sync with compositor for clean layering
      });

      if (!ctx) {
        // 2D context unavailable — canvas stays invisible (no effect painted)
        console.warn("[WarpCanvas] Failed to acquire 2D context.");
        return;
      }

      handleRef.current.canvas = canvas;
      handleRef.current.ctx    = ctx;

      syncSize();
      onReady?.(handleRef.current);

      // ResizeObserver — tracks CSS layout changes (window resize, iOS DVH, rotation)
      const ro = new ResizeObserver(syncSize);
      ro.observe(canvas);

      // DPR media-query — tracks zoom and multi-monitor DPR changes
      let dprMq: MediaQueryList | null = null;
      const handleDPRChange = () => {
        syncSize();
        dprMq?.removeEventListener("change", handleDPRChange);
        dprMq = window.matchMedia(
          `(resolution: ${window.devicePixelRatio}dppx)`
        );
        dprMq.addEventListener("change", handleDPRChange, { once: true });
      };
      dprMq = window.matchMedia(
        `(resolution: ${window.devicePixelRatio}dppx)`
      );
      dprMq.addEventListener("change", handleDPRChange, { once: true });

      return () => {
        ro.disconnect();
        dprMq?.removeEventListener("change", handleDPRChange);
        handleRef.current.canvas = null;
        handleRef.current.ctx    = null;
      };
    }, [onReady, syncSize]);

    return (
      <canvas
        ref={canvasRef}
        style={{
          // ── Layout ──────────────────────────────────────────────────────
          position:   "fixed",
          inset:       0,
          width:      "100%",
          height:     "100%",
          display:    "block",

          // ── Layer position ───────────────────────────────────────────────
          // Above rocket SVG (z-index 10) and sector label (z-index 25),
          // below dock overlay (z-index 50).
          zIndex: WARP_Z_INDEX,

          // ── Interaction ──────────────────────────────────────────────────
          // Pass-through by default; blockInput switches to "auto" during
          // active warp so stray taps can't interfere with the animation.
          pointerEvents: blockInput ? "auto" : "none",

          // ── Rendering hint ───────────────────────────────────────────────
          // Disable touch callout and selection on mobile — this canvas
          // should never trigger long-press menus or text selection.
          touchAction:           "none",
          WebkitTapHighlightColor: "transparent",
          userSelect:            "none",
          WebkitUserSelect:      "none",
        } as React.CSSProperties}
        aria-hidden="true"
      />
    );
  }
);
