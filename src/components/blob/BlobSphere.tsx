'use client';

import { useRef, useMemo, useCallback, useEffect } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import {
  deformationVertexShader,
  deformationFragmentShader,
} from './deformationShader';
import { useResponsiveCanvas } from '@/hooks/useResponsiveCanvas';

/**
 * Props for BlobSphere.
 */
export interface BlobSphereProps {
  /** Base radius of the sphere. Default: 1.5 */
  radius?: number;
  /** Horizontal subdivision segments (higher = smoother). Default: 64 */
  widthSegments?: number;
  /** Vertical subdivision segments (higher = smoother). Default: 64 */
  heightSegments?: number;
  /** How strongly the blob deforms near mouse. Default: 0.35 */
  deformStrength?: number;
  /** Speed of ripple waves emanating from mouse contact. Default: 4.0 */
  rippleSpeed?: number;
  /** How quickly ripples decay with distance. Default: 1.8 */
  rippleDecay?: number;
  /** Mouse influence smoothing factor (lower = more lag). Default: 0.08 */
  smoothing?: number;
  /** Blob base opacity (0–1). Default: 0.30 */
  opacity?: number;
  /** Fresnel edge glow power. Default: 2.8 */
  fresnelPower?: number;
  /** Fresnel edge glow intensity. Default: 1.4 */
  fresnelIntensity?: number;
  /** Primary blob colour [r,g,b] 0–1. Default: pale blue */
  colorA?: [number, number, number];
  /** Secondary blob colour [r,g,b] 0–1. Default: soft blue */
  colorB?: [number, number, number];
  /** Accent/iridescent colour [r,g,b] 0–1. Default: lavender */
  colorC?: [number, number, number];
  /** Position offset. Default: [0, 0, 0] */
  position?: [number, number, number];
}

/**
 * BlobSphere — Sub-AC 2a: SphereGeometry mesh with THREE.ShaderMaterial scaffold.
 *
 * Architecture
 * ─────────────
 * This component satisfies Sub-AC 2a by explicitly constructing the Three.js
 * primitives required for the blob rendering pipeline:
 *
 *   1. THREE.SphereGeometry — the base mesh geometry (widthSegments × heightSegments
 *      subdivisions for smooth per-vertex deformation coverage).
 *
 *   2. THREE.ShaderMaterial — constructed imperatively via useMemo with two
 *      shader slots:
 *        • vertexShader   — position deformation + normal perturbation + varyings
 *        • fragmentShader — Fresnel glass, chromatic aberration, iridescent colour
 *      Both slots are filled with the production deformation shaders from
 *      @/components/blob/deformationShader.
 *
 *   3. THREE.Mesh — bound via a ref on the R3F <mesh> element; the geometry and
 *      material are attached imperatively as props, making the Mesh explicit in
 *      the object graph rather than relying on R3F's JSX material auto-attach.
 *
 * Interaction pipeline
 * ─────────────────────
 * Mouse/touch events → raw NDC → smoothed world position → local-space transform
 * → shader uniforms (uMouseWorld, uMouse, uMouseDistToCenter) updated each frame.
 *
 * Designed to be composed inside BlobFollowGroup for cursor-following behaviour.
 * Position tracking operates in the mesh's LOCAL space so deformation ripples
 * remain accurate regardless of the parent group's world transform.
 */
