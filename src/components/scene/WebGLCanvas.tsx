"use client";

import { Canvas } from "@react-three/fiber";
import { Suspense } from "react";
import * as THREE from "three";
import { BlobPhysicsScene } from "@/components/blob/BlobPhysicsScene";

/**
 * WebGLCanvas — Root Three.js scene infrastructure.
 *
 * Responsibilities:
 * - WebGLRenderer with alpha/transparency (transparent background)
 * - PerspectiveCamera with sensible defaults
 * - Scene container
 * - Responsive resize handling (handled automatically by R3F's Canvas)
 * - requestAnimationFrame render loop (handled automatically by R3F)
 *
 * Mouse tracking is handled internally by useMouseFollow hook (ref-based,
 * no React re-renders) rather than React state for optimal performance.
 */
export function WebGLCanvas() {
  return (
    <div className="fixed inset-0 w-full h-full" style={{ height: '100dvh', touchAction: 'none' }}>
      <Canvas
        // Camera: PerspectiveCamera with 45° FOV, positioned at z=4 for good blob framing
        camera={{
          fov: 45,
          near: 0.1,
          far: 100,
          position: [0, 0, 4],
        }}
        // Renderer config: alpha for transparent background, high DPR for crisp rendering
        gl={{
          alpha: true,
          antialias: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          outputColorSpace: THREE.SRGBColorSpace,
          powerPreference: "high-performance",
        }}
        // Transparent background — CSS handles the page background
        style={{ background: "transparent" }}
        // Limit pixel ratio for performance on high-DPI screens
        dpr={[1, 2]}
        // R3F automatically handles:
        // - Responsive resize via ResizeObserver
        // - requestAnimationFrame render loop
        // - WebGLRenderer creation and disposal
      >
        <Suspense fallback={null}>
          <SceneContents />
        </Suspense>
      </Canvas>
    </div>
  );
}

/**
 * SceneContents — Inner scene graph rendered within the Canvas context.
 *
 * This component has access to the R3F hooks (useFrame, useThree, etc.)
 * because it's rendered inside <Canvas>.
 *
 * Architecture:
 * - BlobPhysicsScene: Orchestrates bouncing blob physics (AC 4/5/6/8/9)
 *   - GravityBridge: gyro/mouse → gravityRef each frame (AC 4c)
 *   - PhysicsBlob: per-blob physics, deformation, click-to-split
 */
function SceneContents() {
  return (
    <>
      {/* Ambient: warm, bright base illumination for light aesthetic */}
      <ambientLight intensity={0.6} color="#f0f0f8" />

      {/* Key light — soft cool-white from upper-right, creates glass highlights */}
      <directionalLight
        position={[3, 4, 5]}
        intensity={0.8}
        color="#dce4f8"
      />

      {/* Fill light — warm from left-below for dimensional depth */}
      <directionalLight
        position={[-3, -1, 4]}
        intensity={0.35}
        color="#f0e8f4"
      />

      {/* Rim light — subtle backlight for glass edge definition */}
      <directionalLight
        position={[0, 2, -3]}
        intensity={0.25}
        color="#e0e8ff"
      />

      {/*
       * Physics-driven blob system (BlobPhysicsScene):
       * - GravityBridge (inside Scene) reads gyro or mouse → writes gravityRef
       * - Gyroscope directional gravity replaces mouse when sensor is active (AC 4c)
       * - Mouse cursor acts as directional gravity on desktop / no-gyro (AC 5)
       * - Each PhysicsBlob bounces off all 4 viewport edges (AC 8 / 9)
       * - Clicking a blob splits it into two children (AC 6)
       */}
      <BlobPhysicsScene />
    </>
  );
}
