'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { BlobDeformation } from './BlobDeformation';
import { useGravitySource } from '@/hooks/useGravitySource';
import {
  getBlobs,
  initBlobs,
  resetBlobs,
  stepPhysics,
  splitBlob,
  BlobPhysicsState,
  MAX_BLOBS,
  MIN_BLOB_RADIUS,
  DEFAULT_BLOB_RADIUS,
} from '@/lib/blobPhysics';

// ─── Types ────────────────────────────────────────────────────────────────────

interface BlobEntry {
  id: string;
  radius: number;
  generation: number;
}

// ─── BlobPhysicsController ───────────────────────────────────────────────────

/**
 * BlobPhysicsController — orchestrates the full blob physics simulation.
 *
 * Responsibilities
 * ─────────────────
 * 1. **Gravity source (AC 5)**: Reads mouse/touch NDC via `useGravitySource`
 *    and converts to world-space attractor each frame. On desktop (or when
 *    gyroscope permission is not granted) the mouse cursor acts as a gravity
 *    attractor — blobs accelerate toward the cursor.
 *
 *    When `isGyroActive` is true (set by the AC 4 gyroscope hook), mouse
 *    attraction is suppressed and directional gyro gravity takes over.
 *
 * 2. **Physics step**: Calls `stepPhysics()` each frame with the current
 *    attractor + optional directional gravity + viewport bounds.
 *
 * 3. **Position sync**: Updates each blob's `THREE.Group` position directly
 *    via refs — no React state updates per frame (zero re-renders at 60fps).
 *
 * 4. **Multi-blob rendering**: Maintains a React state list of blob IDs so
 *    React's reconciler can mount/unmount `BlobDeformation` components when
 *    blobs are added (split — AC 6) or removed.
 *
 * 5. **Click handler** (AC 6 integration point): Split blobs on click.
 *    Triggers visual feedback flash when at limit or blob is too small (AC 7).
 *
 * This component must be placed inside an R3F `<Canvas>`.
 */
