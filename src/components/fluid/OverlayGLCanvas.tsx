"use client";

/**
 * OverlayGLCanvas.tsx — Full-screen WebGL overlay canvas for shader-based effects.
 *
 * Provides a WebGL rendering context that layers above the fluid simulation,
 * rocket SVG, and sector labels — intended for warp/hyperspace transition shaders
 * and any future GPU-accelerated overlay effects.
 *
 * Layer stack:
 *   z-index auto  → FluidCanvas (WebGL2 fluid sim, alpha:false)
 *   z-index 10    → RocketOverlay (SVG rocket ship)
 *   z-index 25    → SectorLabel (sector identity text)
 *   z-index 28    → OverlayGLCanvas  ← this component (WebGL effects overlay)
 *   z-index 30    → WarpCanvas (2D canvas, deprecated path)
 *   z-index 50    → DockOverlay (full-screen content veil)
 *
 * Context differences vs FluidCanvas:
 *   - alpha: true    — overlay must composite transparently above the fluid sim
 *   - antialias: configurable (default true) — smooth shader-drawn geometry
 *   - preserveDrawingBuffer: configurable — enables frame capture / screenshot
 *   - WebGL2 → WebGL fallback — broader device support for overlay effects
 *
 * WebGL context initialisation strategy:
 *   1. Try getContext('webgl2') — full ES 3.0 shader support
 *   2. Fallback getContext('webgl') — ES 2.0 baseline, Safari ≤ 14 / some mobile
 *   3. If both fail, fire onUnsupported() and skip rendering
 *
 * The handle exposes:
 *   - gl       : WebGL2RenderingContext | WebGLRenderingContext | null
 *   - isWebGL2 : true if WebGL2 was acquired
 *   - canvas   : HTMLCanvasElement | null
 *   - width    : physical pixel width (CSS × DPR)
 *   - height   : physical pixel height (CSS × DPR)
 *   - dpr      : active device pixel ratio (capped at MAX_DPR)
 *
 * Usage:
 *   const overlayRef = useRef<OverlayGLCanvasHandle>(null);
 *   <OverlayGLCanvas ref={overlayRef} onReady={handleOverlayReady} />
 *
 *   // Inside rAF loop:
 *   const { gl, width, height } = overlayRef.current;
 *   gl.clear(gl.COLOR_BUFFER_BIT);
 *   // ... draw warp frame via shader calls ...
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

/** Z-index position in the layer stack — above sector label, below 2D warp/dock. */
const OVERLAY_GL_Z_INDEX = 28;

// ─── Public handle ────────────────────────────────────────────────────────────

/**
 * Imperative handle exposed via forwardRef.
 * Gives the warp shader system direct GL access without React re-renders.
 */
export interface OverlayGLCanvasHandle {
  /** The underlying HTML canvas element — null before mount. */
  canvas: HTMLCanvasElement | null;
  /**
   * WebGL rendering context — null before mount or if context creation failed.
   * May be WebGL2RenderingContext or the legacy WebGLRenderingContext fallback.
   * Always check `isWebGL2` before using WebGL2-specific APIs.
   */
  gl: WebGL2RenderingContext | WebGLRenderingContext | null;
  /**
   * True when the acquired context is WebGL2 (supports ES 3.0 shaders, UBOs,
   * transform feedback, etc.).  False when the WebGL fallback was used.
   */
  isWebGL2: boolean;
  /** Physical pixel width (CSS width × DPR). Updated on every resize. */
  width: number;
  /** Physical pixel height (CSS height × DPR). Updated on every resize. */
  height: number;
  /** Active device pixel ratio (capped at MAX_DPR). */
  dpr: number;
}

// ─── Props ────────────────────────────────────────────────────────────────────

