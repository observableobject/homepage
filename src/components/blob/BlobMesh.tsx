'use client';

import { useRef, type ReactNode } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useMouseFollow } from '@/hooks/useMouseFollow';

/**
 * BlobFollowGroup — A wrapper group that gently follows the mouse cursor.
 *
 * Wraps any R3F children (e.g. BlobDeformation) in a <group> whose position
 * smoothly drifts toward the cursor with configurable lag. This creates
 * the "blob gently follows mouse" effect via composition — the child blob
 * component handles its own deformation/appearance independently.
 *
 * The group position is updated every frame via useFrame, never through
 * React state, ensuring smooth 60fps animation with zero re-renders.
 */
export function BlobFollowGroup({ children }: { children: ReactNode }) {
  const groupRef = useRef<THREE.Group>(null);

  // Mouse following with gentle, dreamy parameters
  const { position: smoothedPosition, velocity } = useMouseFollow({
    lerpFactor: 0.03, // Very gentle — creates dreamy drift
    maxDisplacement: 2.5, // Stay within comfortable viewport range
    returnSpeed: 0.02, // Slow drift back to center
    depthInfluence: 0.3, // Subtle depth breathing on fast movement
  });

  // Apply smoothed position to group every frame
  useFrame(() => {
    if (!groupRef.current) return;

    // Apply the smoothed mouse-follow position
    groupRef.current.position.x = smoothedPosition.current.x;
    groupRef.current.position.y = smoothedPosition.current.y;
    groupRef.current.position.z = smoothedPosition.current.z;

    // Ambient scale oscillation — gentle breathing independent of mouse
    // Uses layered sine waves at incommensurate frequencies for organic feel.
    // The blob gently pulses as if alive, even when the mouse is idle.
    const t = performance.now() * 0.001; // seconds
    const breathe = 1.0
      + Math.sin(t * 0.4) * 0.018        // Primary slow breathe
      + Math.sin(t * 0.23) * 0.010       // Secondary offset for non-uniform rhythm
      + Math.sin(t * 0.67) * 0.005;      // Subtle high-frequency shimmer

    // Velocity-reactive scale pulse — more pronounced when blob is being moved
    const speed = velocity.current;
    const velocityPulse = speed * 0.5;

    // Combine ambient breathing with velocity response
    const targetScale = breathe + velocityPulse;
    const currentScale = groupRef.current.scale.x;
    const smoothedScale = THREE.MathUtils.lerp(currentScale, targetScale, 0.05);
    groupRef.current.scale.setScalar(smoothedScale);
  });

  return <group ref={groupRef}>{children}</group>;
}

interface BlobMeshProps {
  /** Mouse state from WebGLCanvas — accepted for compatibility but ignored.
   *  Mouse tracking is handled internally via useMouseFollow hook for
   *  better performance (ref-based, no React re-renders). */
  mouse?: { x: number; y: number; isActive: boolean };
}

/**
 * BlobMesh — A translucent blob that gently follows the mouse cursor.
 *
 * Uses BlobFollowGroup for smooth cursor tracking. The blob drifts
 * toward the cursor with a dreamy lag, creating an ethereal presence.
 *
 * For richer effects, wrap <BlobDeformation /> with <BlobFollowGroup>
 * instead of using this standalone component.
 */
export function BlobMesh(_props: BlobMeshProps) {
  return (
    <BlobFollowGroup>
      <mesh>
        <icosahedronGeometry args={[1.5, 4]} />
        <meshPhysicalMaterial
          color="#e0e8ff"
          transparent
          opacity={0.35}
          roughness={0.1}
          metalness={0.1}
          clearcoat={1.0}
          clearcoatRoughness={0.1}
          transmission={0.6}
          thickness={1.5}
          envMapIntensity={1.0}
        />
      </mesh>
    </BlobFollowGroup>
  );
}
