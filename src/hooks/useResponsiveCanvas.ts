'use client';

import { useEffect, useRef, useCallback } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * Resolution state exposed to consumers (e.g., shader uniforms).
 */
export interface ResolutionState {
  /** Canvas width in CSS pixels */
  width: number;
  /** Canvas height in CSS pixels */
  height: number;
  /** Current device pixel ratio */
  dpr: number;
  /** Canvas width in physical pixels (width * dpr) */
  physicalWidth: number;
  /** Canvas height in physical pixels (height * dpr) */
  physicalHeight: number;
  /** Aspect ratio (width / height) */
  aspect: number;
}

/**
 * useResponsiveCanvas — Ensures the WebGL canvas, renderer, and camera
 * respond correctly to all viewport changes.
 *
 * R3F's Canvas already uses a ResizeObserver internally, but this hook
 * provides additional resilience for edge cases:
 *
 * 1. **DPR changes** — When a window is dragged between monitors with
 *    different pixel ratios (e.g., Retina → external display), the
 *    renderer must update its pixel ratio. R3F's `dpr` prop sets an
 *    initial range but doesn't auto-adapt on change.
 *
 * 2. **Mobile viewport quirks** — iOS Safari's dynamic address bar
 *    changes the visual viewport height without firing a standard
 *    resize event. We use the Visual Viewport API where available.
 *
 * 3. **Orientation changes** — Mobile orientation changes need explicit
 *    handling to update camera aspect ratio and renderer size reliably.
 *
 * 4. **Resolution uniforms** — Provides a resolution ref that can be
 *    fed directly into shader uniforms for resolution-dependent effects
 *    (e.g., anti-aliasing, screen-space calculations).
 *
 * 5. **Camera projection** — Explicitly updates camera aspect ratio
 *    and projection matrix on every resize, ensuring correct framing
 *    regardless of viewport shape.
 *
 * Must be called inside an R3F <Canvas> (requires useThree context).
 */
export function useResponsiveCanvas(): {
  resolution: React.RefObject<ResolutionState>;
} {
  const { gl, camera, size, set } = useThree();

  // Mutable resolution state — refs avoid re-renders on every resize
  const resolution = useRef<ResolutionState>({
    width: size.width,
    height: size.height,
    dpr: gl.getPixelRatio(),
    physicalWidth: size.width * gl.getPixelRatio(),
    physicalHeight: size.height * gl.getPixelRatio(),
    aspect: size.width / size.height,
  });

  // Track the last known DPR to detect changes
  const lastDpr = useRef(gl.getPixelRatio());

  /**
   * Core resize handler — updates renderer, camera, and resolution state.
   * Called on window resize, orientation change, visual viewport resize,
   * and DPR change.
   */
  const handleResize = useCallback(() => {
    const canvas = gl.domElement;
    const parent = canvas.parentElement;
    if (!parent) return;

    // Use the parent container's bounding rect for accurate dimensions.
    // This is more reliable than window.innerWidth/Height when the canvas
    // doesn't fill the entire viewport (e.g., future layouts with sidebars).
    const rect = parent.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;

    if (width === 0 || height === 0) return; // Avoid division by zero

    // Detect DPR changes (window moved between monitors)
    const currentDpr = Math.min(window.devicePixelRatio || 1, 2);
    const dprChanged = Math.abs(currentDpr - lastDpr.current) > 0.01;

    if (dprChanged) {
      gl.setPixelRatio(currentDpr);
      lastDpr.current = currentDpr;
    }

    // Update renderer size — this sets the actual canvas dimensions
    // in both CSS pixels (via style) and physical pixels (via width/height attrs)
    gl.setSize(width, height, false); // false = don't update style (parent handles it)

    // Update camera aspect ratio and projection matrix
    if (camera instanceof THREE.PerspectiveCamera) {
      const newAspect = width / height;
      if (Math.abs(camera.aspect - newAspect) > 0.001) {
        camera.aspect = newAspect;
        camera.updateProjectionMatrix();
      }
    } else if (camera instanceof THREE.OrthographicCamera) {
      // Support ortho cameras for future flexibility
      const halfWidth = width / 2;
      const halfHeight = height / 2;
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.updateProjectionMatrix();
    }

    // Update resolution state for shader uniforms
    const dpr = gl.getPixelRatio();
    resolution.current = {
      width,
      height,
      dpr,
      physicalWidth: Math.floor(width * dpr),
      physicalHeight: Math.floor(height * dpr),
      aspect: width / height,
    };

    // Inform R3F's internal state of the new size so useThree().size
    // and useThree().viewport stay in sync for other hooks
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    set({ size: { width, height, top: rect.top, left: rect.left } } as any);
  }, [gl, camera, set]);

  // --- Attach event listeners ---
  useEffect(() => {
    // Standard window resize
    window.addEventListener('resize', handleResize, { passive: true });

    // Orientation change (mobile) — fires after the rotation animation
    window.addEventListener('orientationchange', handleResize, { passive: true });

    // Visual Viewport API — catches iOS Safari address bar show/hide
    // and pinch-zoom changes that don't fire the standard resize event
    const visualViewport = window.visualViewport;
    if (visualViewport) {
      visualViewport.addEventListener('resize', handleResize, { passive: true });
    }

    // MediaQuery listener for DPR changes — fires when the window moves
    // between screens with different pixel ratios
    let dprMediaQuery: MediaQueryList | null = null;
    const setupDprListener = () => {
      // matchMedia for the current DPR — changes when DPR changes
      dprMediaQuery = window.matchMedia(
        `(resolution: ${window.devicePixelRatio}dppx)`
      );
      dprMediaQuery.addEventListener('change', handleDprChange);
    };

    const handleDprChange = () => {
      // Tear down old listener and set up for the new DPR
      if (dprMediaQuery) {
        dprMediaQuery.removeEventListener('change', handleDprChange);
      }
      handleResize();
      setupDprListener(); // Re-register for the new DPR value
    };

    setupDprListener();

    // Run once immediately to ensure initial state is correct
    handleResize();

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
      if (visualViewport) {
        visualViewport.removeEventListener('resize', handleResize);
      }
      if (dprMediaQuery) {
        dprMediaQuery.removeEventListener('change', handleDprChange);
      }
    };
  }, [handleResize]);

  return { resolution };
}
