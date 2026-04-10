'use client';

import { useRef, useMemo, useCallback, useEffect } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import {
  deformationVertexShader,
  deformationFragmentShader,
} from './deformationShader';
import { useResponsiveCanvas } from '@/hooks/useResponsiveCanvas';
import { useIsMobile } from '@/hooks/useIsMobile';

/**
 * Props for fine-tuning the blob deformation behavior.
 */
export interface BlobDeformationProps {
  /** Base radius of the blob sphere. Default: 1.5 */
  radius?: number;
  /** Polygon detail level (higher = smoother but more expensive). Default: 64 */
  detail?: number;
  /** How strongly the blob deforms near mouse. Default: 0.35 */
  deformStrength?: number;
  /** Speed of ripple waves emanating from mouse contact. Default: 4.0 */
  rippleSpeed?: number;
  /** How quickly ripples decay with distance. Default: 1.8 */
  rippleDecay?: number;
  /** Mouse influence smoothing factor (lower = smoother). Default: 0.08 */
  smoothing?: number;
  /** Blob base opacity (0-1). Default: 0.35 */
  opacity?: number;
  /** Fresnel edge glow power. Default: 2.5 */
  fresnelPower?: number;
  /** Fresnel edge glow intensity. Default: 1.2 */
  fresnelIntensity?: number;
  /** Primary blob color [r,g,b] 0-1. Default: pale blue */
  colorA?: [number, number, number];
  /** Secondary blob color [r,g,b] 0-1. Default: soft blue */
  colorB?: [number, number, number];
  /** Accent/iridescent color [r,g,b] 0-1. Default: lavender */
  colorC?: [number, number, number];
  /** Position offset. Default: [0, 0, 0] */
  position?: [number, number, number];
}

/**
 * BlobDeformation — the core interactive blob mesh with organic deformation.
 *
 * Renders a high-detail icosphere with custom GLSL shaders that create:
 * - Organic ambient motion via fractal Brownian motion (4-octave fBm)
 * - Mouse-proximity deformation: vertices bulge outward when mouse is near
 * - Concentric ripple waves that propagate from the mouse contact point
 * - Velocity-reactive turbulence (faster mouse = more chaotic surface)
 * - Secondary ripple layer at offset phase for visual complexity
 * - High-frequency surface detail noise near the mouse
 * - Fresnel-based translucent glass appearance with iridescent color shifts
 *
 * Designed to be composed inside BlobFollowGroup for position tracking.
 * The deformation operates in local space — it automatically accounts for
 * the parent group's world transform so ripples appear at the correct
 * surface location regardless of where the blob has drifted.
 *
 * This component must be placed inside an R3F <Canvas>.
 */