export function BlobPhysicsController() {
  const { viewport } = useThree();
  const gravityRef = useGravitySource();

  // ── Blob list state ────────────────────────────────────────────────────────
  // React state: only IDs + radii so reconciler knows how many
  // <BlobInstance> components to render. Positions are handled via refs.
  const [blobEntries, setBlobEntries] = useState<BlobEntry[]>([]);

  // ── Group refs for direct position mutation (no React re-renders) ─────────
  const groupRefs = useRef<Map<string, THREE.Group>>(new Map());

  // ── Flash state for limit/size feedback (AC 7) ────────────────────────────
  const [flashId, setFlashId] = useState<string | null>(null);

  // ── Initialise physics store on mount ─────────────────────────────────────
  useEffect(() => {
    resetBlobs(DEFAULT_BLOB_RADIUS);
    setBlobEntries(
      getBlobs().map((b) => ({
        id: b.id,
        radius: b.radius,
        generation: b.generation,
      }))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Per-frame physics + position sync ─────────────────────────────────────
  useFrame((_, delta) => {
    const g = gravityRef.current;
    const halfW = viewport.width / 2;
    const halfH = viewport.height / 2;

    // Convert NDC attractor → world space.
    // NDC [-1,1] → world [−halfW, +halfW] / [−halfH, +halfH]
    const attractorWorldX = g.attractorNdcX * halfW;
    const attractorWorldY = g.attractorNdcY * halfH;

    // Mouse attractor active when:
    //   • pointer is in viewport (g.isActive)  AND
    //   • gyroscope has NOT taken over (g.isGyroActive === false)
    // This is the AC 5 guard: desktop / no-gyro → mouse gravity.
    const useMouseAttractor = g.isActive && !g.isGyroActive;

    // Directional gravity from gyroscope (AC 4 writes these into gravityRef
    // by extending the GravitySourceState with gyro fields at runtime).
    // When gyro is inactive, both default to 0.
    const ext = g as unknown as Record<string, number>;
    const dirGX = g.isGyroActive ? (ext['gyroGravityX'] ?? 0) : 0;
    const dirGY = g.isGyroActive ? (ext['gyroGravityY'] ?? 0) : 0;

    stepPhysics(
      attractorWorldX,
      attractorWorldY,
      useMouseAttractor,
      dirGX,
      dirGY,
      halfW,
      halfH,
      delta
    );

    // Sync Three.js group positions directly from physics state
    for (const blob of getBlobs()) {
      const group = groupRefs.current.get(blob.id);
      if (group) {
        group.position.set(blob.position.x, blob.position.y, 0);
      }
    }
  });

  // ── Click handler: split blob (AC 6 / AC 7) ───────────────────────────────
  const handleBlobClick = useCallback((id: string) => {
    const blob = getBlobs().find((b) => b.id === id);
    if (!blob) return;

    // Check for limit / minimum-size conditions → show feedback (AC 7)
    const atLimit = getBlobs().length >= MAX_BLOBS;
    const tooSmall = blob.radius * 0.5 < MIN_BLOB_RADIUS;

    if (atLimit || tooSmall) {
      setFlashId(id);
      setTimeout(() => setFlashId(null), 300);
      return;
    }

    // Perform split
    const result = splitBlob(id);
    if (!result) return;

    // Sync React entry list to include the new child blob
    setBlobEntries(
      getBlobs().map((b) => ({
        id: b.id,
        radius: b.radius,
        generation: b.generation,
      }))
    );
  }, []);

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <>
      {blobEntries.map((entry) => (
        <BlobInstance
          key={entry.id}
          id={entry.id}
          radius={entry.radius}
          isFlashing={flashId === entry.id}
          groupRefs={groupRefs}
          onBlobClick={handleBlobClick}
        />
      ))}
    </>
  );
}

// ─── BlobInstance ─────────────────────────────────────────────────────────────

interface BlobInstanceProps {
  id: string;
  radius: number;
  isFlashing: boolean;
  groupRefs: React.RefObject<Map<string, THREE.Group>>;
  onBlobClick: (id: string) => void;
}

/**
 * BlobInstance — a single physics-driven blob.
 *
 * Wraps `BlobDeformation` in a `THREE.Group` whose position is mutated
 * directly each frame by `BlobPhysicsController`. The group ref is
 * registered in the shared `groupRefs` map on mount and removed on unmount.
 *
 * An invisible sphere mesh covers the visual blob to capture click/tap
 * events without requiring `BlobDeformation` to know about click handling.
 * This keeps `BlobDeformation` focused on rendering.
 */
function BlobInstance({
  id,
  radius,
  isFlashing,
  groupRefs,
  onBlobClick,
}: BlobInstanceProps) {
  const groupRef = useRef<THREE.Group>(null);

  // Register group ref in the shared map so the physics controller can
  // mutate position directly each frame
  useEffect(() => {
    if (groupRef.current) {
      groupRefs.current.set(id, groupRef.current);
    }
    return () => {
      groupRefs.current.delete(id);
    };
  }, [id, groupRefs]);

  return (
    <group ref={groupRef}>
      {/* Visual blob — deformation + Fresnel glass shading */}
      <BlobDeformation
        radius={radius}
        opacity={isFlashing ? 0.85 : 0.30}
      />

      {/*
       * Invisible click-capture sphere (AC 6 / AC 7).
       * Slightly larger than the visual blob to give a comfortable tap target.
       * meshBasicMaterial with opacity=0 is fully transparent but still
       * participates in R3F raycasting — click events are delivered.
       */}
      <mesh
        onClick={(e) => {
          e.stopPropagation();
          onBlobClick(id);
        }}
      >
        <sphereGeometry args={[radius * 1.15, 16, 16]} />
        <meshBasicMaterial
          transparent
          opacity={0}
          depthWrite={false}
          side={THREE.FrontSide}
        />
      </mesh>
    </group>
  );
}
