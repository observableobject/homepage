'use client';

import { useFrame } from '@react-three/fiber';

import { useBlobPhysics } from '@/hooks/useBlobPhysics';
import { useDeviceMotion } from '@/hooks/useDeviceMotion';
import { useGravitySource } from '@/hooks/useGravitySource';
import { PhysicsBlob } from './PhysicsBlob';

// ─── Gravity sensitivity constants (AC 4c) ────────────────────────────────────
//
// These values tune how the gyroscope tilt and mouse position are translated
// into directional gravity that accelerates the blobs.
//
// GYRO_SENSITIVITY
//   Scale factor applied to the raw gyroscope NDC value [-1, 1] before it is
//   written into gravityRef. The gyro already provides a smooth, dead-zoned
//   NDC signal (see useDeviceMotion). This multiplier controls how "responsive"
//   the device tilt feels:
//     • Too low  → blobs barely react, feels sluggish
//     • Too high → blobs immediately pin to the edge, feels "sticky"
//   1.0 means the NDC value is passed as-is to the physics engine, where
//   GRAVITY_SCALE (PhysicsBlob.tsx, default 8.0) applies the final world-space
//   acceleration per second. Combined effect: ±45° tilt → ±8 world-units/s².
//
// MOUSE_GRAVITY_SENSITIVITY
//   On desktop/no-gyro, the mouse cursor acts as a gravity attractor. The raw
//   NDC position of the cursor is used as a directional gravity signal here,
//   meaning blobs drift toward the side of the screen the cursor is on.
//   0.45 gives a gentle pull — blobs are influenced but not magnetically locked.
//
// Both values are dimensionless multipliers; GRAVITY_SCALE in PhysicsBlob
// is the final conversion from this normalised gravity to world-space m/s².

const GYRO_SENSITIVITY = 1.0;
const MOUSE_GRAVITY_SENSITIVITY = 0.45;

// ─── GravityBridge ────────────────────────────────────────────────────────────

/**
 * GravityBridge — R3F component (must be inside <Canvas>) that each frame
 * reads the active gravity source and writes the resulting vector into the
 * shared `gravityRef` consumed by every PhysicsBlob.
 *
 * ### Priority:
 * 1. Gyroscope (mobile, DeviceOrientation granted) → directional gravity from tilt
 * 2. Mouse/touch (desktop, or when gyro unavailable/denied) → directional pull
 *    toward cursor position (simulates mild attractive force)
 * 3. Neither active → gravity = (0, 0), blobs decelerate via damping alone
 *
 * ### Why a separate component?
 * Placing this logic here (inside Canvas) lets us use useFrame directly, which
 * runs synchronously in the R3F animation loop before PhysicsBlob useFrames.
 * This guarantees gravityRef is always up-to-date when each blob reads it.
 *
 * @param gravityRef - Mutable ref shared with all PhysicsBlob instances.
 *   Written here each frame; read in each blob's useFrame.
 */
interface GravityBridgeProps {
  gravityRef: React.MutableRefObject<{ x: number; y: number }>;
}

function GravityBridge({ gravityRef }: GravityBridgeProps) {
  // ── Gyroscope source (mobile) ──────────────────────────────────────────────
  // gravityRef from useDeviceMotion provides smoothed, dead-zoned NDC tilt.
  // On iOS 13+: starts inactive until requestPermission() is called.
  // On Android / non-iOS: activates automatically once events begin.
  // On desktop: DeviceOrientationEvent absent → isActive stays false.
  const { gravityRef: gyroRef } = useDeviceMotion();

  // ── Mouse/touch source (desktop fallback) ─────────────────────────────────
  // useGravitySource tracks pointer position as NDC. isGyroActive flag allows
  // it to self-mute when the gyroscope is active (avoids conflicting inputs).
  const mouseRef = useGravitySource();

  // ── Per-frame gravity composition ─────────────────────────────────────────
  useFrame(() => {
    const gyro  = gyroRef.current;
    const mouse = mouseRef.current;

    // Gyroscope takes priority when it has live data from the sensor.
    const gyroActive = gyro.isActive;

    // Keep mouseRef's isGyroActive flag in sync so it can suppress itself
    // (useGravitySource checks this flag but currently doesn't act on it —
    // we enforce the priority here by choosing one source only).
    if (mouse.isGyroActive !== gyroActive) {
      mouse.isGyroActive = gyroActive;
    }

    if (gyroActive) {
      // ── Gyroscope mode (AC 4c) ─────────────────────────────────────────
      // gravity.x/y are already in NDC space [-1, 1] from useDeviceMotion.
      // NDC mapping:
      //   x = +1 → device tilted right  → blobs accelerate right (+X world)
      //   y = +1 → device tilted back   → blobs accelerate up    (+Y world)
      // Multiply by GYRO_SENSITIVITY (default 1.0) for configurable feel.
      gravityRef.current.x = gyro.gravity.x * GYRO_SENSITIVITY;
      gravityRef.current.y = gyro.gravity.y * GYRO_SENSITIVITY;
    } else if (mouse.isActive) {
      // ── Mouse/touch attractor mode (desktop / gyro unavailable) ─────────
      // Use the cursor NDC position directly as a directional gravity signal:
      //   cursor on the right side (ndcX > 0) → blobs drift right
      //   cursor at top (ndcY > 0)             → blobs drift up
      // This creates a gentle "blobs lean toward the cursor" effect that reads
      // naturally on desktop without needing a separate attractor calculation.
      gravityRef.current.x = mouse.attractorNdcX * MOUSE_GRAVITY_SENSITIVITY;
      gravityRef.current.y = mouse.attractorNdcY * MOUSE_GRAVITY_SENSITIVITY;
    } else {
      // ── No active input — let damping bring blobs to rest ─────────────────
      gravityRef.current.x = 0;
      gravityRef.current.y = 0;
    }
  });

  // GravityBridge renders nothing — it is a pure side-effect component
  return null;
}

// ─── BlobPhysicsScene ─────────────────────────────────────────────────────────

/**
 * BlobPhysicsScene — orchestrates the full multi-blob physics simulation.
 *
 * Responsibilities:
 *  • Owns the reactive blob array via useBlobPhysics
 *  • Mounts a GravityBridge that writes the active gravity source each frame
 *  • Passes the shared gravityRef to each PhysicsBlob
 *  • Handles click-to-split by wiring each blob's onSplit callback
 *
 * Must be rendered inside an R3F <Canvas> (uses useFrame internally).
 *
 * ### Gravity integration (AC 4c)
 * GravityBridge runs first in the frame loop (R3F processes useFrames in
 * mount order). By the time each PhysicsBlob's useFrame runs, gravityRef
 * already holds the frame-correct value from the sensor or mouse.
 */
export function BlobPhysicsScene() {
  const { blobs, splitBlob, gravityRef } = useBlobPhysics();

  return (
    <>
      {/* Gravity bridge runs first each frame, before blob physics */}
      <GravityBridge gravityRef={gravityRef} />

      {blobs.map((def) => (
        <PhysicsBlob
          key={def.id}
          def={def}
          onSplit={splitBlob}
          gravityRef={gravityRef}
        />
      ))}
    </>
  );
}

export default BlobPhysicsScene;
