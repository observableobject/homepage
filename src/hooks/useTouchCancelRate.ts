"use client";

import { useRef, useState, useCallback } from "react";

// ─── Constants ─────────────────────────────────────────────────────────────────

/**
 * Rolling window size: number of two-finger tap attempts to track.
 * A small window (10) ensures the signal reflects recent behaviour rather
 * than stale history from a different usage context (e.g. switching apps).
 */
const WINDOW_SIZE = 10;

/**
 * Cancel-rate threshold above which the detector signals "unreliable".
 * 0.40 = 40% of attempts in the window ended with touchcancel.
 *
 * Rationale: occasional cancels are normal (incoming calls, swipe-to-home).
 * A sustained >40% cancel rate indicates a systematic reliability problem:
 *   - System gesture zone conflict (bottom swipe, notch area)
 *   - Device OS aggressive gesture interception
 *   - Browser consuming touch sequences for its own gestures
 * At this point consumers should consider hiding the two-finger tap affordance
 * or silently falling back to an alternative trigger.
 */
const CANCEL_THRESHOLD = 0.4;

// ─── Types ─────────────────────────────────────────────────────────────────────

/** Each two-finger tap attempt resolves as one of these outcomes. */
type TapOutcome = "end" | "cancel";

/**
 * Shape of the object returned by useTouchCancelRate.
 */
export interface TouchCancelRateHandle {
  /**
   * Call this when a tracked two-finger tap attempt completes via touchend
   * (both fingers lifted cleanly — regardless of whether the gesture was
   * recognised as a valid tap or rejected due to movement / timeout).
   *
   * Stable across renders — safe to call from a long-lived event listener
   * without re-registering the listener.
   */
  recordEnd: () => void;

  /**
   * Call this when a tracked two-finger tap attempt is aborted by the OS/
   * browser via touchcancel (incoming call, swipe-to-home, browser gesture
   * interception, etc.).
   *
   * Stable across renders — safe to call from a long-lived event listener
   * without re-registering the listener.
   */
  recordCancel: () => void;

  /**
   * Reactive boolean signal: true when the cancel rate in the rolling window
   * exceeds CANCEL_THRESHOLD (40%).
   *
   * This is React state — components reading it will re-render when it changes.
   * Transitions: false → true when the window fills above threshold;
   *              true → false when enough recent "end" outcomes lower it back.
   *
   * Initialized false — no history, no signal.
   */
  isUnreliable: boolean;

  /**
   * Current cancel rate as a fraction [0, 1].
   *
   * This is a ref — reading it does NOT trigger re-renders.
   * Useful for logging or non-reactive consumers (e.g. the rAF loop).
   *
   * Value is NaN while the window is empty (no attempts recorded yet).
   * After the first attempt it stabilises to [0, 1].
   */
  cancelRateRef: React.MutableRefObject<number>;

  /**
   * Number of attempts currently in the rolling window [0, WINDOW_SIZE].
   * Increases from 0 to WINDOW_SIZE as attempts accumulate, then stays fixed.
   * A ref for the same reason as cancelRateRef — non-reactive diagnostic.
   */
  windowSizeRef: React.MutableRefObject<number>;
}

// ─── Hook ──────────────────────────────────────────────────────────────────────

