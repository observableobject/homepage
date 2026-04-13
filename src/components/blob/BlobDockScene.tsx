'use client';

/**
 * BlobDockScene — Original WebGL blob for the dock overlay content shell.
 *
 * Colors are derived from the active palette accent so the blob matches the
 * fluid sim's color scheme.  Updates live when P is pressed.
 */

import { useRef, useMemo, useEffect, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame } from '@react-three/fiber';
import {
  deformationVertexShader,
  deformationFragmentShader,
} from './deformationShader';
import {
  getSectorAccent,
  subscribeSectorAccent,
} from '@/lib/sectorAccentStore';

// ─── Color helpers ────────────────────────────────────────────────────────────

function accentToBlob(r: number, g: number, b: number) {
  return {
    a: new THREE.Color(r * 0.20 + 0.78, g * 0.20 + 0.78, b * 0.20 + 0.78),
    b: new THREE.Color(r * 0.38 + 0.60, g * 0.38 + 0.60, b * 0.38 + 0.60),
    c: new THREE.Color(r * 0.58 + 0.40, g * 0.58 + 0.40, b * 0.58 + 0.40),
  };
}

// ─── Inner blob mesh ──────────────────────────────────────────────────────────

interface BlobMeshProps {
  accentR: number;
  accentG: number;
  accentB: number;
}

function StaticBlobMesh({ accentR, accentG, accentB }: BlobMeshProps) {
  const uniforms = useMemo(
    () => ({
      uTime:             { value: 0 },
      uMouseWorld:       { value: new THREE.Vector3(100, 100, 100) },
      uMouseVelocity:    { value: 0 },
      uMouseInfluence:   { value: 0 },
      uDeformStrength:   { value: 0.35 },
      uRippleSpeed:      { value: 4.0 },
      uRippleDecay:      { value: 1.8 },
      uResolution:       { value: new THREE.Vector2(1920, 1080) },
      uColorA:           { value: new THREE.Color() },
      uColorB:           { value: new THREE.Color() },
      uColorC:           { value: new THREE.Color() },
      uOpacity:          { value: 0.30 },
      uFresnelPower:     { value: 2.8 },
      uFresnelIntensity: { value: 1.4 },
    }),
    []
  );

  useEffect(() => {
    const { a, b, c } = accentToBlob(accentR, accentG, accentB);
    uniforms.uColorA.value.copy(a);
    uniforms.uColorB.value.copy(b);
    uniforms.uColorC.value.copy(c);
  }, [accentR, accentG, accentB, uniforms]);

  useFrame((state) => {
    uniforms.uTime.value = state.clock.elapsedTime;
  });

  return (
    <mesh>
      <icosahedronGeometry args={[1.5, 64]} />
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

// ─── Public component ─────────────────────────────────────────────────────────

export function BlobDockScene() {
  const [accent, setAccent] = useState(() => {
    const a = getSectorAccent();
    return { r: a.r, g: a.g, b: a.b };
  });

  useEffect(() => {
    return subscribeSectorAccent(({ accent: a }) => {
      setAccent({ r: a.r, g: a.g, b: a.b });
    });
  }, []);

  return (
    <Canvas
      camera={{ position: [0, 0, 5], fov: 45 }}
      gl={{ alpha: true, antialias: true, premultipliedAlpha: false }}
      style={{ background: 'transparent', width: '100%', height: '100%', display: 'block' }}
    >
      <StaticBlobMesh accentR={accent.r} accentG={accent.g} accentB={accent.b} />
    </Canvas>
  );
}
