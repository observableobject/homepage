'use client';

import { useRef, useEffect } from 'react';

/**
 * GravitySourceState — the current gravity attractor in NDC space.
 *
 * Both `attractorNdcX` and `attractorNdcY` are in Normalized Device Coordinates
 * [-1, 1] (same space as useMouseNDC). The physics controller converts these
 * to world units each frame using the current R3F viewport dimensions.
 *
 * `isActive`: true when the attractor is live (mouse is in viewport, or
 * a touch is in progress). False when no input → blobs drift freely.
 *
 * `isGyroActive`: true when a gyroscope-based gravity source has taken over.
 * In that case, `attractorNdcX/Y` are ignored by the physics controller and
 * directional gyro gravity is used instead (handled by the AC 4 hook).
 */
export interface GravitySourceState {
  /** NDC X of gravity attractor: -1 = left edge, +1 = right edge. */
  attractorNdcX: number;
  /** NDC Y of gravity attractor: -1 = bottom edge, +1 = top edge. */
  attractorNdcY: number;
  /** Whether the attractor is currently active (mouse/touch present). */
  isActive: boolean;
  /**
   * Set to true by the gyroscope hook (AC 4) to signal that directional
   * gravity should be used instead of mouse attraction.
   * Default: false. Gyro hook writes this flag when permission is granted.
   */
  isGyroActive: boolean;
}

/**
 * useGravitySource — mouse cursor as gravity attractor (AC 5 fallback).
 *
 * ### Behaviour
 * Tracks mouse / touch position in NDC space and exposes it as a stable ref
 * so the physics loop can read it each frame with zero React re-renders.
 *
 * This hook is the **desktop / no-gyroscope fallback**: it fires on all
 * platforms, but the physics controller only uses `attractorNdcX/Y` when
 * `isGyroActive === false`. The gyroscope hook (AC 4) sets `isGyroActive`
 * to true when device-motion permission is granted, at which point the mouse
 * attractor is suppressed and directional gravity takes over.
 *
 * ### Usage
 * ```tsx
 * // Inside an R3F component (not required to be inside Canvas):
 * const gravityRef = useGravitySource();
 *
 * useFrame(() => {
 *   const g = gravityRef.current;
 *   const worldX = g.attractorNdcX * (viewport.width / 2);
 *   const worldY = g.attractorNdcY * (viewport.height / 2);
 *   stepPhysics(worldX, worldY, g.isActive && !g.isGyroActive, ...);
 * });
 * ```
 *
 * @returns A stable ref whose `.current` always holds the latest gravity state.
 */
export function useGravitySource(): React.RefObject<GravitySourceState> {
  const gravityRef = useRef<GravitySourceState>({
    attractorNdcX: 0,
    attractorNdcY: 0,
    isActive: false,
    isGyroActive: false,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // ── Mouse ────────────────────────────────────────────────────────────────

    const handleMouseMove = (e: MouseEvent) => {
      gravityRef.current.attractorNdcX =
        (e.clientX / window.innerWidth) * 2 - 1;
      gravityRef.current.attractorNdcY =
        -(e.clientY / window.innerHeight) * 2 + 1;
      gravityRef.current.isActive = true;
    };

    /**
     * mouseleave fires when cursor exits the browser window entirely.
     * Mark inactive so blobs are no longer pulled (they drift freely).
     */
    const handleMouseLeave = () => {
      gravityRef.current.isActive = false;
    };

    // ── Touch ────────────────────────────────────────────────────────────────

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const t = e.touches[0];
        gravityRef.current.attractorNdcX =
          (t.clientX / window.innerWidth) * 2 - 1;
        gravityRef.current.attractorNdcY =
          -(t.clientY / window.innerHeight) * 2 + 1;
        gravityRef.current.isActive = true;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const t = e.touches[0];
        gravityRef.current.attractorNdcX =
          (t.clientX / window.innerWidth) * 2 - 1;
        gravityRef.current.attractorNdcY =
          -(t.clientY / window.innerHeight) * 2 + 1;
        gravityRef.current.isActive = true;
      }
    };

    const handleTouchEnd = () => {
      gravityRef.current.isActive = false;
    };

    // All listeners are passive — we never call preventDefault()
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
  // Empty deps: all values read from window at call time — no stale closures.

  return gravityRef;
}
