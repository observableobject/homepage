/**
 * proximityStore.ts — Rocket-to-landmark proximity detection
 *
 * Calculates, each frame, the distance between the rocket and every
 * landmark in the current sector.  Emits dock-ready / dock-clear events
 * when the rocket crosses the proximity threshold in either direction.
 *
 * ## Design
 *
 *   - Module-level singleton following the same pattern as
 *     `sectorTransitionStore`, `dockLifecycleStore`, etc.
 *   - Zero React dependencies — safe to import from rAF hot paths.
 *   - `tickProximity(rx, ry)` is called once per physics frame from
 *     `RocketOverlay` after position integration.  The current sector is
 *     read via `getCurrentSector()` so the caller doesn't need to pass it.
 *   - Only the landmark whose grid coordinates match the current sector is
 *     considered a candidate; all others are treated as out-of-range.
 *
 * ## Coordinate model
 *
 *   UV space [0,1]² — origin bottom-left (WebGL convention, matches rocketState).
 *
 *   Each sector is one full viewport.  A landmark sits at the centre of its
 *   sector → UV position (0.5, 0.5) within that sector.
 *
 *   Distance is the Euclidean distance in UV space from the rocket centroid
 *   to that centre point.  `DOCK_THRESHOLD_UV = 0.15` means the rocket must
 *   be within 15% of the viewport's shorter dimension to trigger dock-ready.
 *
 * ## Events
 *
 *   `subscribeProximity`  — fires every tick a landmark is in the current
 *                           sector, carrying distance + dockReady flag.
 *
 *   `subscribeDockReady`  — fires once when the rocket *enters* the threshold
 *                           radius around a landmark.
 *
 *   `subscribeDockClear`  — fires once when the rocket *exits* the threshold
 *                           radius or leaves the landmark's sector.
 *
 * ## Usage
 *
 * ```ts
 * import { tickProximity, subscribeDockReady, DOCK_THRESHOLD_UV }
 *   from '@/lib/proximityStore';
 *
 * // In rAF tick (RocketOverlay):
 * tickProximity(rocketState.x, rocketState.y);
 *
 * // In a React component (e.g. DockOverlay):
 * useEffect(() => {
 *   const unsub = subscribeDockReady((key) => {
 *     console.log('dock ready:', key); // 'about' | 'work' | 'contact'
 *   });
 *   return unsub;
 * }, []);
 * ```
 *
 * @module
 */

import { ContentSectorKey, CONTENT_SECTORS } from './sectorSeed';
import { LANDMARK_CONFIG, LandmarkConfigEntry } from './landmarkConfig';
import { getCurrentSector } from './sectorTransitionStore';
import {
  DOCK_THRESHOLD_DESKTOP_UV,
  DOCK_THRESHOLD_MOBILE_UV,
} from './proximityConstants';

// ─── Constants ─────────────────────────────────────────────────────────────────

/**
 * Dock-ready proximity threshold in UV space — desktop value.
 *
 * Re-exported from `proximityConstants` for backward compatibility.
 * New code should import directly from `proximityConstants` for clarity.
 *
 * The rocket must be within this Euclidean distance of the landmark centre
 * (UV 0.5, 0.5) to trigger `subscribeDockReady` callbacks on desktop.
 * Mobile devices use a larger threshold; see `getEffectiveThreshold()`.
 *
 * UV space is [0,1] per axis; 0.15 = 15% of the viewport's full extent.
 *
 * Tuning guide (desktop):
 *   0.10 — tight (requires deliberate approach)
 *   0.15 — default (comfortable, intentional aim)
 *   0.25 — loose (activates near sector entry)
 *
 * @see DOCK_THRESHOLD_MOBILE_UV for mobile
 * @see getEffectiveThreshold for runtime platform-aware value
 */
export const DOCK_THRESHOLD_UV = DOCK_THRESHOLD_DESKTOP_UV;

/**
 * UV position of a landmark within its sector.
 *
 * Every content sector places its landmark at the sector centre — UV (0.5, 0.5).
 * This constant captures that assumption explicitly so a future change to
 * off-centre landmark placement only requires updating this value.
 */
export const LANDMARK_CENTER_UV = 0.5;

// ─── Platform-aware threshold ──────────────────────────────────────────────────

/**
 * Whether the current session is running on a mobile (touch/coarse-pointer)
 * device.  Set once on mount via `setMobileMode(isTouchDevice(...))`.
 *
 * Defaults to `false` (desktop) so SSR and environments without DOM APIs
 * always use the conservative desktop threshold.
 */
let _isMobile = false;

/**
 * Update the platform mode flag.
 *
 * Call this once from a React component that has access to touch-detection
 * (e.g. `RocketOverlay` via `useTouchDevice()`).  Changes take effect on the
 * next `tickProximity` call — no re-render required.
 *
 * @param isMobile  `true` on touch/coarse-pointer devices, `false` on desktop.
 */
export function setMobileMode(isMobile: boolean): void {
  _isMobile = isMobile;
}