export interface OverlayGLCanvasProps {
  /**
   * Produce a transparent overlay — alpha compositing against the fluid sim.
   * Default: true.  Set false only if the overlay fully covers the viewport.
   */
  alpha?: boolean;
  /**
   * Enable MSAA anti-aliasing for shader-drawn geometry (lines, arcs, etc.).
   * Has no effect on fullscreen-quad / post-process shaders.
   * Default: true.
   */
  antialias?: boolean;
  /**
   * When true, the canvas back-buffer is preserved between frames so pixel
   * reads (gl.readPixels) and screenshot captures return meaningful data.
   * Incurs a performance cost on some GPUs — only enable when needed.
   * Default: false.
   */
  preserveDrawingBuffer?: boolean;
  /**
   * When true, pointer events are intercepted (blockInput = "auto").
   * When false (default), events pass through to the underlying fluid sim.
   */
  blockInput?: boolean;
  /**
   * Called once the canvas is mounted and a GL context is ready.
   * Useful for one-time shader compilation that must happen before the rAF loop.
   */
  onReady?: (handle: OverlayGLCanvasHandle) => void;
  /**
   * Called whenever the canvas buffer is resized.
   * Downstream code should call gl.viewport(0, 0, width, height) here
   * or inside their own resize handlers.
   */
  onResize?: (width: number, height: number, dpr: number) => void;
  /**
   * Called if neither WebGL2 nor WebGL context could be acquired.
   * The caller should disable any shader-dependent overlay effects.
   */
  onUnsupported?: () => void;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * OverlayGLCanvas — Full-screen WebGL overlay canvas.
 *
 * Lifecycle:
 *  1. Mount: canvas ref bound, WebGL2 context attempted, WebGL fallback on fail.
 *  2. If both contexts fail: onUnsupported() fired, canvas stays inert.
 *  3. ResizeObserver: keeps buffer in sync with CSS layout (orientation, zoom).
 *  4. DPR media-query: re-sizes buffer when display scaling changes.
 *  5. Unmount: observer + listener cleaned up; context reference cleared.
 *
 * The canvas is always present in the DOM but transparent when not actively
 * rendering, so there is no mount/unmount jank during warp entry/exit.
 */
export const OverlayGLCanvas = forwardRef<
  OverlayGLCanvasHandle,
  OverlayGLCanvasProps
>(function OverlayGLCanvas(
  {
    alpha = true,
    antialias = true,
    preserveDrawingBuffer = false,
    blockInput = false,
    onReady,
    onResize,
    onUnsupported,
  },
  ref
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<OverlayGLCanvasHandle>({
    canvas:   null,
    gl:       null,
    isWebGL2: false,
    width:    0,
    height:   0,
    dpr:      1,
  });

  // Expose handle to parent via ref
  useImperativeHandle(ref, () => handleRef.current, []);

  /**
   * Sync canvas buffer dimensions to CSS layout × DPR.
   * Also updates the GL viewport to match the new buffer size.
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

      const gl = handleRef.current.gl;
      if (gl) gl.viewport(0, 0, w, h);

      handleRef.current.width  = w;
      handleRef.current.height = h;
      handleRef.current.dpr    = dpr;

      onResize?.(w, h, dpr);
    }
  }, [onResize]);

  // ── Mount: acquire WebGL context + start observing size ──────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // ── Context attributes ─────────────────────────────────────────────────
    // alpha:true        — transparent overlay; composites above fluid sim
    // antialias:true    — smooth shader-drawn geometry (MSAA where supported)
    // preserveDrawingBuffer — configurable; enables gl.readPixels / screenshots
    // depth/stencil:false — overlay shaders don't use depth/stencil testing
    // powerPreference   — high-performance GPU for smooth overlay animation
    // failIfMajorPerformanceCaveat:false — prefer software fallback over failure
    const ctxAttrs: WebGLContextAttributes = {
      alpha,
      antialias,
      preserveDrawingBuffer,
      depth:                       false,
      stencil:                     false,
      powerPreference:             "high-performance",
      failIfMajorPerformanceCaveat: false,
    };

    // ── WebGL2 → WebGL fallback ────────────────────────────────────────────
    // Try WebGL2 first (ES 3.0 — needed for GLSL 300 es shaders, UBOs, etc.).
    // Fall back to WebGL (ES 2.0) for Safari ≤ 14, some Android WebViews,
    // and any device that reports WebGL2 as unsupported.
    let gl: WebGL2RenderingContext | WebGLRenderingContext | null = null;
    let isWebGL2 = false;

    const gl2 = canvas.getContext("webgl2", ctxAttrs) as WebGL2RenderingContext | null;
    if (gl2) {
      gl       = gl2;
      isWebGL2 = true;
    } else {
      // WebGL2 unavailable — try legacy WebGL context
      const gl1 = canvas.getContext("webgl", ctxAttrs) as WebGLRenderingContext | null;
      if (gl1) {
        gl       = gl1;
        isWebGL2 = false;
      }
    }

    if (!gl) {
      // Neither context available — fire unsupported callback and bail
      console.warn(
        "[OverlayGLCanvas] WebGL unavailable — neither webgl2 nor webgl " +
        "context could be acquired. Overlay shader effects disabled."
      );
      onUnsupported?.();
      return;
    }

    if (process.env.NODE_ENV === "development") {
      console.log(
        `[OverlayGLCanvas] Context acquired: ${isWebGL2 ? "WebGL2" : "WebGL (fallback)"}`
      );
    }

    // ── Store context in handle ────────────────────────────────────────────
    handleRef.current.canvas   = canvas;
    handleRef.current.gl       = gl;
    handleRef.current.isWebGL2 = isWebGL2;

    // ── Initial GL state ───────────────────────────────────────────────────
    // Enable alpha blending so transparent overlay composites correctly
    // against the fluid sim below.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // Clear to fully transparent on first frame
    gl.clearColor(0, 0, 0, 0);

    syncSize();
    onReady?.(handleRef.current);

    // ── ResizeObserver: CSS layout changes ────────────────────────────────
    const ro = new ResizeObserver(syncSize);
    ro.observe(canvas);

    // ── DPR media-query: zoom / multi-monitor DPR changes ─────────────────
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
      handleRef.current.canvas   = null;
      handleRef.current.gl       = null;
      handleRef.current.isWebGL2 = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    // Context attributes — if these change the component must be remounted,
    // so we intentionally list them as deps to trigger a new context.
    alpha,
    antialias,
    preserveDrawingBuffer,
    // Callbacks are listed for completeness; they're expected to be stable refs.
    onReady,
    onUnsupported,
    syncSize,
  ]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        // ── Layout ────────────────────────────────────────────────────────
        position:   "fixed",
        inset:       0,
        width:      "100%",
        height:     "100%",
        display:    "block",

        // ── Layer position ────────────────────────────────────────────────
        // Above sector label (z-index 25) and rocket SVG (z-index 10),
        // below 2D warp canvas (z-index 30) and dock overlay (z-index 50).
        zIndex: OVERLAY_GL_Z_INDEX,

        // ── Interaction ───────────────────────────────────────────────────
        // Pass-through by default; blockInput switches to "auto" to intercept
        // all input during active warp animations.
        pointerEvents: blockInput ? "auto" : "none",

        // ── Mobile / touch ────────────────────────────────────────────────
        touchAction:              "none",
        WebkitTapHighlightColor:  "transparent",
        userSelect:               "none",
        WebkitUserSelect:         "none",
      } as React.CSSProperties}
      aria-hidden="true"
    />
  );
});

// ─── Type guard helpers ───────────────────────────────────────────────────────

/**
 * Type guard — narrows a WebGL rendering context to WebGL2RenderingContext.
 * Use this before calling any WebGL2-only APIs.
 *
 * @example
 * const { gl, isWebGL2 } = overlayRef.current;
 * if (gl && isWebGL2GL(gl)) {
 *   gl.drawArraysInstanced(...);  // WebGL2-only
 * }
 */
export function isWebGL2GL(
  gl: WebGL2RenderingContext | WebGLRenderingContext
): gl is WebGL2RenderingContext {
  return typeof (gl as WebGL2RenderingContext).drawArraysInstanced === "function";
}
