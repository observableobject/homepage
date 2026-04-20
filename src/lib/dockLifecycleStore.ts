/**
 * dockLifecycleStore.ts — Dock/undock transition lifecycle events
 *
 * Provides a lightweight pub/sub API for callers to coordinate with the
 * dock overlay's open/close animation lifecycle.  Follows the same
 * module-level singleton pattern used by sectorTransitionStore and
 * sectorAccentStore — zero React dependencies, safe in rAF hot paths.
 *
 * ## Events
 *
 *   transitionStart    — fired when an open or close animation *begins*
 *                        (phase → 'docking' or phase → 'undocking')
 *   transitionComplete — fired when an open or close animation *finishes*
 *                        (CSS opacity transition ends → phase settles to
 *                        'docked' or 'idle')
 *
 * ## Usage
 *
 * ```ts
 * import {
 *   subscribeTransitionStart,
 *   subscribeTransitionComplete,
 * } from '@/lib/dockLifecycleStore';
 *
 * // Pause background simulation while content view is opening.
 * const unsub = subscribeTransitionStart((dir) => {
 *   if (dir === 'open') simulation.pause();
 * });
 *
 * // Re-enable input once overlay has fully closed.
 * const unsub2 = subscribeTransitionComplete((dir) => {
 *   if (dir === 'close') rocketInput.enable();
 * });
 *
 * // Cleanup:
 * unsub();
 * unsub2();
 * ```
 *
 * @module
 */

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Direction of a dock transition.
 *
 *   'open'  — content overlay is appearing   (docking into content sector)
 *   'close' — content overlay is disappearing (undocking back to sim)
 */
export type DockTransitionDirection = 'open' | 'close';

/**
 * Callback type for both lifecycle event subscriptions.
 */
export type DockLifecycleListener = (direction: DockTransitionDirection) => void;

// ─── Internal subscriber sets ─────────────────────────────────────────────────

const _startListeners    = new Set<DockLifecycleListener>();
const _completeListeners = new Set<DockLifecycleListener>();

// ─── Internal emit helpers (used by DockOverlay) ──────────────────────────────

/**
 * Emit a `transitionStart` event.
 *
 * Called by `DockOverlay` when the phase changes to `'docking'` (open) or
 * `'undocking'` (close).  Not intended for external callers.
 *
 * @internal
 */
export function _emitTransitionStart(direction: DockTransitionDirection): void {
  for (const fn of _startListeners) fn(direction);
}

/**
 * Emit a `transitionComplete` event.
 *
 * Called by `DockOverlay` when the CSS opacity transition ends and the phase
 * settles to `'docked'` (open complete) or `'idle'` (close complete).
 * Not intended for external callers.
 *
 * @internal
 */
export function _emitTransitionComplete(direction: DockTransitionDirection): void {
  for (const fn of _completeListeners) fn(direction);
}

// ─── Public subscription API ──────────────────────────────────────────────────

/**
 * Subscribe to `transitionStart` events.
 *
 * The callback fires when a dock or undock animation *begins* — before any
 * visual change is visible.  Use this to prepare state that should be in
 * place for the duration of the animation (e.g. disable rocket input,
 * pre-load content).
 *
 * @param fn  Called with `'open'` when docking starts, `'close'` when
 *            undocking starts.
 * @returns   Unsubscribe function.
 *
 * @example
 * ```ts
 * const unsub = subscribeTransitionStart((dir) => {
 *   console.log('dock transition started:', dir);
 * });
 * // Later:
 * unsub();
 * ```
 */
export function subscribeTransitionStart(fn: DockLifecycleListener): () => void {
  _startListeners.add(fn);
  return () => _startListeners.delete(fn);
}

/**
 * Subscribe to `transitionComplete` events.
 *
 * The callback fires when a dock or undock animation has *fully completed*
 * (CSS opacity transition end).  Use this to trigger state changes that
 * must happen after the visual transition settles (e.g. re-enable rocket
 * controls, hide simulation canvas entirely).
 *
 * @param fn  Called with `'open'` when docking animation ends, `'close'`
 *            when undocking animation ends.
 * @returns   Unsubscribe function.
 *
 * @example
 * ```ts
 * const unsub = subscribeTransitionComplete((dir) => {
 *   if (dir === 'close') rocketInput.resume();
 * });
 * ```
 */
export function subscribeTransitionComplete(fn: DockLifecycleListener): () => void {
  _completeListeners.add(fn);
  return () => _completeListeners.delete(fn);
}

/**
 * Clear all lifecycle subscribers.
 *
 * Intended for use in test teardown to prevent listener leaks between test
 * cases.  Not for use in production code.
 *
 * @internal
 */
export function _clearAllListeners(): void {
  _startListeners.clear();
  _completeListeners.clear();
  _contentKeyListeners.clear();
}

// ─── Active dock content key ──────────────────────────────────────────────────

/** The content key currently shown in the dock overlay, or null when closed. */
let _currentDockContentKey: string | null = null;

type ContentKeyListener = (key: string | null) => void;
const _contentKeyListeners = new Set<ContentKeyListener>();

/** Report which content sector is docking (call with null on undock). */
export function setDockContentKey(key: string | null): void {
  if (_currentDockContentKey === key) return;
  _currentDockContentKey = key;
  for (const fn of _contentKeyListeners) fn(key);
}

/** Snapshot of the currently-open dock content key. */
export function getDockContentKey(): string | null {
  return _currentDockContentKey;
}

/** Subscribe to dock content key changes. */
export function subscribeDockContentKey(fn: ContentKeyListener): () => void {
  _contentKeyListeners.add(fn);
  return () => _contentKeyListeners.delete(fn);
}