/**
 * Return the effective dock-proximity threshold for the current platform.
 *
 * - Desktop: `DOCK_THRESHOLD_DESKTOP_UV` (0.15)
 * - Mobile:  `DOCK_THRESHOLD_MOBILE_UV`  (0.375, i.e. 2.5× desktop)
 *
 * Exposed for unit-testing and HUD display; not typically needed by callers.
 *
 * @returns Threshold in UV units ∈ (0, 1].
 */
export function getEffectiveThreshold(): number {
  return _isMobile ? DOCK_THRESHOLD_MOBILE_UV : DOCK_THRESHOLD_DESKTOP_UV;
}

// ─── Types ─────────────────────────────────────────────────────────────────────

/**
 * Per-frame proximity state for a single landmark.
 *
 * Passed to `subscribeProximity` callbacks on every tick where the landmark
 * is in the current sector.  When the landmark is in a different sector, no
 * `subscribeProximity` callback fires for it (only `subscribeDockClear` if
 * the rocket previously had dock-ready status).
 */
export interface ProximityTickState {
  /** Content sector key — `'about'`, `'work'`, or `'contact'`. */
  key: ContentSectorKey;
  /**
   * Euclidean distance in UV space from rocket centroid to landmark centre.
   * Range: [0, √2] (diagonal of unit square), typically [0, 0.7] in practice.
   */
  distance: number;
  /** True when `distance < DOCK_THRESHOLD_UV`. */
  dockReady: boolean;
}

/** Callback types */
export type ProximityTickListener  = (state: ProximityTickState) => void;
export type DockReadyListener      = (key: ContentSectorKey) => void;
export type DockClearListener      = (key: ContentSectorKey) => void;

// ─── Cooldown (undock immunity window) ─────────────────────────────────────────

/**
 * Monotonic timestamp (from `performance.now()`) after which dock-ready events
 * are permitted again.  Set by `suppressDockReady()` on undock to prevent the
 * rocket from immediately re-triggering the proximity zone (AC5).
 *
 * Defaults to 0 → no suppression active.
 */
let _suppressUntil = 0;

/**
 * Suppress dock-ready events for `durationMs` milliseconds.
 *
 * Call this immediately when the rocket undocks so the proximity trigger cannot
 * re-catch the rocket before it has flown clear of the landmark zone.
 *
 * @param durationMs  Immunity window in ms.  Default: 1500 ms.
 */
export function suppressDockReady(durationMs = 1500): void {
  _suppressUntil = performance.now() + durationMs;
}

// ─── Internal state ────────────────────────────────────────────────────────────

/** Set of `(key, entry)` pairs derived once from LANDMARK_CONFIG. */
const _entries: ReadonlyArray<readonly [ContentSectorKey, LandmarkConfigEntry]> =
  (Object.keys(CONTENT_SECTORS) as ContentSectorKey[]).map(
    (k) => [k, LANDMARK_CONFIG[k]] as const,
  );

/**
 * Previous dock-ready state per landmark key.
 * Used to fire enter/exit events on threshold crossings only (not every tick).
 */
const _prevDockReady = new Map<ContentSectorKey, boolean>([
  ['about',   false],
  ['work',    false],
  ['contact', false],
]);

/** Per-frame proximity subscriber set. */
const _tickListeners     = new Set<ProximityTickListener>();
/** Dock-enter subscriber set — fires once per threshold crossing. */
const _readyListeners    = new Set<DockReadyListener>();
/** Dock-exit subscriber set — fires once per threshold exit. */
const _clearListeners    = new Set<DockClearListener>();

// ─── Internal: distance helper ─────────────────────────────────────────────────

/**
 * Euclidean distance between rocket UV position and landmark UV centre.
 *
 * @param rx  Rocket UV X ∈ [0,1]
 * @param ry  Rocket UV Y ∈ [0,1]
 * @returns   Distance in UV units ∈ [0, √2]
 */
function _uvDistance(rx: number, ry: number): number {
  const dx = rx - LANDMARK_CENTER_UV;
  const dy = ry - LANDMARK_CENTER_UV;
  return Math.sqrt(dx * dx + dy * dy);
}

// ─── Internal: emit helpers ────────────────────────────────────────────────────

function _emitTick(state: ProximityTickState): void {
  for (const fn of _tickListeners) fn(state);
}

function _emitReady(key: ContentSectorKey): void {
  for (const fn of _readyListeners) fn(key);
}

function _emitClear(key: ContentSectorKey): void {
  for (const fn of _clearListeners) fn(key);
}

// ─── Core tick function ────────────────────────────────────────────────────────

/**
 * Run one proximity-detection frame.
 *
 * Intended to be called once per physics tick from `RocketOverlay`'s rAF
 * callback, **after** position integration and toroidal wrap.
 *
 * For each known landmark:
 *   1. If the landmark's sector ≠ current sector → landmark not reachable;
 *      if it was previously dock-ready, emit a `dockClear` event and reset.
 *   2. If the landmark is in the current sector, compute UV distance from
 *      `(rx, ry)` to `(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV)`.
 *   3. Fire `subscribeProximity` listeners with the current state.
 *   4. On threshold transitions, fire `subscribeDockReady` or
 *      `subscribeDockClear` listeners exactly once per edge.
 *
 * @param rx  Rocket UV X coordinate ∈ [0,1] (already toroidally wrapped)
 * @param ry  Rocket UV Y coordinate ∈ [0,1] (already toroidally wrapped)
 */
