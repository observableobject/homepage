/**
 * Performance monitoring utilities for vincentfrascello.com
 *
 * Provides development-time FCP/LCP tracking to verify
 * the < 3s first contentful paint target is met.
 *
 * These are tree-shaken in production when not imported,
 * and the observer pattern has zero overhead when not active.
 */

/**
 * Logs Core Web Vitals to console in development.
 * Call once in a useEffect in the root layout or page.
 *
 * Tracks:
 * - FCP (First Contentful Paint) — target: < 3000ms
 * - LCP (Largest Contentful Paint)
 * - CLS (Cumulative Layout Shift)
 */
export function reportWebVitals(): () => void {
  const cleanups: (() => void)[] = [];

  if (typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') {
    return () => {};
  }

  // FCP — First Contentful Paint
  try {
    const fcpObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'first-contentful-paint') {
          const fcp = entry.startTime;
          const status = fcp < 3000 ? '✅' : '⚠️';
          console.log(
            `${status} FCP: ${fcp.toFixed(0)}ms ${fcp < 3000 ? '(under 3s target)' : '(EXCEEDS 3s target!)'}`
          );
        }
      }
    });
    fcpObserver.observe({ type: 'paint', buffered: true });
    cleanups.push(() => fcpObserver.disconnect());
  } catch {
    // PerformanceObserver not supported for paint entries
  }

  // LCP — Largest Contentful Paint
  try {
    const lcpObserver = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const lastEntry = entries[entries.length - 1];
      if (lastEntry) {
        console.log(`📊 LCP: ${lastEntry.startTime.toFixed(0)}ms`);
      }
    });
    lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
    cleanups.push(() => lcpObserver.disconnect());
  } catch {
    // LCP observer not supported
  }

  // CLS — Cumulative Layout Shift
  try {
    let clsValue = 0;
    const clsObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (!(entry as any).hadRecentInput) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          clsValue += (entry as any).value;
        }
      }
      const status = clsValue < 0.1 ? '✅' : '⚠️';
      console.log(`${status} CLS: ${clsValue.toFixed(4)}`);
    });
    clsObserver.observe({ type: 'layout-shift', buffered: true });
    cleanups.push(() => clsObserver.disconnect());
  } catch {
    // CLS observer not supported
  }

  return () => {
    cleanups.forEach((cleanup) => cleanup());
  };
}

/**
 * Check if WebGL is available and performant enough.
 * Used to decide whether to load the 3D scene or fall back.
 */
export function checkWebGLSupport(): {
  supported: boolean;
  performant: boolean;
} {
  if (typeof window === 'undefined') {
    return { supported: false, performant: false };
  }

  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2') || canvas.getContext('webgl');

    if (!gl) {
      return { supported: false, performant: false };
    }

    // Check for hardware acceleration via renderer string
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      // Software renderers (SwiftShader, llvmpipe) are too slow
      const isSoftware =
        /swiftshader|llvmpipe|software/i.test(renderer);
      return { supported: true, performant: !isSoftware };
    }

    return { supported: true, performant: true };
  } catch {
    return { supported: false, performant: false };
  }
}

/**
 * Check specifically for WebGL2 support.
 * Gray-Scott simulation requires WebGL2 for float texture ping-pong.
 */
export function checkWebGL2Support(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    return gl !== null;
  } catch {
    return false;
  }
}
