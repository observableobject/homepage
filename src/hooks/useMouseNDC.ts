'use client';

import { useRef, useEffect } from 'react';

/**
 * Normalized Device Coordinates (NDC) position.
 *
 * Both axes are in the range [-1, 1]:
 *   - X: -1 = left edge,  +1 = right edge
 *   - Y: -1 = bottom edge, +1 = top edge  (WebGL convention — Y is flipped vs CSS)
 *
 * This is the coordinate system expected by Three.js raycasters,
 * shader uniforms (gl_FragCoord conversions), and WebGL clip-space math.
 */
export interface MouseNDCState {
  /** Current X in [-1, 1]. -1 = left viewport edge, +1 = right. */
  x: number;
  /** Current Y in [-1, 1]. -1 = bottom viewport edge, +1 = top. */
  y: number;
  /**
   * Whether a pointer is currently active inside the viewport.
   * False when the mouse has left the window or no touch is in progress.
   */
  isActive: boolean;
}

/**
 * useMouseNDC — Normalizes raw cursor / touch input to WebGL clip-space.
 *
 * This is the lowest-level mouse primitive in the interaction stack.
 * It converts CSS pixel coordinates reported by the browser into the
 * Normalized Device Coordinate (NDC) system expected by WebGL/Three.js:
 *
 *   ndcX = (clientX / windowWidth)  * 2 - 1       → [-1, +1] left→right
 *   ndcY = -(clientY / windowHeight) * 2 + 1       → [-1, +1] bottom→top
 *
 * The Y-axis is intentionally inverted: CSS measures from the top-left
 * corner downward, while WebGL clip-space has +Y pointing upward.
 * All Three.js APIs (Raycaster.setFromCamera, shader uniforms, etc.)
 * assume this WebGL convention.
 *
 * Design principles:
 * - **Ref-based, zero re-renders** — state is stored in a ref so that
 *   every animation frame reads the latest value without triggering
 *   React reconciliation. Use inside useFrame or read in event handlers.
 * - **SSR-safe** — event listeners are registered only inside useEffect,
 *   which never runs on the server. Safe for Next.js static generation.
 * - **Passive listeners** — all handlers are passive (non-blocking) so
 *   the browser can scroll/animate without waiting for JS.
 * - **Touch support** — mirrors pointer behavior for mobile; first touch
 *   immediately activates the NDC position so the blob responds on
 *   initial contact rather than only after the finger has moved.
 * - **Cleanup on unmount** — removes all listeners precisely, preventing
 *   memory leaks and stale handler captures.
 *
 * @returns A stable ref whose `.current` always holds the latest NDC state.
 *   Read it inside useFrame or other per-frame callbacks without deps.
 *
 * @example
 * ```tsx
 * // Inside an R3F component
 * const ndcRef = useMouseNDC();
 *
 * useFrame(() => {
 *   const { x, y, isActive } = ndcRef.current;
 *   raycaster.setFromCamera({ x, y }, camera);
 *   // ... rest of per-frame logic
 * });
 * ```
 */
export function useMouseNDC(): React.RefObject<MouseNDCState> {
  const ndcRef = useRef<MouseNDCState>({
    x: 0,
    y: 0,
    isActive: false,
  });

  useEffect(() => {
    /**
     * Converts CSS pixel coordinates to WebGL NDC.
     *
     * Uses window.innerWidth/Height (the visual viewport) rather than
     * document dimensions so the coordinate space always matches what the
     * renderer sees — even on mobile where the visual viewport may differ
     * from the layout viewport.
     */
    const toNDC = (clientX: number, clientY: number) => ({
      x: (clientX / window.innerWidth) * 2 - 1,
      // Negate Y: CSS origin is top-left (Y↓), WebGL origin is bottom-left (Y↑)
      y: -(clientY / window.innerHeight) * 2 + 1,
    });

    // --- Mouse ---

    const handleMouseMove = (e: MouseEvent) => {
      const { x, y } = toNDC(e.clientX, e.clientY);
      ndcRef.current.x = x;
      ndcRef.current.y = y;
      ndcRef.current.isActive = true;
    };

    /**
     * mouseleave on document fires when the cursor exits the browser window
     * (e.g., user moves to a different app or the OS taskbar). This lets
     * the blob know the cursor is gone so it can drift back to center.
     */
    const handleMouseLeave = () => {
      ndcRef.current.isActive = false;
    };

    // --- Touch ---

    /**
     * touchstart fires immediately on first contact — before any movement.
     * We register the initial position here so the blob responds the moment
     * a finger lands, rather than waiting for the first touchmove event.
     */
    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const touch = e.touches[0];
        const { x, y } = toNDC(touch.clientX, touch.clientY);
        ndcRef.current.x = x;
        ndcRef.current.y = y;
        ndcRef.current.isActive = true;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const touch = e.touches[0];
        const { x, y } = toNDC(touch.clientX, touch.clientY);
        ndcRef.current.x = x;
        ndcRef.current.y = y;
        ndcRef.current.isActive = true;
      }
    };

    /**
     * touchend / touchcancel: no active touch in progress.
     * Mark inactive — consumers (BlobDeformation, BlobFollowGroup, etc.)
     * will begin returning the blob to its neutral/ambient state.
     */
    const handleTouchEnd = () => {
      ndcRef.current.isActive = false;
    };

    // Register all listeners.
    // `{ passive: true }` on all handlers tells the browser these will never
    // call preventDefault(), allowing it to process scroll/zoom without delay.
    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    document.addEventListener('mouseleave', handleMouseLeave);
    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('touchend', handleTouchEnd, { passive: true });
    window.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseleave', handleMouseLeave);
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, []);
  // Empty deps: the toNDC conversion always reads from window.innerWidth/Height
  // at call time — no stale closure issue. Handlers are stable function refs
  // created fresh in this single useEffect run.

  return ndcRef;
}
