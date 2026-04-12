"use client";

/**
 * useTouchDevice — Shared hook for touch-device detection.
 *
 * Detection strategy (OR — either condition triggers touch mode):
 *   1. navigator.maxTouchPoints > 0  — catches hybrid Windows touch devices
 *      and any browser that reports touch capability explicitly.
 *   2. CSS media query (hover: none) and (pointer: coarse) — the standard
 *      heuristic for primary-touch devices (phones, tablets).
 *
 * Evaluated lazily inside useEffect to avoid SSR hydration mismatches.
 * Responds to dynamic media-query changes (e.g. DevTools device emulation).
 *
 * Returns false during SSR / first render (server has no touch concept).
 *
 * Used by: VirtualJoystick, MobileHUD, EmailIcon.
 */

import { useState, useEffect } from "react";

// ─── Pure detection kernel ─────────────────────────────────────────────────────

/**
 * Pure function that implements touch-device detection logic.
 * Exported for unit testing without a React environment.
 *
 * @param maxTouchPoints  Value of navigator.maxTouchPoints (0 if unavailable).
 * @param mqMatches       Whether (hover:none) and (pointer:coarse) matches.
 * @returns true when either signal indicates a touch device.
 */
export function isTouchDevice(
  maxTouchPoints: number,
  mqMatches: boolean
): boolean {
  return maxTouchPoints > 0 || mqMatches;
}

/** JSDOM-safe navigator.maxTouchPoints reader. Returns 0 when unavailable. */
function getMaxTouchPoints(): number {
  return typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0;
}

// ─── React hook ───────────────────────────────────────────────────────────────

/**
 * useTouchDevice — React hook wrapper around isTouchDevice().
 * Subscribes to media query changes and returns a reactive boolean.
 */
export function useTouchDevice(): boolean {
  const [isTouch, setIsTouch] = useState<boolean>(false);

  useEffect(() => {
    const mq = window.matchMedia("(hover: none) and (pointer: coarse)");
    setIsTouch(isTouchDevice(getMaxTouchPoints(), mq.matches));

    const handler = (e: MediaQueryListEvent) =>
      setIsTouch(isTouchDevice(getMaxTouchPoints(), e.matches));
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  return isTouch;
}