export function BlobDeformation({
  radius = 1.5,
  detail = 64,
  deformStrength = 0.35,
  rippleSpeed = 4.0,
  rippleDecay = 1.8,
  smoothing = 0.08,
  opacity = 0.30,
  fresnelPower = 2.8,
  fresnelIntensity = 1.4,
  colorA = [0.82, 0.86, 0.94],
  colorB = [0.75, 0.80, 0.90],
  colorC = [0.88, 0.82, 0.93],
  position = [0, 0, 0],
}: BlobDeformationProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const { camera } = useThree();

  // AC 3: On mobile (< 768 px) blobs render at 50% of their desktop radius.
  // useIsMobile is reactive — updates on orientation change without a page reload.
  const isMobile = useIsMobile(768);
  const effectiveRadius = isMobile ? radius * 0.5 : radius;

  // Responsive canvas handling — ensures renderer, camera aspect, and
  // resolution uniforms stay in sync with viewport changes (resize,
  // DPR change, orientation change, iOS address bar)
  const { resolution } = useResponsiveCanvas();

  // Mouse tracking state — all positions start far away so the blob
  // begins in its relaxed ambient-only state
  const mouseState = useRef({
    ndc: new THREE.Vector2(100, 100),
    world: new THREE.Vector3(100, 100, 100),
    smoothWorld: new THREE.Vector3(100, 100, 100),
    localMouse: new THREE.Vector3(100, 100, 100),
    velocity: 0,
    prevNdc: new THREE.Vector2(100, 100),
    lastMoveTime: 0,
  });

  const raycaster = useRef(new THREE.Raycaster());
  const plane = useRef(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0));
  const intersectPoint = useRef(new THREE.Vector3());
  const inverseMatrix = useRef(new THREE.Matrix4());

  // Create shader uniforms (memoized — mutated in-place each frame)
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uMouseWorld: { value: new THREE.Vector3(100, 100, 100) },
      uMouseVelocity: { value: 0 },
      uMouseInfluence: { value: 1.0 },
      uDeformStrength: { value: deformStrength },
      uRippleSpeed: { value: rippleSpeed },
      uRippleDecay: { value: rippleDecay },
      uResolution: { value: new THREE.Vector2(1920, 1080) }, // Updated each frame from useResponsiveCanvas
      uColorA: { value: new THREE.Color(...colorA) },
      uColorB: { value: new THREE.Color(...colorB) },
      uColorC: { value: new THREE.Color(...colorC) },
      uOpacity: { value: opacity },
      uFresnelPower: { value: fresnelPower },
      uFresnelIntensity: { value: fresnelIntensity },
      // Soap-bubble iridescent sheen hue seed (AC 11a).
      // Default 0 gives a consistent starting hue; per-blob variation is the
      // responsibility of the parent (e.g. BlobPhysicsController / BlobPhysicsScene).
      uIridescentHue: { value: 0 },
      // Blob speed normalised to [0, 1] for velocity-driven hue animation (AC 11b).
      // BlobDeformation has no physics velocity, so stays 0 → slow ambient rotation.
      uVelocitySpeed: { value: 0 },
    }),
    // Uniforms are created once and mutated in useFrame — intentional
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // --- Mouse/touch event handlers ---
  // These just record raw NDC positions; all smoothing happens in useFrame
  const handleMouseMove = useCallback((event: MouseEvent) => {
    const ms = mouseState.current;
    ms.ndc.set(
      (event.clientX / window.innerWidth) * 2 - 1,
      -(event.clientY / window.innerHeight) * 2 + 1
    );
    ms.lastMoveTime = performance.now();
  }, []);

  // Handle touch start — immediately register initial touch position
  // so blob deformation responds on first contact, not just on movement
  const handleTouchStart = useCallback((event: TouchEvent) => {
    if (event.touches.length > 0) {
      const touch = event.touches[0];
      const ms = mouseState.current;
      ms.ndc.set(
        (touch.clientX / window.innerWidth) * 2 - 1,
        -(touch.clientY / window.innerHeight) * 2 + 1
      );
      ms.lastMoveTime = performance.now();
    }
  }, []);

  const handleTouchMove = useCallback((event: TouchEvent) => {
    if (event.touches.length > 0) {
      const touch = event.touches[0];
      const ms = mouseState.current;
      ms.ndc.set(
        (touch.clientX / window.innerWidth) * 2 - 1,
        -(touch.clientY / window.innerHeight) * 2 + 1
      );
      ms.lastMoveTime = performance.now();
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    // Move mouse "away" so the blob gradually relaxes back to ambient state
    mouseState.current.ndc.set(100, 100);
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

  // --- Per-frame update ---
  useFrame((state) => {
    const ms = mouseState.current;
    const mesh = meshRef.current;

    // 1. Raycast NDC → world-space plane at z=0
    raycaster.current.setFromCamera(ms.ndc, camera);
    const hit = raycaster.current.ray.intersectPlane(
      plane.current,
      intersectPoint.current
    );
    if (hit) {
      ms.world.copy(intersectPoint.current);
    }

    // 2. Smooth interpolation — key for organic, "living" feel
    //    Lower smoothing = more gentle lag = more organic
    ms.smoothWorld.lerp(ms.world, smoothing);

    // 3. Transform world-space mouse into mesh's LOCAL space
    //    This is critical: when BlobFollowGroup moves the parent group,
    //    the shader's vertex positions are in local space, so the mouse
    //    coordinate must also be in local space for distance calculations
    //    to be correct. Without this, the ripple origin would drift.
    if (mesh) {
      mesh.updateWorldMatrix(true, false);
      inverseMatrix.current.copy(mesh.matrixWorld).invert();
      ms.localMouse.copy(ms.smoothWorld).applyMatrix4(inverseMatrix.current);
    } else {
      ms.localMouse.copy(ms.smoothWorld);
    }

    // 4. Calculate velocity (scales turbulence intensity)
    const dx = ms.ndc.x - ms.prevNdc.x;
    const dy = ms.ndc.y - ms.prevNdc.y;
    const rawVelocity = Math.sqrt(dx * dx + dy * dy);
    ms.velocity = THREE.MathUtils.lerp(ms.velocity, rawVelocity, 0.1);
    ms.prevNdc.copy(ms.ndc);

    // 5. Mouse influence fade — gradually reduces deformation when
    //    mouse stops moving or leaves the viewport
    const timeSinceMove = performance.now() - ms.lastMoveTime;
    const isActive = timeSinceMove < 3000; // 3s grace period
    const fadeTarget = isActive ? 1.0 : 0.0;
    uniforms.uMouseInfluence.value = THREE.MathUtils.lerp(
      uniforms.uMouseInfluence.value,
      fadeTarget,
      0.02
    );

    // 6. Slow ambient rotation — multi-axis for organic tumbling feel
    //    Uses incommensurate frequencies so the rotation never exactly repeats,
    //    creating a sense of living, breathing movement from page load.
    if (mesh) {
      const t = state.clock.elapsedTime;
      mesh.rotation.x = Math.sin(t * 0.15) * 0.12 + Math.sin(t * 0.07) * 0.05;
      mesh.rotation.y = Math.sin(t * 0.12) * 0.15 + Math.cos(t * 0.09) * 0.08;
      mesh.rotation.z = Math.sin(t * 0.10) * 0.06 + Math.cos(t * 0.05) * 0.03;
    }

    // 7. Push values into shader uniforms
    uniforms.uTime.value = state.clock.elapsedTime;
    uniforms.uMouseWorld.value.copy(ms.localMouse); // LOCAL space!
    uniforms.uMouseVelocity.value = Math.min(ms.velocity * 10, 1.0);

    // Update resolution uniform from responsive canvas state
    // This ensures shaders have correct physical pixel dimensions
    // after viewport resize, DPR change, or orientation switch
    const res = resolution.current;
    if (res) {
      uniforms.uResolution.value.set(res.physicalWidth, res.physicalHeight);
    }

    // Dynamic parameter updates (allows hot-reloading props)
    uniforms.uDeformStrength.value = deformStrength;
    uniforms.uRippleSpeed.value = rippleSpeed;
    uniforms.uRippleDecay.value = rippleDecay;
    uniforms.uOpacity.value = opacity;
    uniforms.uFresnelPower.value = fresnelPower;
    uniforms.uFresnelIntensity.value = fresnelIntensity;
  });

  return (
    <mesh ref={meshRef} position={position}>
      <icosahedronGeometry args={[effectiveRadius, detail]} />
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
  );
}

export default BlobDeformation;
