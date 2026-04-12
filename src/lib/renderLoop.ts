/**
 * renderLoop.ts — Pure render loop engine (no React dependency).
 *
 * Provides the core logic for an activatable requestAnimationFrame loop
 * with delta-time tracking and a pluggable callback registry.
 *
 * The React hook (useRenderLoop) is a thin wrapper around this class.
 * Separating the pure logic enables unit testing in a node environment
 * without jsdom or @testing-library/react.
 */

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * A render callback invoked each frame.
 *
 * @param dt        Elapsed seconds since the last frame.
 *                  Capped at MAX_DELTA_S (0.1 s) to prevent spiral-of-death.
 * @param timestamp Raw DOMHighResTimeStamp from requestAnimationFrame.
 */
export type RenderCallback = (dt: number, timestamp: number) => void;

/** Priority order — lower numbers execute earlier. */
export type RenderPriority = number;

interface CallbackEntry {
  cb: RenderCallback;
  priority: RenderPriority;
}

// ─── Constants ────────────────────────────────────────────────────────────────

/** Maximum dt cap in seconds (prevents spiral-of-death after tab blur). */
export const MAX_DELTA_S = 0.1;

// ─── RenderLoop class ─────────────────────────────────────────────────────────

/**
 * RenderLoop — activatable rAF loop with delta-time tracking and a
 * pluggable callback registry.
 *
 * Lifecycle:
 *   const loop = new RenderLoop();
 *   loop.subscribe("fluid", fluidStep, 0);
 *   loop.subscribe("rocket", rocketStep, 10);  // runs after fluid
 *   loop.start();
 *   // later …
 *   loop.stop();
 *   loop.destroy(); // cancels rAF, clears registry
 *
 * The loop is safe to start/stop multiple times.
 * Callbacks survive stop/start cycles unless explicitly unsubscribed.
 */
export class RenderLoop {
  // ── State ──────────────────────────────────────────────────────────────

  private _running = false;
  private _rafId = 0;
  private _lastTime = -1;

  /** Raw callback registry indexed by id. */
  private _registry = new Map<string, CallbackEntry>();

  /** Sorted array rebuilt on subscribe/unsubscribe — avoids per-frame sort. */
  private _sorted: CallbackEntry[] = [];

  /** Optional listener called on start/stop transitions. */
  onRunningChange?: (running: boolean) => void;

  // ── Accessors ──────────────────────────────────────────────────────────

  get isRunning(): boolean {
    return this._running;
  }

  get callbackCount(): number {
    return this._registry.size;
  }

  // ── Callback registry ──────────────────────────────────────────────────

  /**
   * Register a render callback.
   * Re-registering an existing id replaces the previous entry.
   */
  subscribe(id: string, cb: RenderCallback, priority: RenderPriority = 0): void {
    this._registry.set(id, { cb, priority });
    this._rebuildSorted();
  }

  /**
   * Remove a callback by id.  No-op if id is not registered.
   */
  unsubscribe(id: string): void {
    if (this._registry.delete(id)) {
      this._rebuildSorted();
    }
  }

  /** Returns true if a callback with the given id is registered. */
  has(id: string): boolean {
    return this._registry.has(id);
  }

  // ── Loop control ──────────────────────────────────────────────────────

  /**
   * Start the loop.  No-op if already running.
   */
  start(): void {
    if (this._running) return;
    this._running = true;
    this._lastTime = -1; // first frame → dt = 0
    this.onRunningChange?.(true);
    this._rafId = requestAnimationFrame(this._tick);
  }

  /**
   * Stop the loop.  No-op if already stopped.
   * Registered callbacks are preserved for the next start().
   */
  stop(): void {
    if (!this._running) return;
    this._running = false;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    this.onRunningChange?.(false);
  }

  /**
   * Stop the loop and clear all registered callbacks.
   * Call this when the owning component unmounts.
   */
  destroy(): void {
    this.stop();
    this._registry.clear();
    this._sorted = [];
  }

  // ── Internal ──────────────────────────────────────────────────────────

  /** Arrow function so `this` is always the RenderLoop instance. */
  private _tick = (timestamp: number): void => {
    if (!this._running) return;

    const dt =
      this._lastTime < 0
        ? 0
        : Math.min((timestamp - this._lastTime) / 1000, MAX_DELTA_S);
    this._lastTime = timestamp;

    const sorted = this._sorted;
    for (let i = 0; i < sorted.length; i++) {
      sorted[i].cb(dt, timestamp);
    }

    this._rafId = requestAnimationFrame(this._tick);
  };

  private _rebuildSorted(): void {
    this._sorted = Array.from(this._registry.values()).sort(
      (a, b) => a.priority - b.priority
    );
  }
}