export function BlobSphere({
  radius = 1.5,
  widthSegments = 64,
  heightSegments = 64,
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
}: BlobSphereProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const { camera } = useThree();
  const { resolution } = useResponsiveCanvas();

  // ---------------------------------------------------------------------------
  // Sub-AC 2a: THREE.SphereGeometry — base mesh geometry
  // ---------------------------------------------------------------------------
  //
  // SphereGeometry(radius, widthSegments, heightSegments) creates a UV sphere
  // with poles at ±Y. widthSegments × heightSegments gives the vertex density;
  // 64 × 64 yields ~4,096 vertices — enough for smooth per-vertex deformation
  // from the vertex shader without visible faceting.
  //
  // Memoized so the geometry object is created once and never reallocated on
  // re-render. The mesh ref always points to the same geometry buffer.
  const geometry = useMemo(
    () => new THREE.SphereGeometry(radius, widthSegments, heightSegments),
    [radius, widthSegments, heightSegments]
  );

  // ---------------------------------------------------------------------------
  // Sub-AC 2a: THREE.ShaderMaterial — vertex/fragment shader scaffold
  // ---------------------------------------------------------------------------
  //
  // The two shader slots (vertexShader, fragmentShader) form the core of the
  // scaffold. They are filled with the production deformation shaders which
  // provide organic noise-based displacement and glass-like Fresnel rendering.
  //
  // Uniforms are mutated in-place each frame (via useFrame below) — no React
  // state, no re-renders. The material object itself never changes after creation.
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        // ── Vertex shader slot ──────────────────────────────────────────────
        // Handles: position displacement (noise + mouse), normal perturbation,
        // ripple waves, velocity turbulence, varyings for the fragment stage.
        vertexShader: deformationVertexShader,

        // ── Fragment shader slot ────────────────────────────────────────────
        // Handles: Fresnel glass rendering, chromatic aberration, iridescent
        // colour shifts, procedural environment sampling, alpha blending.
        fragmentShader: deformationFragmentShader,

        // ── Uniforms ────────────────────────────────────────────────────────
        // All values start in their "idle" state (far-off-screen mouse,
        // default visual parameters). Updated in-place every frame via useFrame.
        uniforms: {
          // Animation time — drives noise evolution and ripple phase
          uTime:              { value: 0 },
          // Mouse world-space position in mesh LOCAL space (far off-screen initially)
          uMouseWorld:        { value: new THREE.Vector3(100, 100, 100) },
          // Normalised mouse speed [0, 1] — scales velocity turbulence
          uMouseVelocity:     { value: 0 },
          // Fade multiplier [0, 1] — reduces all mouse effects when cursor is idle
          uMouseInfluence:       { value: 1.0 },
          // Sub-AC 3b-iii-A: signed proximity displacement strength.
          // Positive → outward bulge (+norm); negative → inward dent (−norm).
          // Named uDeformStrength to match the vertex shader uniform declaration.
          uDeformStrength: { value: deformStrength },
          // Ripple propagation speed (waves/second)
          uRippleSpeed:          { value: rippleSpeed },
          // Exponential decay rate of ripples with distance
          uRippleDecay:          { value: rippleDecay },
          // Physical viewport resolution in pixels (for DPR-aware effects)
          uResolution:           { value: new THREE.Vector2(1920, 1080) },
          // Screen-space mouse NDC position [-1, 1] (Sub-AC 3a)
          uMouse:                { value: new THREE.Vector2(100, 100) },
          // Euclidean NDC distance: mouse → blob projected centre (Sub-AC 3a)
          uMouseDistToCenter:    { value: 100 },
          // Sub-AC 3b-i/ii: world-space falloff radius for mouseFalloffWeight()
          uFalloffRadius:        { value: 2.5 },
          // Colour palette
          uColorA:            { value: new THREE.Color(...colorA) },
          uColorB:            { value: new THREE.Color(...colorB) },
          uColorC:            { value: new THREE.Color(...colorC) },
          // Appearance
          uOpacity:           { value: opacity },
          uFresnelPower:      { value: fresnelPower },
          uFresnelIntensity:  { value: fresnelIntensity },
          // Soap-bubble iridescent sheen hue seed (AC 11a).
          // Default 0; override per-blob for unique rainbow hues.
          uIridescentHue:     { value: 0 },
          // Blob speed normalised to [0, 1] for velocity-driven hue animation (AC 11b).
          // BlobSphere has no physics velocity, so stays 0 → slow ambient rotation.
          uVelocitySpeed:     { value: 0 },
        },

        // ── Blending / depth ────────────────────────────────────────────────
        transparent: true,
        depthWrite: false,           // Translucent objects skip depth writes
        side: THREE.DoubleSide,      // Render both faces for glass-like interior
        blending: THREE.NormalBlending,
      }),
    // Intentional: material is created once and mutated in-place thereafter.
    // Props like deformStrength are written to uniforms in useFrame below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // ---------------------------------------------------------------------------
  // Mouse / touch tracking state
  // ---------------------------------------------------------------------------
  // All positions start far off-screen (100) so the blob initialises in its
  // relaxed ambient-only state. Refs avoid any React re-renders on movement.
  const mouseState = useRef({
    ndc:          new THREE.Vector2(100, 100),    // Raw cursor NDC
    world:        new THREE.Vector3(100, 100, 100), // Raycasted world position
    smoothWorld:  new THREE.Vector3(100, 100, 100), // Lerped world position
    localMouse:   new THREE.Vector3(100, 100, 100), // Mesh-local position
    smoothNdc:    new THREE.Vector2(100, 100),    // Lerped NDC (for uMouse)
    velocity:     0,                              // Smoothed cursor speed
    prevNdc:      new THREE.Vector2(100, 100),    // Previous frame NDC (velocity)
    lastMoveTime: 0,                              // performance.now() of last move
  });

  // Reusable Three.js objects — allocated once, mutated each frame (no GC)
  const raycaster     = useRef(new THREE.Raycaster());
  const plane         = useRef(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0));
  const intersectPt   = useRef(new THREE.Vector3());
  const inverseMat    = useRef(new THREE.Matrix4());
  const blobWorldPos  = useRef(new THREE.Vector3());

  // ---------------------------------------------------------------------------
  // Event handlers — record raw NDC; all smoothing happens in useFrame
  // ---------------------------------------------------------------------------

  const handleMouseMove = useCallback((event: MouseEvent) => {
    const ms = mouseState.current;
    ms.ndc.set(
      (event.clientX / window.innerWidth) * 2 - 1,
      -(event.clientY / window.innerHeight) * 2 + 1
    );
    ms.lastMoveTime = performance.now();
  }, []);

  const handleTouchStart = useCallback((event: TouchEvent) => {
    if (event.touches.length > 0) {
      const t = event.touches[0];
      const ms = mouseState.current;
      ms.ndc.set(
        (t.clientX / window.innerWidth) * 2 - 1,
        -(t.clientY / window.innerHeight) * 2 + 1
      );
      ms.lastMoveTime = performance.now();
    }
  }, []);

  const handleTouchMove = useCallback((event: TouchEvent) => {
    if (event.touches.length > 0) {
      const t = event.touches[0];
      const ms = mouseState.current;
      ms.ndc.set(
        (t.clientX / window.innerWidth) * 2 - 1,
        -(t.clientY / window.innerHeight) * 2 + 1
      );
      ms.lastMoveTime = performance.now();
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    // Send mouse far away so the blob relaxes back to ambient state
    mouseState.current.ndc.set(100, 100);
  }, []);

  useEffect(() => {
    window.addEventListener('mousemove',   handleMouseMove,  { passive: true });
    window.addEventListener('touchstart',  handleTouchStart, { passive: true });
    window.addEventListener('touchmove',   handleTouchMove,  { passive: true });
    window.addEventListener('touchend',    handleTouchEnd,   { passive: true });
    window.addEventListener('touchcancel', handleTouchEnd,   { passive: true });
    return () => {
      window.removeEventListener('mousemove',   handleMouseMove);
      window.removeEventListener('touchstart',  handleTouchStart);
      window.removeEventListener('touchmove',   handleTouchMove);
      window.removeEventListener('touchend',    handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [handleMouseMove, handleTouchStart, handleTouchMove, handleTouchEnd]);

  // ---------------------------------------------------------------------------
  // Per-frame update — mutates uniforms in-place (zero allocations)
  // ---------------------------------------------------------------------------
  useFrame((state) => {
    const ms          = mouseState.current;
    const mesh        = meshRef.current;
    const { uniforms } = material;

    // 1. Raycast cursor NDC → world-space plane at z=0
    raycaster.current.setFromCamera(ms.ndc, camera);
    const hit = raycaster.current.ray.intersectPlane(plane.current, intersectPt.current);
    if (hit) ms.world.copy(intersectPt.current);

    // 2. Smooth-lerp world position toward raw cursor
    ms.smoothWorld.lerp(ms.world, smoothing);

    // 3. Smooth-lerp NDC for screen-space uMouse uniform (stays in sync with 3D)
    ms.smoothNdc.x = THREE.MathUtils.lerp(ms.smoothNdc.x, ms.ndc.x, smoothing);
    ms.smoothNdc.y = THREE.MathUtils.lerp(ms.smoothNdc.y, ms.ndc.y, smoothing);

    // 4. Transform smoothed world position into mesh LOCAL space.
    //    Critical: shader vertex positions are in local space — the mouse must
    //    match so distance calculations are correct when the blob is offset.
    if (mesh) {
      mesh.updateWorldMatrix(true, false);
      inverseMat.current.copy(mesh.matrixWorld).invert();
      ms.localMouse.copy(ms.smoothWorld).applyMatrix4(inverseMat.current);
    } else {
      ms.localMouse.copy(ms.smoothWorld);
    }

    // 5. Project blob centre to NDC → compute screen-space distance to mouse.
    //    Drives uMouseDistToCenter → vMouseNDCProximity → ndcBloom in shader.
    if (mesh) {
      mesh.getWorldPosition(blobWorldPos.current);
      blobWorldPos.current.project(camera);
      const bx = blobWorldPos.current.x;
      const by = blobWorldPos.current.y;
      const mx = ms.smoothNdc.x;
      const my = ms.smoothNdc.y;
      uniforms.uMouseDistToCenter.value = Math.sqrt(
        (mx - bx) * (mx - bx) + (my - by) * (my - by)
      );
    }

    // 6. Velocity — scales turbulence intensity on fast cursor movement
    const dx          = ms.ndc.x - ms.prevNdc.x;
    const dy          = ms.ndc.y - ms.prevNdc.y;
    const rawVelocity = Math.sqrt(dx * dx + dy * dy);
    ms.velocity       = THREE.MathUtils.lerp(ms.velocity, rawVelocity, 0.1);
    ms.prevNdc.copy(ms.ndc);

    // 7. Mouse influence fade — gradually reduces deformation when cursor is idle
    const timeSinceMove  = performance.now() - ms.lastMoveTime;
    const isActive       = timeSinceMove < 3000; // 3s grace period before fade
    const fadeTarget     = isActive ? 1.0 : 0.0;
    uniforms.uMouseInfluence.value = THREE.MathUtils.lerp(
      uniforms.uMouseInfluence.value,
      fadeTarget,
      0.02
    );

    // 8. Slow ambient rotation — incommensurate frequencies create non-repeating motion
    if (mesh) {
      const t          = state.clock.elapsedTime;
      mesh.rotation.x  = Math.sin(t * 0.15) * 0.12 + Math.sin(t * 0.07) * 0.05;
      mesh.rotation.y  = Math.sin(t * 0.12) * 0.15 + Math.cos(t * 0.09) * 0.08;
      mesh.rotation.z  = Math.sin(t * 0.10) * 0.06 + Math.cos(t * 0.05) * 0.03;
    }

    // 9. Write all values into shader uniforms
    uniforms.uTime.value          = state.clock.elapsedTime;
    uniforms.uMouseWorld.value.copy(ms.localMouse); // LOCAL space!
    uniforms.uMouseVelocity.value = Math.min(ms.velocity * 10, 1.0);
    uniforms.uMouse.value.set(ms.smoothNdc.x, ms.smoothNdc.y);

    // Resolution from responsive canvas hook (stays correct after resize/DPR change)
    const res = resolution.current;
    if (res) {
      uniforms.uResolution.value.set(res.physicalWidth, res.physicalHeight);
    }

    // Dynamic prop updates — allow hot-reloading props without recreating material
    uniforms.uDeformStrength.value  = deformStrength;
    uniforms.uRippleSpeed.value     = rippleSpeed;
    uniforms.uRippleDecay.value     = rippleDecay;
    uniforms.uOpacity.value         = opacity;
    uniforms.uFresnelPower.value    = fresnelPower;
    uniforms.uFresnelIntensity.value = fresnelIntensity;
  });

  // ---------------------------------------------------------------------------
  // Sub-AC 2a: Mesh assembly — SphereGeometry + ShaderMaterial → THREE.Mesh
  // ---------------------------------------------------------------------------
  //
  // geometry and material are both explicit THREE.js instances created above.
  // Passing them as props on <mesh> is the R3F pattern for attaching imperative
  // objects to the R3F scene graph. The meshRef gives direct access to the
  // underlying THREE.Mesh for world-matrix operations in useFrame.
  return (
    <mesh
      ref={meshRef}
      geometry={geometry}
      material={material}
      position={position}
    />
  );
}

export default BlobSphere;
