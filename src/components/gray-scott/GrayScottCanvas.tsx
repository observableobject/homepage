"use client";

import React, {
  useRef,
  useEffect,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from "react";

/** Maximum device pixel ratio to cap for performance on high-DPI screens. */
const MAX_DPR = 2;

/** WebGL2 context creation attributes. */
const GL_CONTEXT_ATTRS: WebGLContextAttributes = {
  alpha: false,          // Opaque — simulation fills 100% of screen
  antialias: false,      // Not needed — simulation is full-screen texture
  depth: false,          // No depth buffer — 2D simulation
  stencil: false,
  preserveDrawingBuffer: false,
  powerPreference: "high-performance",
  failIfMajorPerformanceCaveat: false, // Still init on software renderer, just slower
};

/**
 * Public handle exposed via forwardRef so parent components can access
 * the WebGL2 context and canvas dimensions after mount.
 */
export interface GrayScottCanvasHandle {
  gl: WebGL2RenderingContext | null;
  canvas: HTMLCanvasElement | null;
  /** Width in physical pixels (CSS width × DPR). */
  width: number;
  /** Height in physical pixels (CSS height × DPR). */
  height: number;
  /** Current device pixel ratio (capped at MAX_DPR). */
  dpr: number;
}

interface GrayScottCanvasProps {
  /** Called once WebGL2 context is ready. */
  onReady?: (handle: GrayScottCanvasHandle) => void;
  /** Called on each resize with new dimensions. */
  onResize?: (width: number, height: number, dpr: number) => void;
  /** Called when WebGL2 is not available. */
  onUnsupported?: () => void;
  /** Pointer event handlers for seed injection via mouse/touch. */
  onPointerDown?: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerMove?: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerUp?: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  /** Fired when pointer leaves the canvas — always clears active state. */
  onPointerLeave?: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  /** Right-click / context-menu: erase region at cursor. */
  onContextMenu?: (e: React.MouseEvent<HTMLCanvasElement>) => void;
}

/**
 * GrayScottCanvas — Raw WebGL2 full-screen canvas.
 *
 * Responsibilities (Sub-AC 1):
 * - Renders a <canvas> filling 100vw / 100dvh
 * - Initializes WebGL2 context with performance-optimized attributes
 * - Manages pixel-ratio-aware dimensions (capped at MAX_DPR = 2)
 * - ResizeObserver keeps canvas buffer in sync with CSS layout
 * - Exposes GL context + dimensions via ref handle for simulation code
 * - Graceful: fires onUnsupported() if WebGL2 is unavailable
 *
 * Does NOT own the render loop — the simulation layer owns rAF.
 */
export const GrayScottCanvas = forwardRef<
  GrayScottCanvasHandle,
  GrayScottCanvasProps
>(function GrayScottCanvas(
  { onReady, onResize, onUnsupported, onPointerDown, onPointerMove, onPointerUp, onPointerLeave, onContextMenu },
  ref
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<WebGL2RenderingContext | null>(null);
  const handleRef = useRef<GrayScottCanvasHandle>({
    gl: null,
    canvas: null,
    width: 0,
    height: 0,
    dpr: 1,
  });

  // Expose handle to parent via forwardRef
  useImperativeHandle(ref, () => handleRef.current, []);

  /**
   * Resize the canvas buffer to match CSS layout × DPR.
   * Idempotent — safe to call on every resize event.
   */
  const syncSize = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dpr = Math.min(window.devicePixelRatio ?? 1, MAX_DPR);
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);

    // Only update when dimensions actually changed — avoids unnecessary
    // texture reallocation in the simulation layer
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;

      // Update the viewport to match new buffer size
      const gl = glRef.current;
      if (gl) {
        gl.viewport(0, 0, w, h);
      }

      // Update handle
      handleRef.current.width = w;
      handleRef.current.height = h;
      handleRef.current.dpr = dpr;

      onResize?.(w, h, dpr);
    }
  }, [onResize]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // --- Attempt WebGL2 init ---
    const gl = canvas.getContext("webgl2", GL_CONTEXT_ATTRS);

    if (!gl) {
      // WebGL2 unavailable — signal parent so it can show CSS fallback
      onUnsupported?.();
      return;
    }

    glRef.current = gl;

    // Populate handle
    handleRef.current.gl = gl;
    handleRef.current.canvas = canvas;

    // Initial size sync before firing onReady
    syncSize();

    onReady?.(handleRef.current);

    // --- ResizeObserver for layout changes ---
    // Fires when the canvas CSS dimensions change (window resize, orientation,
    // dynamic viewport on iOS Safari, etc.)
    const ro = new ResizeObserver(() => {
      syncSize();
    });
    ro.observe(canvas);

    // Also listen to devicePixelRatio changes (e.g. zoom level changes,
    // moving window between monitors with different DPRs)
    let dprMq: MediaQueryList | null = null;
    const handleDPRChange = () => {
      syncSize();
      // Re-attach listener for the new DPR value
      if (dprMq) dprMq.removeEventListener("change", handleDPRChange);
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

      // Lose the context explicitly to free GPU resources
      const loseCtx = gl.getExtension("WEBGL_lose_context");
      loseCtx?.loseContext();

      glRef.current = null;
      handleRef.current.gl = null;
      handleRef.current.canvas = null;
    };
  }, [onReady, onUnsupported, syncSize]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: "fixed",
        inset: 0,
        width: "100%",
        height: "100%",
        // 100dvh respects iOS Safari dynamic toolbar
        // Combined with fixed inset:0, this reliably fills the visible viewport
        display: "block",
        touchAction: "none",
      }}
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
      onContextMenu={onContextMenu}
    />
  );
});
