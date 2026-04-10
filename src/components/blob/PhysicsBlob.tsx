'use client';

import { useRef, useMemo, useCallback, useEffect, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree, ThreeEvent } from '@react-three/fiber';
import {
  deformationVertexShader,
  deformationFragmentShader,
} from './deformationShader';
import type { BlobDef, SplitResult } from '@/hooks/useBlobPhysics';
import { useIsMobile } from '@/hooks/useIsMobile';

// ─── Physics constants (AC 4c: tuned for natural feel) ───────────────────────
//
// GRAVITY_SCALE
//   World-space acceleration (units/s²) per unit of normalised gravity input.
//   gravityRef values are in [-1, 1] (NDC-like from gyro/mouse), so:
//     full tilt / cursor-edge (1.0) → GRAVITY_SCALE units/s²
//   5.5 gives responsive-but-gradual acceleration; blobs build speed naturally
//   and bounce satisfyingly rather than pinning immediately to walls.
//   (Was 8.0 — reduced because blobs hit edges too fast on mobile gyro.)
//
// DAMPING
//   Fraction of velocity RETAINED per frame (frame-rate independent via pow).
//   Formula: dampFactor = pow(DAMPING, dt × 60)
//   At 60fps: ~DAMPING per frame; per second: DAMPING^60.
//     0.985 → ~0.41/sec — original, 59% lost/sec, felt over-damped
//     0.992 → ~0.62/sec — current,  38% lost/sec, blobs glide & settle nicely
//   Blobs remain energised after bounces but converge to rest within ~3s of
//   removing all gravity input. Feels alive without oscillating forever.

/** World-space acceleration (units/s²) per unit of normalised gravity. */
const GRAVITY_SCALE = 5.5;

/** Per-frame velocity retention factor — frame-rate independent. */
const DAMPING = 0.992;

/**
 * Fraction of velocity retained on wall bounce.
 * 0.78 = 22% energy lost per bounce — satisfying multi-bounce trajectories
 * without indefinite ping-pong. Lower values feel more like clay; higher
 * values approach a rubber ball. 0.78 threads the needle nicely.
 */
const ELASTICITY = 0.78;

/** Visual feedback duration on blocked-click (ms). */
const FEEDBACK_DURATION = 350;

/** Shake effect: amplitude in world units, frequency in Hz, total duration ms. */
const SHAKE_AMPLITUDE = 0.18;
const SHAKE_FREQ      = 22;   // oscillations per second
const SHAKE_DURATION  = 350;  // ms — matches FEEDBACK_DURATION

// ─── Types ───────────────────────────────────────────────────────────────────

export interface PhysicsBlobProps {
  /** Immutable blob definition (id, initial position/velocity, radius). */
  def: BlobDef;
  /**
   * Called when user clicks this blob.
   * Returns whether the split succeeded or was blocked.
   */
  onSplit: (
    id: number,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    radius: number
  ) => SplitResult;
  /**
   * Shared gravity vector [gx, gy] — written each frame by the
   * mouse/gyroscope gravity hook, read here to accelerate each blob.
   */
  gravityRef: React.MutableRefObject<{ x: number; y: number }>;
}

// ─── Component ───────────────────────────────────────────────────────────────

/**
 * PhysicsBlob — a single viewport-bouncing blob with:
 *   • Elastic bounce off all 4 viewport edges
 *   • Gravity attraction from mouse cursor or device gyroscope
 *   • Click-to-split: spawns 2 children at 50 % radius
 *   • Visual flash feedback when split is blocked (max count or min size)
 *   • Full organic deformation shader from deformationShader.ts
 *
 * Physics state lives entirely in refs — zero React re-renders per frame.
 * Only blob-array mutations (splits) trigger a re-render of the parent scene.
 */
