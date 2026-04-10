'use client';

import { useState, useCallback, useRef } from 'react';
import * as THREE from 'three';

// ─── Constants ──────────────────────────────────────────────────────────────

/** Maximum simultaneous blobs before clicks give feedback instead of split. */
export const MAX_BLOBS = 128;

/** Minimum radius (world units) below which clicking gives feedback, no split. */
export const MIN_SPLIT_RADIUS = 0.15;

/** World-space speed (units/s) each child gets along the split axis. */
const SPLIT_SPEED = 1.8;

/** How far apart the two children spawn (fraction of child radius). */
const SPLIT_OFFSET = 0.9;

// ─── Types ───────────────────────────────────────────────────────────────────

/** Immutable definition for a single blob in the physics simulation. */
export interface BlobDef {
  readonly id: number;
  /** Initial world-space position [x, y, z] */
  readonly initialPosition: readonly [number, number, number];
  /** Initial world-space velocity [vx, vy, vz] */
  readonly initialVelocity: readonly [number, number, number];
  /** Blob radius in world units */
  readonly radius: number;
}

/**
 * Result of a split attempt:
 * - 'split'    → success, two children created
 * - 'at_max'   → blob count ≥ MAX_BLOBS, no split; show overflow feedback
 * - 'too_small'→ radius ≤ MIN_SPLIT_RADIUS, no split; show size feedback
 */
export type SplitResult = 'split' | 'at_max' | 'too_small';

// ─── ID generator ────────────────────────────────────────────────────────────

let _nextId = 1;
function genId(): number {
  return _nextId++;
}

// ─── Split geometry helper ───────────────────────────────────────────────────

/**
 * Given the parent's current world position/velocity and radius, produce two
 * child BlobDefs that:
 *  • each have radius = parent.radius × 0.5
 *  • spawn at the parent position offset ± along a random unit direction
 *  • inherit the parent velocity ± a perpendicular spread component
 */
function buildSplitChildren(
  pos: THREE.Vector3,
  vel: THREE.Vector3,
  radius: number
): [BlobDef, BlobDef] {
  const childRadius = radius * 0.5;

  // Pick a random 2-D split axis (z stays 0)
  const angle = Math.random() * Math.PI * 2;
  const ax = Math.cos(angle);
  const ay = Math.sin(angle);

  const offset = childRadius * SPLIT_OFFSET;

  return [
    {
      id: genId(),
      initialPosition: [pos.x + ax * offset, pos.y + ay * offset, 0],
      initialVelocity: [vel.x + ax * SPLIT_SPEED, vel.y + ay * SPLIT_SPEED, 0],
      radius: childRadius,
    },
    {
      id: genId(),
      initialPosition: [pos.x - ax * offset, pos.y - ay * offset, 0],
      initialVelocity: [vel.x - ax * SPLIT_SPEED, vel.y - ay * SPLIT_SPEED, 0],
      radius: childRadius,
    },
  ];
}

// ─── Hook ────────────────────────────────────────────────────────────────────

export interface BlobPhysicsReturn {
  /** Reactive array of blob definitions (changes trigger re-renders). */
  blobs: BlobDef[];
  /**
   * Attempt to split the blob with the given id.
   *
   * @param id        — id of the blob being clicked
   * @param pos       — current world position of that blob (from its physics ref)
   * @param vel       — current world velocity of that blob (from its physics ref)
   * @param radius    — current radius of that blob
   * @returns SplitResult indicating what happened
   */
  splitBlob: (
    id: number,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    radius: number
  ) => SplitResult;
  /**
   * External gravity vector [gx, gy] in world-space units/s².
   * Write to this ref from the mouse-gravity or gyroscope hooks.
   * PhysicsBlob reads it each frame to accelerate blobs.
   */
  gravityRef: React.MutableRefObject<{ x: number; y: number }>;
  /** True when blob count has hit the ceiling. */
  atMaxCount: boolean;
}

/**
 * useBlobPhysics — central state for the multi-blob physics simulation.
 *
 * Manages the reactive blob array and exposes a splitBlob callback for
 * click-to-duplicate behaviour.  Physics position/velocity for each blob live
 * in per-blob refs inside PhysicsBlob (zero allocations per frame here).
 *
 * Other hooks (mouse gravity, gyroscope) integrate by writing to gravityRef.
 */
export function useBlobPhysics(): BlobPhysicsReturn {
  const [blobs, setBlobs] = useState<BlobDef[]>(() => [
    {
      id: genId(),
      initialPosition: [0, 0, 0],
      // Small initial push so it isn't perfectly static on load
      initialVelocity: [0.5, 0.35, 0],
      radius: 1.5,
    },
  ]);

  /**
   * Shared gravity vector — written by external hooks (mouse/gyro),
   * consumed every frame by each PhysicsBlob's useFrame.
   * Keeping this as a ref (not state) avoids per-frame React re-renders.
   */
  const gravityRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const splitBlob = useCallback(
    (
      id: number,
      pos: THREE.Vector3,
      vel: THREE.Vector3,
      radius: number
    ): SplitResult => {
      // Guard: too small
      if (radius <= MIN_SPLIT_RADIUS) return 'too_small';

      let result: SplitResult = 'split';

      setBlobs((prev) => {
        // Guard: at capacity
        if (prev.length >= MAX_BLOBS) {
          result = 'at_max';
          return prev; // No change
        }

        // Remove parent, add two children
        const without = prev.filter((b) => b.id !== id);
        const [child1, child2] = buildSplitChildren(pos, vel, radius);
        return [...without, child1, child2];
      });

      return result;
    },
    []
  );

  return {
    blobs,
    splitBlob,
    gravityRef,
    atMaxCount: blobs.length >= MAX_BLOBS,
  };
}
