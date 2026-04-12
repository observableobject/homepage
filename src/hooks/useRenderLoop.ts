"use client";

import { useRef, useCallback, useState, useEffect } from "react";
import { RenderLoop } from "@/lib/renderLoop";
export type { RenderCallback, RenderPriority } from "@/lib/renderLoop";

// ─── Types ────────────────────────────────────────────────────────────────────

import type { RenderCallback, RenderPriority } from "@/lib/renderLoop";

/**
 * Public handle returned by useRenderLoop.
 *
 * All functions are stable across re-renders so callers can safely include
 * them in useEffect dependency arrays.
 */
export interface RenderLoopHandle {
  /**
   * Start the rAF loop.  Safe to call when already running (no-op).
   */
  start: () => void;

  /**
   * Stop the rAF loop.  Safe to call when already stopped (no-op).
   * Registered callbacks are preserved for the next start() call.
   */
  stop: () => void;

  /**
   * Register a render callback.
   *
   * @param id        Unique identifier.  Re-registering an existing id
   *                  replaces the previous callback + priority.
   * @param cb        The callback to invoke each frame.
   * @param priority  Execution order (default 0).  Lower values run first.
   */
  subscribe: (id: string, cb: RenderCallback, priority?: RenderPriority) => void;

  /**
   * Remove a previously registered callback by id.  No-op if not found.
   */
  unsubscribe: (id: string) => void;

  /**
   * Whether the loop is currently running.
   * Reactive — component re-renders on start/stop transitions.
   */
  isRunning: boolean;

  /**
   * Non-reactive ref to isRunning.
   * Read this inside rAF callbacks or effects to avoid stale closures
   * without triggering re-renders.
   */
  isRunningRef: React.MutableRefObject<boolean>;
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * useRenderLoop — activatable requestAnimationFrame loop.
 *
 * Wraps the pure {@link RenderLoop} class with a React-friendly interface:
 *  - Stable start / stop / subscribe / unsubscribe functions
 *  - Reactive `isRunning` boolean for conditional rendering
 *  - Non-reactive `isRunningRef` for in-loop reads without re-renders
 *  - Auto-destroys the loop on unmount
 *
 * The loop itself does NOT touch React state every frame — only start/stop
 * transitions trigger a re-render.
 *
 * @example
 * ```tsx
 * function MyScene() {
 *   const loop = useRenderLoop();
 *
 *   useEffect(() => {
 *     loop.subscribe("fluid", (dt) => stepFluid(dt), 0);
 *     loop.subscribe("rocket", (dt) => stepRocket(dt), 10);
 *     loop.start();
 *     return () => loop.stop();
 *   }, [loop.subscribe, loop.start, loop.stop]);
 * }
 * ```
 */
export function useRenderLoop(): RenderLoopHandle {
  // ── Underlying engine (one per component lifetime) ───────────────────────
  const loopRef = useRef<RenderLoop | null>(null);
  if (!loopRef.current) {
    loopRef.current = new RenderLoop();
  }

  // ── Reactive running state ────────────────────────────────────────────────
  const [isRunning, setIsRunning] = useState(false);
  const isRunningRef = useRef(false);

  // Wire up the change listener once, on first render.
  useEffect(() => {
    const loop = loopRef.current!;
    loop.onRunningChange = (running) => {
      isRunningRef.current = running;
      setIsRunning(running);
    };
  }, []);

  // ── Auto-destroy on unmount ───────────────────────────────────────────────
  useEffect(() => {
    return () => {
      loopRef.current?.destroy();
    };
  }, []);

  // ── Stable public API ─────────────────────────────────────────────────────

  const start = useCallback(() => {
    loopRef.current?.start();
  }, []);

  const stop = useCallback(() => {
    loopRef.current?.stop();
  }, []);

  const subscribe = useCallback(
    (id: string, cb: RenderCallback, priority?: RenderPriority) => {
      loopRef.current?.subscribe(id, cb, priority);
    },
    []
  );

  const unsubscribe = useCallback((id: string) => {
    loopRef.current?.unsubscribe(id);
  }, []);

  return { start, stop, subscribe, unsubscribe, isRunning, isRunningRef };
}
