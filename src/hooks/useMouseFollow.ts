'use client';

import { useRef, useEffect, useCallback } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * Configuration for mouse-following behavior.
 *
 * @property lerpFactor - How quickly the blob catches up to the cursor (0-1).
 *   Lower values = more gentle, dreamy lag. Default 0.03.
 * @property maxDisplacement - Maximum distance the blob can move from center.
 *   Keeps it from flying off-screen. Default 2.5 world units.
 * @property returnSpeed - How quickly the blob returns to center when mouse
 *   leaves the viewport. Default 0.02.
 * @property depthInfluence - How much the Z-axis responds to mouse speed,
 *   creating a subtle "breathing" depth effect. Default 0.3.
 */
export interface MouseFollowConfig {
  lerpFactor?: number;
  maxDisplacement?: number;
  returnSpeed?: number;
  depthInfluence?: number;
}

/**
 * Hook that provides smooth, organic mouse-following behavior for a 3D object.
 *
 * Returns a ref containing the current smoothed position (THREE.Vector3)
 * that updates every frame. The blob gently drifts toward the cursor
 * with configurable lag, creating an ethereal, living feel.
 *
 * Handles both mouse and touch input, normalizing coordinates to world space.
 * When the pointer leaves the viewport, the position gently returns to center.
 */
export function useMouseFollow(config: MouseFollowConfig = {}) {
  const {
    lerpFactor = 0.03,
    maxDisplacement = 2.5,
    returnSpeed = 0.02,
    depthInfluence = 0.3,
  } = config;

  // Raw pointer position in normalized device coordinates (-1 to 1)
  const pointerNDC = useRef(new THREE.Vector2(0, 0));
  // Whether the pointer is currently over the viewport
  const isPointerActive = useRef(false);
  // Smoothed target position in world space
  const targetPosition = useRef(new THREE.Vector3(0, 0, 0));
  // Current smoothed position (what the blob actually follows)
  const smoothedPosition = useRef(new THREE.Vector3(0, 0, 0));
  // Previous pointer position for velocity calculation
  const prevPointer = useRef(new THREE.Vector2(0, 0));
  // Pointer velocity for depth breathing effect
  const pointerVelocity = useRef(0);

  const { viewport, camera } = useThree();

  // Convert NDC to world-space coordinates scaled to viewport
  const ndcToWorld = useCallback(
    (ndc: THREE.Vector2): THREE.Vector3 => {
      const x = (ndc.x * viewport.width) / 2;
      const y = (ndc.y * viewport.height) / 2;
      return new THREE.Vector3(x, y, 0);
    },
    [viewport.width, viewport.height]
  );

  // Track raw pointer position from DOM events
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent | MouseEvent) => {
      const x = (e.clientX / window.innerWidth) * 2 - 1;
      const y = -(e.clientY / window.innerHeight) * 2 + 1;
      pointerNDC.current.set(x, y);
      isPointerActive.current = true;
    };

    // Handle touch start — immediately activate on first contact
    // so blob responds without waiting for finger movement
    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const touch = e.touches[0];
        const x = (touch.clientX / window.innerWidth) * 2 - 1;
        const y = -(touch.clientY / window.innerHeight) * 2 + 1;
        pointerNDC.current.set(x, y);
        isPointerActive.current = true;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const touch = e.touches[0];
        const x = (touch.clientX / window.innerWidth) * 2 - 1;
        const y = -(touch.clientY / window.innerHeight) * 2 + 1;
        pointerNDC.current.set(x, y);
        isPointerActive.current = true;
      }
    };

    const handlePointerLeave = () => {
      isPointerActive.current = false;
    };

    const handleTouchEnd = () => {
      isPointerActive.current = false;
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    document.addEventListener('pointerleave', handlePointerLeave);
    window.addEventListener('touchend', handleTouchEnd, { passive: true });
    window.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      document.removeEventListener('pointerleave', handlePointerLeave);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, []);

  // Per-frame update: smoothly interpolate toward target
  useFrame((_, delta) => {
    // Clamp delta to avoid jumps on tab-switch or lag spikes
    const dt = Math.min(delta, 0.1);
    // Frame-rate independent lerp factor
    const frameLerp = 1 - Math.pow(1 - lerpFactor, dt * 60);

    if (isPointerActive.current) {
      // Calculate pointer velocity for depth effect
      const dx = pointerNDC.current.x - prevPointer.current.x;
      const dy = pointerNDC.current.y - prevPointer.current.y;
      const speed = Math.sqrt(dx * dx + dy * dy);
      pointerVelocity.current = THREE.MathUtils.lerp(
        pointerVelocity.current,
        speed,
        0.1
      );
      prevPointer.current.copy(pointerNDC.current);

      // Convert NDC to world position
      const worldTarget = ndcToWorld(pointerNDC.current);

      // Clamp to max displacement
      worldTarget.clampLength(0, maxDisplacement);

      // Add subtle depth response based on pointer speed
      worldTarget.z = -pointerVelocity.current * depthInfluence * 10;

      targetPosition.current.copy(worldTarget);
    } else {
      // Gently return to center when pointer is gone
      const frameReturn = 1 - Math.pow(1 - returnSpeed, dt * 60);
      targetPosition.current.lerp(new THREE.Vector3(0, 0, 0), frameReturn);
      pointerVelocity.current *= 0.95;
    }

    // Smooth interpolation toward target
    smoothedPosition.current.lerp(targetPosition.current, frameLerp);
  });

  return {
    /** Smoothed position - apply this to your mesh's position each frame */
    position: smoothedPosition,
    /** Whether the pointer is currently active in the viewport */
    isActive: isPointerActive,
    /** Current pointer velocity (useful for additional effects) */
    velocity: pointerVelocity,
    /** Raw pointer NDC coordinates */
    pointerNDC,
  };
}
