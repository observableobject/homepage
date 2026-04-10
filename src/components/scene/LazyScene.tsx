'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState, memo } from 'react';
import { checkWebGLSupport } from '@/lib/performance';

/**
 * LazyScene — Performance-optimized wrapper for the WebGL canvas.
 *
 * Strategy for < 3s First Contentful Paint:
 * 1. The page renders immediately with CSS background + email icon (FCP)
 * 2. Three.js + R3F are loaded asynchronously via dynamic import
 * 3. A subtle CSS-only loading placeholder prevents layout shift
 * 4. The blob fades in smoothly once WebGL is ready
 * 5. WebGL capability check — graceful fallback if GPU not available
 *
 * Three.js + React Three Fiber + Drei = ~300-600KB of JS.
 * Loading this synchronously blocks FCP entirely. Dynamic import
 * ensures the browser paints the CSS background and email icon first,
 * then hydrates the 3D scene in the background.
 */

// Dynamic import — splits the simulation into a separate chunk loaded after FCP
const GrayScottScene = dynamic(
  () =>
    import('@/components/gray-scott/GrayScottScene').then((mod) => ({
      default: mod.GrayScottScene,
    })),
  {
    ssr: false, // WebGL requires browser APIs — skip server rendering
    loading: () => <ScenePlaceholder />,
  }
);

/**
 * CSS-only loading placeholder — renders instantly, no JS required.
 * Creates a subtle, ethereal glow that matches the eventual blob position,
 * so the transition from placeholder → blob feels natural.
 */
function ScenePlaceholder() {
  return (
    <div
      className="fixed inset-0 w-full h-full"
      aria-hidden="true"
      style={{
        background: 'transparent',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        style={{
          width: 'clamp(200px, 30vw, 350px)',
          height: 'clamp(200px, 30vw, 350px)',
          borderRadius: '50%',
          background:
            'radial-gradient(ellipse at center, rgba(200, 210, 235, 0.15) 0%, rgba(200, 210, 235, 0.05) 40%, transparent 70%)',
          filter: 'blur(40px)',
          animation: 'placeholderPulse 3s ease-in-out infinite',
        }}
      />
      <style>{`
        @keyframes placeholderPulse {
          0%, 100% { opacity: 0.4; transform: scale(0.95); }
          50% { opacity: 0.7; transform: scale(1.05); }
        }
      `}</style>
    </div>
  );
}

/**
 * LazyScene — the public component to use in page.tsx.
 *
 * Delays WebGL initialization slightly to ensure FCP happens first,
 * then loads the scene with a smooth fade-in.
 */
function LazySceneInner() {
  const [shouldLoad, setShouldLoad] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [webglAvailable, setWebglAvailable] = useState(true);

  useEffect(() => {
    // Check WebGL support before loading heavy Three.js bundle
    const { supported, performant } = checkWebGLSupport();
    if (!supported || !performant) {
      setWebglAvailable(false);
      return;
    }

    // Use requestIdleCallback (or setTimeout fallback) to defer WebGL loading
    // until after the browser has finished initial paint and is idle.
    // This ensures FCP happens with just CSS + email icon.
    if ('requestIdleCallback' in window) {
      const id = requestIdleCallback(
        () => setShouldLoad(true),
        { timeout: 200 } // Don't wait more than 200ms
      );
      return () => cancelIdleCallback(id);
    } else {
      // Fallback for Safari (which lacks requestIdleCallback)
      const timer = setTimeout(() => setShouldLoad(true), 50);
      return () => clearTimeout(timer);
    }
  }, []);

  // Fade in the canvas once it's loaded
  useEffect(() => {
    if (shouldLoad) {
      // Small delay to let the Canvas initialize before fading in
      const timer = requestAnimationFrame(() => {
        requestAnimationFrame(() => setIsReady(true));
      });
      return () => cancelAnimationFrame(timer);
    }
  }, [shouldLoad]);

  // Graceful fallback: if WebGL isn't available, show the static placeholder
  // The page still looks ethereal with the CSS radial gradients from globals.css
  if (!webglAvailable) {
    return <ScenePlaceholder />;
  }

  if (!shouldLoad) {
    return <ScenePlaceholder />;
  }

  return (
    <div
      className="fixed inset-0 w-full h-full"
      style={{
        opacity: isReady ? 1 : 0,
        transition: 'opacity 0.8s ease-out',
        willChange: 'opacity',
      }}
    >
      <GrayScottScene />
    </div>
  );
}

export const LazyScene = memo(LazySceneInner);
