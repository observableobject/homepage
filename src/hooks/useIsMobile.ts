'use client';

import { useState, useEffect } from 'react';

/**
 * useIsMobile — Reactive hook that returns true when viewport width < breakpoint.
 *
 * Uses matchMedia for efficient, paint-free detection without polling.
 * SSR-safe: defaults to false on the server (blobs initialise at desktop size,
 * then correct themselves on the first client render).
 *
 * @param breakpoint - CSS pixel width threshold (default: 768)
 */
export function useIsMobile(breakpoint = 768): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    // SSR guard — window is undefined during server render
    if (typeof window === 'undefined') return false;
    return window.innerWidth < breakpoint;
  });

  useEffect(() => {
    // max-width uses breakpoint - 1 so that exactly 768px is "desktop"
    const mq = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);
    // Sync immediately in case the state initialised from a stale value
    setIsMobile(mq.matches);

    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [breakpoint]);

  return isMobile;
}
