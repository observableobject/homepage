"use client";

/**
 * useWarpTransition — React hook that sequences hyperspace warp phases.
 *
 * Consumes the phase enum, timing constants, and easing config from
 * warpPhase.ts and drives them through a useEffect / requestAnimationFrame
 * loop, exposing per-phase progress values (0–1) and the current phase
 * to callers.
 *
 * ─── State machine ────────────────────────────────────────────────────────────
 *
 *   IDLE ──[start()]──► ENTRY ──► TUNNEL ──► EXIT ──► IDLE
 *        ◄──[cancel()]── (any active phase)
 *
 * ─── Returned values ──────────────────────────────────────────────────────────
 *
 *   phase         — current WarpPhase enum value
 *   phaseProgress — raw normalised progress t ∈ [0, 1] within the phase
 *   easedProgress — easing-function applied to phaseProgress
 *   totalProgress — normalised progress t ∈ [0, 1] across the full transition
 *   isActive      — true when any non-IDLE phase is running
 *   start()       — kick off ENTRY → TUNNEL → EXIT sequence
 *   cancel()      — abort mid-transition, return to IDLE immediately
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   const warp = useWarpTransition();
 *
 *   // Trigger on sector crossing:
 *   warp.start();
 *
 *   // Drive HyperspaceController intensity each frame:
 *   useEffect(() => {
 *     if (warp.phase === WarpPhase.ENTRY) {
 *       const intensity = lerp(0, WARP_PEAK_INTENSITY, warp.easedProgress);
 *       hyperspaceController.open(origin, intensity);
 *     }
 *   }, [warp.phase, warp.easedProgress]);
 *
 * ─── Custom config ────────────────────────────────────────────────────────────
 *
 *   const warp = useWarpTransition({
 *     durations: { ...WARP_PHASE_DURATIONS_MS, [WarpPhase.ENTRY]: 200 },
 *     easingConfig: { ...DEFAULT_WARP_EASING_CONFIG, [WarpPhase.EXIT]: easeOutCubic },
 *   });
 *
 * ─── Performance notes ────────────────────────────────────────────────────────
 *
 *   React state is updated once per rAF tick while a transition is active.
 *   This is intentional — callers need per-frame progress values to drive
 *   WebGL uniforms.  The rAF loop is entirely idle between transitions.
 *
 *   Internal refs track animation state to prevent stale closures without
 *   creating additional render cycles.
 */

import { useState, useCallback, useRef, useEffect } from "react";
import {
  WarpPhase,
  WARP_PHASE_DURATIONS_MS,
  WARP_TOTAL_DURATION_MS,
  DEFAULT_WARP_EASING_CONFIG,
  warpPhaseAtTime,
  type WarpEasingConfig,
} from "@/lib/warpPhase";
import { clamp01 } from "@/lib/easing";

// ─── Public types ─────────────────────────────────────────────────────────────

/**
 * Per-frame state snapshot exposed to the caller.
 */
export interface WarpTransitionState {
  /** Current warp phase. IDLE when no transition is running. */
  phase: WarpPhase;

  /**
   * Raw normalised progress within the current phase: t ∈ [0, 1].
   *
   * This is the linear time fraction — use `easedProgress` for smooth
   * animation values, or apply your own easing to this raw value.
   */
  phaseProgress: number;

  /**
   * Easing-function applied to `phaseProgress`.
   *
   * The easing function is sourced from `easingConfig[phase]` (or
   * `DEFAULT_WARP_EASING_CONFIG[phase]` if no custom config is provided).
   *
   * IDLE → 0.  TUNNEL → linear (identity, constant 1 at peak hold).
   */
  easedProgress: number;

  /**
   * Total transition progress t ∈ [0, 1] spanning ENTRY + TUNNEL + EXIT.
   *
   * 0 = transition start, 1 = transition complete.
   * Useful for single-value drives that don't need per-phase detail.
   */
  totalProgress: number;
}

/**
 * Options accepted by useWarpTransition.
 */
export interface UseWarpTransitionOptions {
  /**
   * Per-phase duration overrides in milliseconds.
   * Defaults to WARP_PHASE_DURATIONS_MS (400 / 300 / 500 ms).
   *
   * @example
   * durations: { ...WARP_PHASE_DURATIONS_MS, [WarpPhase.ENTRY]: 200 }
   */
  durations?: Readonly<Record<WarpPhase.ENTRY | WarpPhase.TUNNEL | WarpPhase.EXIT, number>>;

  /**
   * Per-phase easing function overrides.
   * Defaults to DEFAULT_WARP_EASING_CONFIG (easeOutCubic / linear / easeInCubic).
   *
   * @example
   * easingConfig: { ...DEFAULT_WARP_EASING_CONFIG, [WarpPhase.EXIT]: easeOutCubic }
   */
  easingConfig?: WarpEasingConfig;

  /**
   * Callback fired when the transition completes (EXIT phase ends, returns to IDLE).
   * Called on the same rAF tick as the final state update.
   */
  onComplete?: () => void;

  /**
   * Callback fired when the transition is cancelled via cancel().
   */
  onCancel?: () => void;
}

/**
 * Full handle returned by useWarpTransition.
 */
export interface WarpTransitionHandle extends WarpTransitionState {
  /** True when any non-IDLE phase is currently active. */
  isActive: boolean;

