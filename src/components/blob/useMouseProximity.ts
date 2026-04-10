'use client';

import { useRef, useEffect, useCallback } from 'react';
import * as THREE from 'three';
import { useThree, useFrame } from '@react-three/fiber';

export interface MouseProximityState {
  /** Current mouse position in normalized device coordinates (-1 to 1) */
  ndc: THREE.Vector2;
  /** Mouse position projected into 3D world space */
  world: THREE.Vector3;
  /** Smoothed/interpolated world position (for organic feel) */
  smoothWorld: THREE.Vector3;
  /** Mouse velocity magnitude (for intensity scaling) */
  velocity: number;
  /** Whether the mouse is actively moving */
  isMoving: boolean;
  /** Distance from mouse to blob center */
  distanceToCenter: number;
}

/**
 * Hook that tracks mouse position and converts it to 3D world coordinates
 * with smooth interpolation for organic blob deformation.
 *
 * Uses raycasting against an invisible plane at z=0 to get accurate
 * world-space coordinates for the deformation shader.
 */
export function useMouseProximity(
  blobCenter: THREE.Vector3 = new THREE.Vector3(0, 0, 0),
  smoothingFactor: number = 0.08
): MouseProximityState {
  const { camera, size } = useThree();

  const stateRef = useRef<MouseProximityState>({
    ndc: new THREE.Vector2(0, 0),
    world: new THREE.Vector3(0, 0, 0),
    smoothWorld: new THREE.Vector3(100, 100, 100), // Start far away
    velocity: 0,
    isMoving: false,
    distanceToCenter: 100,
  });

  const prevNdc = useRef(new THREE.Vector2(0, 0));
  const lastMoveTime = useRef(0);
  const raycaster = useRef(new THREE.Raycaster());
  const plane = useRef(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0));
  const intersectPoint = useRef(new THREE.Vector3());

  // Handle mouse move
  const handleMouseMove = useCallback((event: MouseEvent) => {
    const x = (event.clientX / size.width) * 2 - 1;
    const y = -(event.clientY / size.height) * 2 + 1;
    stateRef.current.ndc.set(x, y);
    lastMoveTime.current = performance.now();
  }, [size.width, size.height]);

  // Handle touch start — immediately register initial touch position
  // so blob responds on first contact, not just on finger movement
  const handleTouchStart = useCallback((event: TouchEvent) => {
    if (event.touches.length > 0) {
      const touch = event.touches[0];
      const x = (touch.clientX / size.width) * 2 - 1;
      const y = -(touch.clientY / size.height) * 2 + 1;
      stateRef.current.ndc.set(x, y);
      lastMoveTime.current = performance.now();
    }
  }, [size.width, size.height]);

  // Handle touch move
  const handleTouchMove = useCallback((event: TouchEvent) => {
    if (event.touches.length > 0) {
      const touch = event.touches[0];
      const x = (touch.clientX / size.width) * 2 - 1;
      const y = -(touch.clientY / size.height) * 2 + 1;
      stateRef.current.ndc.set(x, y);
      lastMoveTime.current = performance.now();
    }
  }, [size.width, size.height]);

  // Handle touch end / cancel — move mouse "away" so blob relaxes
  const handleTouchEnd = useCallback(() => {
    stateRef.current.ndc.set(100, 100);
    lastMoveTime.current = 0;
  }, []);

  useEffect(() => {
    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('touchend', handleTouchEnd, { passive: true });
    window.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [handleMouseMove, handleTouchStart, handleTouchMove, handleTouchEnd]);

  // Update world position each frame
  useFrame(() => {
    const state = stateRef.current;

    // Raycast to get world position
    raycaster.current.setFromCamera(state.ndc, camera);
    raycaster.current.ray.intersectPlane(plane.current, intersectPoint.current);

    if (intersectPoint.current) {
      state.world.copy(intersectPoint.current);
    }

    // Smooth interpolation for organic feel
    state.smoothWorld.lerp(state.world, smoothingFactor);

    // Calculate velocity
    const dx = state.ndc.x - prevNdc.current.x;
    const dy = state.ndc.y - prevNdc.current.y;
    const rawVelocity = Math.sqrt(dx * dx + dy * dy);
    state.velocity = THREE.MathUtils.lerp(state.velocity, rawVelocity, 0.1);

    prevNdc.current.copy(state.ndc);

    // Check if mouse is actively moving
    state.isMoving = performance.now() - lastMoveTime.current < 200;

    // Distance to blob center
    state.distanceToCenter = state.smoothWorld.distanceTo(blobCenter);
  });

  return stateRef.current;
}