export function PhysicsBlob({ def, onSplit, gravityRef }: PhysicsBlobProps) {
  const meshRef   = useRef<THREE.Mesh>(null);
  const groupRef  = useRef<THREE.Group>(null);
  const { camera } = useThree();

  // AC 3: On mobile (< 768 px) blobs render at 50% of their desktop radius.
  // Physics bounds use def.radius (full size); only the visual geometry scales.
  const isMobile = useIsMobile(768);
  const visualRadius = isMobile ? def.radius * 0.5 : def.radius;

  // ── Physics state (refs — never cause re-renders) ─────────────────────────
  const posRef = useRef(new THREE.Vector3(...def.initialPosition));
  const velRef = useRef(new THREE.Vector3(...def.initialVelocity));

  // ── Visual feedback: flash + shake state ─────────────────────────────────
  // When a split is blocked (at_max or too_small), we:
  //   1. Flash: briefly boost opacity/fresnel for FEEDBACK_DURATION ms.
  //   2. Shake: oscillate group x-position for SHAKE_DURATION ms (ref-only,
  //      no React re-render required — purely driven by useFrame).
  const [flashActive, setFlashActive] = useState(false);
  const flashTimerRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** performance.now() timestamp when shake started; 0 means inactive. */
  const shakeStartRef  = useRef(0);

  const triggerFlash = useCallback(() => {
    // Flash (React state — drives shader uniform changes)
    setFlashActive(true);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => {
      setFlashActive(false);
    }, FEEDBACK_DURATION);

    // Shake (ref only — zero re-renders, handled in useFrame)
    shakeStartRef.current = performance.now();
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  // ── Shader material ────────────────────────────────────────────────────────
  //
  // uIridescentHue — soap-bubble sheen hue seed (AC 11a).
  // Golden angle (≈ 2.399963 rad ≈ 137.5°) distributes blob hues maximally
  // around the spectrum so each blob looks visually distinct.
  const iridescentHue = (def.id * 2.399963) % (Math.PI * 2);

  const uniforms = useMemo(
    () => ({
      uTime:              { value: 0 },
      uMouseWorld:        { value: new THREE.Vector3(100, 100, 100) },
      uMouseVelocity:     { value: 0 },
      uMouseInfluence:    { value: 1.0 },
      uDeformStrength:    { value: 0.35 },
      uRippleSpeed:       { value: 4.0 },
      uRippleDecay:       { value: 1.8 },
      uResolution:        { value: new THREE.Vector2(1920, 1080) },
      uColorA:            { value: new THREE.Color(0.82, 0.86, 0.94) },
      uColorB:            { value: new THREE.Color(0.75, 0.80, 0.90) },
      uColorC:            { value: new THREE.Color(0.88, 0.82, 0.93) },
      uOpacity:           { value: 0.30 },
      uFresnelPower:      { value: 2.8 },
      uFresnelIntensity:  { value: 1.4 },
      // Soap-bubble iridescent sheen hue seed (AC 11a)
      uIridescentHue:     { value: iridescentHue },
      // Velocity-driven hue animation speed (AC 11b) — normalised [0, 1]
      uVelocitySpeed:     { value: 0 },
      // Parallax sheen rotation (AC 11c) — angle from blob NDC pos + gravity dir
      uSheenAngle:        { value: 0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // ── Mouse tracking for shader deformation ─────────────────────────────────
  const mouseNDC      = useRef(new THREE.Vector2(100, 100));
  const mouseWorld    = useRef(new THREE.Vector3(100, 100, 100));
  const smoothWorld   = useRef(new THREE.Vector3(100, 100, 100));
  const localMouse    = useRef(new THREE.Vector3(100, 100, 100));
  const prevNDC       = useRef(new THREE.Vector2(100, 100));
  const mouseVel      = useRef(0);
  const mouseInfluence= useRef(1.0);
  const lastMoveTime  = useRef(0);

  const raycaster   = useRef(new THREE.Raycaster());
  const plane       = useRef(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0));
  const hitPoint    = useRef(new THREE.Vector3());
  const invMat      = useRef(new THREE.Matrix4());

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      mouseNDC.current.set(
        (e.clientX / window.innerWidth) * 2 - 1,
        -(e.clientY / window.innerHeight) * 2 + 1
      );
      lastMoveTime.current = performance.now();
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const t = e.touches[0];
        mouseNDC.current.set(
          (t.clientX / window.innerWidth) * 2 - 1,
          -(t.clientY / window.innerHeight) * 2 + 1
        );
        lastMoveTime.current = performance.now();
      }
    };
    const onTouchEnd = () => mouseNDC.current.set(100, 100);

    window.addEventListener('mousemove',   onMouseMove,  { passive: true });
    window.addEventListener('touchmove',   onTouchMove,  { passive: true });
    window.addEventListener('touchend',    onTouchEnd,   { passive: true });
    window.addEventListener('touchcancel', onTouchEnd,   { passive: true });
    return () => {
      window.removeEventListener('mousemove',   onMouseMove);
      window.removeEventListener('touchmove',   onTouchMove);
      window.removeEventListener('touchend',    onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
    };
  }, []);

  // ── Per-frame update ───────────────────────────────────────────────────────
  useFrame((state, delta) => {
    const dt     = Math.min(delta, 0.05); // Cap to prevent tunneling on lag spikes
    const group  = groupRef.current;
    const mesh   = meshRef.current;
    const { viewport } = state;

    // ── 1. Physics: gravity (AC 10: edge wins — cancel gravity into touched walls)
    //
    // AC 10 requires blobs to *oscillate* near a pulled edge rather than pin.
    // Without this, gravity accumulates toward the wall every frame, overcoming
    // the reflected velocity immediately after a bounce → rapid wall-vibration.
    //
    // Fix: detect which walls the blob is currently touching, then zero out the
    // gravity component that would push it further into that wall.  The edge
    // constraint (step 4) is still applied last, so it always wins — but by
    // not letting gravity keep shoving the blob into the wall, the reflected
    // velocity from the bounce is free to carry it away, producing oscillation.
    //
    // Wall-contact tolerance (WALL_TOL): a small positive slack so that a blob
    // sitting *just* inside the boundary (due to float imprecision) is still
    // recognised as "at the wall" and its gravity correctly suppressed.
    const r     = def.radius;
    const halfW = viewport.width  / 2;
    const halfH = viewport.height / 2;

    // Degenerate-safe bounds: if blob radius >= half-viewport, clamp to 0
    // (keeps blob centred rather than oscillating between two negative positions).
    const boundX = Math.max(halfW - r, 0);
    const boundY = Math.max(halfH - r, 0);

    // Wall-contact tolerance: small slack so a blob sitting just inside the
    // boundary due to float imprecision is still recognised as "at the wall".
    const WALL_TOL = 0.002;

    const atRight  = posRef.current.x >= boundX - WALL_TOL;
    const atLeft   = posRef.current.x <= -boundX + WALL_TOL;
    const atTop    = posRef.current.y >= boundY - WALL_TOL;
    const atBottom = posRef.current.y <= -boundY + WALL_TOL;

    const g = gravityRef.current;
    const rawGx = g.x * GRAVITY_SCALE * dt;
    const rawGy = g.y * GRAVITY_SCALE * dt;

    // Suppress gravity pushing INTO a wall already being touched (edge wins)
    const effGx = (atRight && rawGx > 0) || (atLeft  && rawGx < 0) ? 0 : rawGx;
    const effGy = (atTop   && rawGy > 0) || (atBottom && rawGy < 0) ? 0 : rawGy;

    velRef.current.x += effGx;
    velRef.current.y += effGy;

    // ── 2. Physics: damping ──────────────────────────────────────────────────
    const dampFrame = Math.pow(DAMPING, dt * 60);
    velRef.current.x *= dampFrame;
    velRef.current.y *= dampFrame;

    // ── 3. Physics: integrate position ──────────────────────────────────────
    posRef.current.x += velRef.current.x * dt;
    posRef.current.y += velRef.current.y * dt;

    // ── 4. Physics: elastic bounce off viewport edges ────────────────────────
    // Edge bounce takes priority — blob cannot escape the viewport.
    // MIN_BOUNCE_SPEED ensures a blob always bounces away with enough velocity
    // to produce a visible oscillation even after heavy damping (AC 10).
    const MIN_BOUNCE_SPEED = 0.8; // world units/s minimum outbound speed

    // ── Elastic bounce off all 4 viewport edges (AC 9) ───────────────────────
    //
    // Uses else-if per axis so opposing walls can never both trigger in the
    // same frame (which would happen with separate if-if when r > halfW/halfH).
    // boundX/boundY are already clamped to ≥ 0, so the blob stays at centre
    // if it's somehow larger than the viewport.
    //
    // MIN_BOUNCE_SPEED guarantees a visible outbound oscillation even after
    // heavy damping (supports AC 10 oscillation near the pulled edge).
    if (posRef.current.x > boundX) {
      posRef.current.x = boundX;
      // Reflect leftward: ensure x-velocity is negative (into the scene)
      velRef.current.x = -Math.max(Math.abs(velRef.current.x), MIN_BOUNCE_SPEED) * ELASTICITY;
    } else if (posRef.current.x < -boundX) {
      posRef.current.x = -boundX;
      // Reflect rightward: ensure x-velocity is positive
      velRef.current.x =  Math.max(Math.abs(velRef.current.x), MIN_BOUNCE_SPEED) * ELASTICITY;
    }

    if (posRef.current.y > boundY) {
      posRef.current.y = boundY;
      // Reflect downward: ensure y-velocity is negative (Three.js y-up, so down = −y)
      velRef.current.y = -Math.max(Math.abs(velRef.current.y), MIN_BOUNCE_SPEED) * ELASTICITY;
    } else if (posRef.current.y < -boundY) {
      posRef.current.y = -boundY;
      // Reflect upward: ensure y-velocity is positive
      velRef.current.y =  Math.max(Math.abs(velRef.current.y), MIN_BOUNCE_SPEED) * ELASTICITY;
    }

    // ── 5. Apply position to group ───────────────────────────────────────────
    if (group) {
      group.position.copy(posRef.current);

      // Shake overlay — pure ref, no React state, zero allocations.
      // Adds a decaying sinusoidal x-offset when a blocked-click was received.
      const shakeStart = shakeStartRef.current;
      if (shakeStart > 0) {
        const elapsed = performance.now() - shakeStart;
        if (elapsed < SHAKE_DURATION) {
          // Linear decay envelope: full amplitude at t=0, zero at SHAKE_DURATION
          const envelope = 1 - elapsed / SHAKE_DURATION;
          const shakeX   = Math.sin((elapsed / 1000) * SHAKE_FREQ * Math.PI * 2) *
                           SHAKE_AMPLITUDE * envelope;
          group.position.x += shakeX;
        } else {
          // Shake finished — clear so we don't run this branch every frame
          shakeStartRef.current = 0;
        }
      }
    }

    // ── 6. Ambient mesh rotation ─────────────────────────────────────────────
    if (mesh) {
      const t = state.clock.elapsedTime;
      mesh.rotation.x = Math.sin(t * 0.15) * 0.12 + Math.sin(t * 0.07) * 0.05;
      mesh.rotation.y = Math.sin(t * 0.12) * 0.15 + Math.cos(t * 0.09) * 0.08;
      mesh.rotation.z = Math.sin(t * 0.10) * 0.06 + Math.cos(t * 0.05) * 0.03;
    }

    // ── 7. Mouse → local space for deformation shader ────────────────────────
    raycaster.current.setFromCamera(mouseNDC.current, camera);
    const hit = raycaster.current.ray.intersectPlane(plane.current, hitPoint.current);
    if (hit) mouseWorld.current.copy(hitPoint.current);
    smoothWorld.current.lerp(mouseWorld.current, 0.08);

    if (mesh) {
      mesh.updateWorldMatrix(true, false);
      invMat.current.copy(mesh.matrixWorld).invert();
      localMouse.current.copy(smoothWorld.current).applyMatrix4(invMat.current);
    }

    // ── 8. Mouse velocity for turbulence ─────────────────────────────────────
    const dx = mouseNDC.current.x - prevNDC.current.x;
    const dy = mouseNDC.current.y - prevNDC.current.y;
    const spd = Math.sqrt(dx * dx + dy * dy);
    mouseVel.current = THREE.MathUtils.lerp(mouseVel.current, spd, 0.1);
    prevNDC.current.copy(mouseNDC.current);

    // ── 9. Mouse influence fade ───────────────────────────────────────────────
    const timeSinceMove = performance.now() - lastMoveTime.current;
    const fadeTarget    = timeSinceMove < 3000 ? 1.0 : 0.0;
    mouseInfluence.current = THREE.MathUtils.lerp(
      mouseInfluence.current,
      fadeTarget,
      0.02
    );

    // ── 10. Update shader uniforms ────────────────────────────────────────────
    uniforms.uTime.value           = state.clock.elapsedTime;
    uniforms.uMouseWorld.value.copy(localMouse.current);
    uniforms.uMouseVelocity.value  = Math.min(mouseVel.current * 10, 1.0);
    uniforms.uMouseInfluence.value = mouseInfluence.current;
    uniforms.uResolution.value.set(
      window.innerWidth  * (window.devicePixelRatio || 1),
      window.innerHeight * (window.devicePixelRatio || 1)
    );

    // Boost opacity when flash feedback is active (blocked-click visual)
    uniforms.uOpacity.value = flashActive ? 0.65 : 0.30;
    uniforms.uFresnelIntensity.value = flashActive ? 2.5 : 1.4;

    // ── AC 11b: velocity-driven iridescent hue speed ─────────────────────────
    // Compute blob speed and normalise to [0, 1].
    // Reference max speed: ELASTICITY (0.78) * GRAVITY_SCALE (5.5) drives blobs
    // to ~8–10 world units/s at peak; we use 12 as a generous ceiling so the
    // normalised value stays well below 1 during typical motion but hits 1 only
    // during dramatic fast movement — giving a full rainbow sweep at high speed.
    const blobSpeed = velRef.current.length();
    uniforms.uVelocitySpeed.value = Math.min(blobSpeed / 12, 1.0);

    // ── AC 11c: parallax sheen rotation from screen position + gravity dir ────
    //
    // Two contributions are blended to produce the final sheen angle:
    //
    //  1. posAngle (weight 0.35): direction from viewport centre to blob's current
    //     NDC position.  As the blob drifts across the screen the highlight band
    //     slowly rotates, simulating how a soap-bubble's rainbow shifts as you
    //     change your viewing position relative to it.
    //
    //  2. gravDir  (weight 0.65): atan2 of the current gravity/gyroscope vector.
    //     On mobile this tracks device tilt (DeviceMotion); on desktop it follows
    //     the mouse.  Heavier weight than position so tilting/moving the mouse
    //     produces a strong, immediately visible sheen rotation — matching the
    //     "viewing angle changes" feel described in the spec.
    //
    // Combined, the angle changes whenever:
    //   • the blob bounces to a new area of the screen (position component), or
    //   • the user tilts their phone / moves the mouse (gravity component).
    const px = boundX > 0 ? posRef.current.x / boundX : 0; // NDC-like [-1, 1]
    const py = boundY > 0 ? posRef.current.y / boundY : 0;
    const posAngle = Math.atan2(py, px);                     // blob's screen angle

    const gx = gravityRef.current.x;
    const gy = gravityRef.current.y;
    // atan2(0,0) is 0 — safe when there is no gravity input
    const gravDir = Math.atan2(gy, gx);

    uniforms.uSheenAngle.value = posAngle * 0.35 + gravDir * 0.65;
  });

  // ── Click handler ─────────────────────────────────────────────────────────
  const handleClick = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation(); // Prevent multiple blobs responding to same click

      const result = onSplit(
        def.id,
        posRef.current.clone(),
        velRef.current.clone(),
        def.radius
      );

      // Trigger flash feedback when split is blocked
      if (result === 'at_max' || result === 'too_small') {
        triggerFlash();
      }
    },
    [def.id, def.radius, onSplit, triggerFlash]
  );

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <group ref={groupRef}>
      <mesh
        ref={meshRef}
        onClick={handleClick}
      >
        <icosahedronGeometry args={[visualRadius, 32]} />
        <shaderMaterial
          vertexShader={deformationVertexShader}
          fragmentShader={deformationFragmentShader}
          uniforms={uniforms}
          transparent
          depthWrite={false}
          side={THREE.DoubleSide}
          blending={THREE.NormalBlending}
        />
      </mesh>
    </group>
  );
}

export default PhysicsBlob;