/**
 * useTouchCancelRate — Touch-cancel-rate heuristic detector for two-finger tap.
 *
 * Tracks a rolling window of the last WINDOW_SIZE (10) two-finger tap attempt
 * outcomes and exposes a reactive signal when the cancel rate exceeds 40%.
 *
 * ## Usage
 *
 * ```ts
 * const cancelRate = useTouchCancelRate();
 *
 * // In your touchend handler (both fingers lifted):
 * cancelRate.recordEnd();
 *
 * // In your touchcancel handler:
 * cancelRate.recordCancel();
 *
 * // Render-conditional logic:
 * if (cancelRate.isUnreliable) {
 *   // hide two-finger tap hint, fall back to P-key only
 * }
 * ```
 *
 * ## Design constraints
 * - `recordEnd` / `recordCancel` are stable callbacks (useCallback with empty
 *   deps) — safe to capture in long-lived native event listeners without
 *   re-registration.
 * - The reactive `isUnreliable` signal uses React state and causes a re-render
 *   only when the boolean actually flips, not on every attempt recorded.
 * - `cancelRateRef` is a non-reactive ref for direct reads in hot paths (rAF).
 *
 * ## Rolling window semantics
 * The window is a fixed-capacity FIFO queue (oldest entry evicted when full).
 * Only outcomes for attempts that were actively tracked (i.e. twoFingerTapRef
 * was non-null at the time) should be recorded — spurious touchcancel events
 * that fire with no active tracking state must NOT call recordCancel().
 */
export function useTouchCancelRate(): TouchCancelRateHandle {
  // ── Rolling window storage ─────────────────────────────────────────────────
  // Array of TapOutcome strings — pushed to back, oldest popped from front
  // when the window is full.  Stored in a ref so mutations don't cause renders.
  const windowRef = useRef<TapOutcome[]>([]);

  // ── Non-reactive diagnostics ───────────────────────────────────────────────
  const cancelRateRef = useRef<number>(NaN);
  const windowSizeRef = useRef<number>(0);

  // ── Reactive signal ─────────────────────────────────────────────────────────
  const [isUnreliable, setIsUnreliable] = useState<boolean>(false);

  // ── Core: record an outcome and recompute the signal ──────────────────────
  //
  // Extracted so both recordEnd and recordCancel share identical
  // window-management and signal-update logic, differing only in outcome value.
  //
  // This function mutates windowRef in-place (no React state — intentional).
  // Signal state is updated by calling setIsUnreliable only when the boolean
  // actually changes, keeping re-renders to a minimum.
  const recordOutcome = useCallback((outcome: TapOutcome) => {
    const w = windowRef.current;

    // Append new outcome — evict oldest if window is full
    w.push(outcome);
    if (w.length > WINDOW_SIZE) {
      w.shift();
    }

    // Recompute cancel rate over the current window
    let cancelCount = 0;
    for (let i = 0; i < w.length; i++) {
      if (w[i] === "cancel") cancelCount++;
    }
    const rate = cancelCount / w.length;

    // Update non-reactive refs (safe to read in rAF loop)
    cancelRateRef.current = rate;
    windowSizeRef.current = w.length;

    // Update reactive signal only when the boolean flips
    // (avoids re-renders on every attempt when the state hasn't changed)
    const nowUnreliable = rate > CANCEL_THRESHOLD;
    setIsUnreliable((prev) => {
      if (prev === nowUnreliable) return prev; // no state change → no re-render
      if (process.env.NODE_ENV === "development") {
        console.log(
          `[TouchCancelRate] Reliability changed: ${prev ? "unreliable" : "reliable"} → ` +
          `${nowUnreliable ? "unreliable" : "reliable"} ` +
          `(cancelRate=${(rate * 100).toFixed(0)}%, window=${w.length}/${WINDOW_SIZE})`
        );
      }
      return nowUnreliable;
    });

    if (process.env.NODE_ENV === "development") {
      console.log(
        `[TouchCancelRate] outcome=${outcome} | ` +
        `window=[${w.join(",")}] | ` +
        `cancelRate=${(rate * 100).toFixed(0)}% | ` +
        `isUnreliable=${nowUnreliable}`
      );
    }
  }, []); // no deps — pure mutation of refs + setState; stable forever

  // ── Public API ─────────────────────────────────────────────────────────────

  const recordEnd = useCallback(() => {
    recordOutcome("end");
  }, [recordOutcome]);

  const recordCancel = useCallback(() => {
    recordOutcome("cancel");
  }, [recordOutcome]);

  return {
    recordEnd,
    recordCancel,
    isUnreliable,
    cancelRateRef,
    windowSizeRef,
  };
}
