/**
 * gameLoopStore.ts — Game-loop freeze/unfreeze singleton (Sub-AC 3b)
 *
 * Single source of truth for the "game frozen" flag that pauses:
 *   • Rocket physics integration (position, velocity, rotation)
 *   • Rocket input processing (thrust, brake, rotate)
 *   • Fluid simulation GPU stages (advection, pressure, dye)
 *
 * The rAF loops themselves keep running during a freeze so warp visual
 * effects (wormhole tunnel, WarpCanvas, OverlayGLCanvas effects) can
 * continue to render.  Only the simulation and physics UPDATE passes are
 * skipped — display passes still execute.
 *
 * ─── Lifecycle ────────────────────────────────────────────────────────────
 *
 *   freezeGameLoop()    — called at warp TRIGGER (IDLE→ENTRY)
 *                          subscribeWarpStart → freezeGameLoop()
 *
 *   unfreezeGameLoop()  — called at warp COMPLETE (EXIT→IDLE)
 *                          subscribeWarpComplete → unfreezeGameLoop()
 *
 * ─── Usage ────────────────────────────────────────────────────────────────
 *
 *   // In FluidScene renderFrame (skip simulation):
 *   if (isGameFrozen()) return scheduleNextFrame();
 *
 *   // In RocketOverlay tick (skip physics/input):
 *   if (isGameFrozen()) { renderSVGOnly(); return; }
 *
 *   // Subscribe to freeze state changes:
 *   const unsub = subscribeGameFrozen((frozen) => {
 *     console.log('Game frozen:', frozen);
 *   });
 *
 * ─── Design notes ─────────────────────────────────────────────────────────
 *
 *   Module-level singleton (not React state) so both the FluidScene WebGL
 *   loop and the RocketOverlay rAF loop can read it in their hot paths
 *   without React re-renders or context lookups.
 *
 *   `isGameFrozen()` is a direct boolean read — zero-cost in the render hot
 *   path.  The subscriber set is a micro-API for React components that need
 *   to respond to freeze state (e.g. VirtualJoystick UI dimming).
 */

// ─── Internal state ───────────────────────────────────────────────────────────

/** True while the game loop physics + simulation are frozen. */
let _frozen = false;

// ─── Subscribers ──────────────────────────────────────────────────────────────

type FreezeListener = (frozen: boolean) => void;
const _listeners = new Set<FreezeListener>();

// ─── Internal helper ──────────────────────────────────────────────────────────

function _notify(frozen: boolean): void {
  for (const fn of _listeners) {
    try { fn(frozen); } catch (e) {
      if (process.env.NODE_ENV !== 'production') {
        console.error('[gameLoopStore] freeze listener threw:', e);
      }
    }
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Freeze the game loop — pause physics, input processing, and fluid sim steps.
 *
 * Call this at warp trigger time (IDLE→ENTRY) to halt simulation during the
 * hyperspace transition.  The rAF loops continue running; only the update
 * passes are suppressed.
 *
 * Idempotent: safe to call when already frozen.
 */
export function freezeGameLoop(): void {
  if (_frozen) return;
  _frozen = true;
  _notify(true);
  if (process.env.NODE_ENV !== 'production') {
    console.debug('[gameLoopStore] Game loop FROZEN');
  }
}

/**
 * Unfreeze the game loop — resume physics, input processing, and fluid sim steps.
 *
 * Call this at warp complete time (EXIT→IDLE) to resume normal simulation.
 *
 * Idempotent: safe to call when already unfrozen.
 */
export function unfreezeGameLoop(): void {
  if (!_frozen) return;
  _frozen = false;
  _notify(false);
  if (process.env.NODE_ENV !== 'production') {
    console.debug('[gameLoopStore] Game loop UNFROZEN');
  }
}

/**
 * Read the current frozen state.
 *
 * Zero-cost boolean read — call freely in hot render paths.
 *
 * @returns `true` while physics + simulation are paused during a warp transition.
 */
export function isGameFrozen(): boolean {
  return _frozen;
}

/**
 * Subscribe to freeze state changes.
 *
 * The callback fires immediately with the current state when first subscribed,
 * then again whenever freezeGameLoop() or unfreezeGameLoop() is called.
 *
 * @param fn  Callback receives the new frozen boolean value.
 * @returns   Unsubscribe function.
 *
 * @example
 * const unsub = subscribeGameFrozen((frozen) => {
 *   joystick.setEnabled(!frozen);
 * });
 */
export function subscribeGameFrozen(fn: FreezeListener): () => void {
  _listeners.add(fn);
  // Fire immediately with current state
  try { fn(_frozen); } catch (e) {
    if (process.env.NODE_ENV !== 'production') {
      console.error('[gameLoopStore] initial freeze listener threw:', e);
    }
  }
  return () => _listeners.delete(fn);
}

// ─── Test helpers ─────────────────────────────────────────────────────────────

/**
 * Reset internal state to unfrozen and clear all listeners.
 *
 * FOR TESTING ONLY — do not call in production code.
 */
export function __resetForTest(): void {
  _frozen = false;
  _listeners.clear();
}
