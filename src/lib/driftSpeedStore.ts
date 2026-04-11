/**
 * driftSpeedStore.ts — Macro drift speed pub/sub store
 *
 * Bridges the imperative WebGL simulation loop (which reads from refs directly)
 * and React components that display the current speed setting (mobile HUD, etc.).
 *
 * 5 discrete speed levels, default = index 2 (1.0×):
 *   0 = 0.25× — very slow lava-lamp creep
 *   1 = 0.50× — gentle slow drift
 *   2 = 1.00× — normal (default)
 *   3 = 2.00× — active / fast drift
 *   4 = 4.00× — maximum turbulence
 *
 * Keyboard bindings (registered in FluidScene.tsx):
 *   F — faster (index + 1, capped at DRIFT_SPEED_COUNT - 1)
 *   S — slower (index - 1, capped at 0)
 */

export const DRIFT_SPEED_COUNT = 5 as const;
export type DriftSpeedIndex = 0 | 1 | 2 | 3 | 4;

/** Default speed index — middle of the range (1.0× multiplier). */
export const DEFAULT_DRIFT_SPEED_INDEX: DriftSpeedIndex = 2;

/**
 * Scale multipliers for each speed index.
 * Applied to BODY_FORCE_SCALE and ANCHOR_SCALE in the simulation render loop.
 * Using a 2× geometric series so each step feels like a perceptible change.
 */
export const DRIFT_SPEED_MULTIPLIERS: readonly number[] = [
  0.25, // 0 — very slow
  0.50, // 1 — slow
  1.00, // 2 — normal (default)
  2.00, // 3 — fast
  4.00, // 4 — very fast
] as const;

/**
 * Human-readable labels for each speed index (UI / accessibility).
 */
export const DRIFT_SPEED_LABELS: readonly string[] = [
  "×¼",   // 0
  "×½",   // 1
  "×1",   // 2 — default
  "×2",   // 3
  "×4",   // 4
] as const;

// ─── Store ────────────────────────────────────────────────────────────────────

type SpeedListener = (index: DriftSpeedIndex) => void;

let _current: DriftSpeedIndex = DEFAULT_DRIFT_SPEED_INDEX;
const _listeners = new Set<SpeedListener>();

/**
 * Notify all subscribers that the drift speed has changed.
 * Called by FluidScene when F / S keys are pressed.
 * Safe to call from a keyboard handler — just iterates a Set.
 */
export function notifyDriftSpeedChange(index: DriftSpeedIndex): void {
  _current = index;
  for (const fn of _listeners) {
    fn(index);
  }
}

/**
 * Get the current active drift speed index.
 * Useful for reading initial state on component mount.
 */
export function getDriftSpeedIndex(): DriftSpeedIndex {
  return _current;
}

/**
 * Get the current drift speed multiplier (convenience helper).
 */
export function getDriftSpeedMultiplier(): number {
  return DRIFT_SPEED_MULTIPLIERS[_current];
}

/**
 * Subscribe to drift speed changes. Returns an unsubscribe function.
 *
 * @example
 * useEffect(() => {
 *   const unsub = subscribeDriftSpeed(setIdx);
 *   return unsub;
 * }, []);
 */
export function subscribeDriftSpeed(fn: SpeedListener): () => void {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}