export function tickProximity(rx: number, ry: number): void {
  const [currentCol, currentRow] = getCurrentSector();

  for (const [key, entry] of _entries) {
    const inSector = entry.col === currentCol && entry.row === currentRow;

    if (!inSector) {
      // Landmark is not in the current sector — cannot be dock-ready.
      // Emit clear if it was previously flagged.
      if (_prevDockReady.get(key)) {
        _prevDockReady.set(key, false);
        _emitClear(key);
      }
      // No per-frame tick event when landmark is off-sector.
      continue;
    }

    // ── In-sector landmark — compute distance and fire events ──────────────
    const distance  = _uvDistance(rx, ry);
    const dockReady = distance < getEffectiveThreshold();

    // Per-frame proximity tick (always fires for in-sector landmarks)
    _emitTick({ key, distance, dockReady });

    // Threshold-crossing events (fire once per edge, not every frame)
    const wasReady = _prevDockReady.get(key) ?? false;
    const suppressed = performance.now() < _suppressUntil;
    if (dockReady && !wasReady && !suppressed) {
      _prevDockReady.set(key, true);
      _emitReady(key);
    } else if (!dockReady && wasReady) {
      _prevDockReady.set(key, false);
      _emitClear(key);
    }
  }
}

// ─── Public subscription API ───────────────────────────────────────────────────

/**
 * Subscribe to per-frame proximity updates for in-sector landmarks.
 *
 * The callback fires every physics tick that a landmark is in the current
 * sector, receiving the current distance and dock-ready flag.  It does NOT
 * fire for landmarks in other sectors.
 *
 * Keep the callback fast — it runs on the rAF thread.
 *
 * @param fn  Callback receiving `ProximityTickState`.
 * @returns   Unsubscribe function.
 *
 * @example
 * ```ts
 * const unsub = subscribeProximity(({ key, distance, dockReady }) => {
 *   if (dockReady) showDockHint(key);
 * });
 * ```
 */
export function subscribeProximity(fn: ProximityTickListener): () => void {
  _tickListeners.add(fn);
  return () => _tickListeners.delete(fn);
}

/**
 * Subscribe to dock-ready events.
 *
 * Fires **once** when the rocket transitions from outside to inside the
 * `DOCK_THRESHOLD_UV` radius around a landmark.  Will not re-fire until
 * the rocket exits and re-enters the threshold.
 *
 * @param fn  Callback receiving the `ContentSectorKey` of the dock-ready landmark.
 * @returns   Unsubscribe function.
 *
 * @example
 * ```ts
 * const unsub = subscribeDockReady((key) => {
 *   // Show dock prompt for the given content key
 *   setDockTarget(key);
 * });
 * ```
 */
export function subscribeDockReady(fn: DockReadyListener): () => void {
  _readyListeners.add(fn);
  return () => _readyListeners.delete(fn);
}

/**
 * Subscribe to dock-clear events.
 *
 * Fires **once** when the rocket transitions from inside to outside the
 * `DOCK_THRESHOLD_UV` radius, or when the rocket leaves the landmark's sector.
 *
 * @param fn  Callback receiving the `ContentSectorKey` of the cleared landmark.
 * @returns   Unsubscribe function.
 *
 * @example
 * ```ts
 * const unsub = subscribeDockClear((key) => {
 *   // Hide dock prompt
 *   setDockTarget(null);
 * });
 * ```
 */
export function subscribeDockClear(fn: DockClearListener): () => void {
  _clearListeners.add(fn);
  return () => _clearListeners.delete(fn);
}

/**
 * Return the key of the landmark currently in dock-ready state, or `null`.
 *
 * Synchronous getter — safe to call from any context including rAF hot paths.
 * Returns the first dock-ready key in insertion order (`about`, `work`,
 * `contact`); in practice at most one can be dock-ready at a time since
 * only the current sector's landmark is evaluated.
 *
 * @returns  `ContentSectorKey` or `null`.
 */
export function getDockReadyKey(): ContentSectorKey | null {
  for (const [key, ready] of _prevDockReady) {
    if (ready) return key;
  }
  return null;
}

// ─── Test helpers ──────────────────────────────────────────────────────────────

/**
 * Reset all proximity state and clear all subscribers.
 *
 * Intended for use in test teardown only.  Not for production use.
 *
 * @internal
 */
export function _resetProximityStore(): void {
  _tickListeners.clear();
  _readyListeners.clear();
  _clearListeners.clear();
  for (const key of _prevDockReady.keys()) {
    _prevDockReady.set(key, false);
  }
  _isMobile = false;
  _suppressUntil = 0;
}
