"use client";

import React, {
  useRef,
  useEffect,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from "react";

/** Maximum device pixel ratio — caps texture size on high-DPI screens. */
const MAX_DPR = 2;

/** WebGL2 context attributes optimised for a full-screen simulation. */
const GL_ATTRS: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  powerPreference: "high-performance",
  failIfMajorPerformanceCaveat: false,
};

/** Public handle exposed to the parent scene via forwardRef. */
export interface FluidCanvasHandle {
  gl: WebGL2RenderingContext | null;
  canvas: HTMLCanvasElement | null;
  /** Physical pixel width (CSS width × DPR). */
  width: number;
  /** Physical pixel height (CSS height × DPR). */
  height: number;
  /** Active device pixel ratio (capped at MAX_DPR). */
  dpr: number;
}

interface FluidCanvasProps {
  onReady?: (handle: FluidCanvasHandle) => void;
  onResize?: (width: number, height: number, dpr: number) => void;
  onUnsupported?: () => void;
  onPointerDown?: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerMove?: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerUp?: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerLeave?: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onContextMenu?: (e: React.MouseEvent<HTMLCanvasElement>) => void;
}

/**
 * FluidCanvas — Raw WebGL2 fullscreen canvas for the Navier-Stokes fluid sim.
 *
 * Responsibilities:
 *  - Renders a <canvas> filling 100vw / 100dvh (fixed inset 0)
 *  - Initialises WebGL2 context with performance-optimised attributes
 *  - Manages DPR-aware buffer dimensions (capped at MAX_DPR = 2)
 *  - ResizeObserver + DPR media-query keep buffer in sync with layout
 *  - Exposes GL context + dimensions via ref handle for simulation code
 *  - Fires onUnsupported() if WebGL2 is unavailable (triggers CSS fallback)
 *
 * Does NOT own the render loop — FluidScene owns rAF.
 */
export const FluidCanvas = forwardRef<FluidCanvasHandle, FluidCanvasProps>(
  function FluidCanvas(
    {
      onReady,
      onResize,
      onUnsupported,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerLeave,
      onContextMenu,
    },
    ref
  ) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const glRef = useRef<WebGL2RenderingContext | null>(null);
    const handleRef = useRef<FluidCanvasHandle>({
      gl: null,
      canvas: null,
      width: 0,
      height: 0,
      dpr: 1,
    });

    useImperativeHandle(ref, () => handleRef.current, []);

    /**
     * Sync the canvas buffer to CSS layout × DPR.
     * Idempotent — safe to call on every resize event.
     */
    const syncSize = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const dpr = Math.min(window.devicePixelRatio ?? 1, MAX_DPR);
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);

      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;

        const gl = glRef.current;
        if (gl) gl.viewport(0, 0, w, h);

        handleRef.current.width = w;
        handleRef.current.height = h;
        handleRef.current.dpr = dpr;

        onResize?.(w, h, dpr);
      }
    }, [onResize]);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const gl = canvas.getContext("webgl2", GL_ATTRS);
      if (!gl) {
        onUnsupported?.();
        return;
      }

      glRef.current = gl;
      handleRef.current.gl = gl;
      handleRef.current.canvas = canvas;

      syncSize();
      onReady?.(handleRef.current);

      // ResizeObserver tracks CSS layout changes (resize, orientation, iOS DVH)
      const ro = new ResizeObserver(syncSize);
      ro.observe(canvas);

      // DPR media-query tracks zoom / multi-monitor DPR changes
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
        gl.getExtension("WEBGL_lose_context")?.loseContext();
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
  }
);