  /**
   * Start the ENTRY → TUNNEL → EXIT transition sequence.
   *
   * If called while a transition is already in flight, it restarts from
   * ENTRY at t=0 — no accumulation, no blending.
   *
   * Stable across re-renders (safe in dependency arrays).
   */
  start: () => void;

  /**
   * Cancel any in-flight transition and return immediately to IDLE.
   *
   * The rAF loop is cancelled, state resets to IDLE, and `onCancel` fires
   * if provided.  Safe to call when already IDLE (no-op).
   *
   * Stable across re-renders (safe in dependency arrays).
   */
  cancel: () => void;
}

// ─── IDLE snapshot constant ───────────────────────────────────────────────────

/** Reused reference for the IDLE state — avoids re-renders on repeated IDLE reads. */
const IDLE_STATE: WarpTransitionState = {
  phase: WarpPhase.IDLE,
  phaseProgress: 0,
  easedProgress: 0,
  totalProgress: 0,
} as const;

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * useWarpTransition — sequences hyperspace warp phases via rAF.
 *
 * @param options  Optional custom durations, easing config, and lifecycle callbacks.
 * @returns        WarpTransitionHandle with reactive state + stable imperative API.
 */
export function useWarpTransition(
  options: UseWarpTransitionOptions = {}
): WarpTransitionHandle {
  // ── Resolve config (stable across renders via refs) ───────────────────────

  const durationsRef = useRef(options.durations ?? WARP_PHASE_DURATIONS_MS);
  const easingRef    = useRef(options.easingConfig ?? DEFAULT_WARP_EASING_CONFIG);
  const onCompleteRef = useRef(options.onComplete);
  const onCancelRef   = useRef(options.onCancel);

  // Keep refs in sync when options change without invalidating the rAF closure
  useEffect(() => {
    durationsRef.current   = options.durations    ?? WARP_PHASE_DURATIONS_MS;
    easingRef.current      = options.easingConfig ?? DEFAULT_WARP_EASING_CONFIG;
    onCompleteRef.current  = options.onComplete;
    onCancelRef.current    = options.onCancel;
  });

  // ── Reactive state (drives re-renders) ───────────────────────────────────

  const [state, setState] = useState<WarpTransitionState>(IDLE_STATE);

  // ── Internal animation refs (never cause re-renders on their own) ─────────

  /** Active rAF handle. 0 = no frame scheduled. */
  const rafIdRef    = useRef(0);

  /** Wall-clock start timestamp of the current transition. -1 = not started. */
  const startTimeRef = useRef(-1);

  /** True while an active transition sequence is running. */
  const activeRef   = useRef(false);

  // ── Helpers ───────────────────────────────────────────────────────────────

  /** Cancel any pending rAF without modifying state. */
  const cancelRaf = useCallback(() => {
    if (rafIdRef.current !== 0) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
    }
  }, []);

  // ── rAF tick callback ─────────────────────────────────────────────────────

  /**
   * Advances the transition state by one frame.
   *
   * Captured as a stable ref so the loop can reference the latest config
   * without re-creating the closure on every render.
   */
  const tickRef = useRef<FrameRequestCallback>(() => {});

  tickRef.current = (timestamp: number) => {
    if (!activeRef.current) return;

    // Capture start on first tick (avoids queuing jitter)
    if (startTimeRef.current < 0) {
      startTimeRef.current = timestamp;
    }

    const durations   = durationsRef.current;
    const easingCfg   = easingRef.current;

    const totalDurationMs =
      durations[WarpPhase.ENTRY] +
      durations[WarpPhase.TUNNEL] +
      durations[WarpPhase.EXIT];

    const elapsedMs = timestamp - startTimeRef.current;

    // Derive phase + raw t from elapsed time
    const { phase, t: rawT } = warpPhaseAtTime(elapsedMs, durations);

    if (phase === WarpPhase.IDLE) {
      // Transition complete
      activeRef.current = false;
      rafIdRef.current  = 0;

      setState(IDLE_STATE);
      onCompleteRef.current?.();
      return;
    }

    // Apply per-phase easing
    const easingFn     = easingCfg[phase as WarpPhase.ENTRY | WarpPhase.TUNNEL | WarpPhase.EXIT];
    const easedT       = easingFn(rawT);
    const totalProgress = clamp01(totalDurationMs > 0 ? elapsedMs / totalDurationMs : 1);

    setState({
      phase,
      phaseProgress: rawT,
      easedProgress: easedT,
      totalProgress,
    });

    // Schedule next tick
    rafIdRef.current = requestAnimationFrame((ts) => tickRef.current(ts));
  };

  // ── Public API ─────────────────────────────────────────────────────────────

  const start = useCallback(() => {
    // Cancel any in-flight rAF before restarting
    cancelRaf();

    activeRef.current   = true;
    startTimeRef.current = -1; // captured on first tick

    // Schedule the first tick using the stable tickRef wrapper
    rafIdRef.current = requestAnimationFrame((ts) => tickRef.current(ts));
  }, [cancelRaf]);

  const cancel = useCallback(() => {
    if (!activeRef.current) return; // already idle

    cancelRaf();
    activeRef.current = false;

    setState(IDLE_STATE);
    onCancelRef.current?.();
  }, [cancelRaf]);

  // ── Cleanup on unmount ────────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      cancelRaf();
      activeRef.current = false;
    };
  }, [cancelRaf]);

  // ─────────────────────────────────────────────────────────────────────────

  return {
    ...state,
    isActive: state.phase !== WarpPhase.IDLE,
    start,
    cancel,
  };
}
