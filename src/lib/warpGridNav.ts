/**
 * warpGridNav.ts — Grid navigation phase-state machine (Sub-AC 2d-iii)
 *
 * Single source of truth for the hyperspace warp navigation lifecycle.
 * Separates two distinct concerns that were previously conflated:
 *
 *   A. Physical sector crossing   — rocket exits viewport edge, position snaps
 *                                   to opposite edge, warp ENTRY animation starts.
 *   B. Sector-index advance       — the official "you are now in sector [col,row]"
 *                                   event that updates fluid params, palette, and
 *                                   sector label — fires at the TUNNEL→EXIT boundary.
 *
 * ─── Phase-state machine ──────────────────────────────────────────────────────
 *
 *   IDLE
 *     │  triggerCrossing(pendingCol, pendingRow)
 *     ▼
 *   ENTRY  [0, ENTRY_MS)
 *     │  after ENTRY_MS
 *     ▼
 *   TUNNEL [ENTRY_MS, ENTRY_MS + TUNNEL_MS)
 *     │  after ENTRY_MS + TUNNEL_MS  ← "TUNNEL→EXIT boundary"
 *     ▼
 *   EXIT   [ENTRY_MS + TUNNEL_MS, TOTAL_MS)
 *     │  after TOTAL_MS
 *     ▼
 *   IDLE
 *
 * ─── Event channels ───────────────────────────────────────────────────────────
 *
 *   subscribeWarpStart(cb)          — fires at crossing (IDLE→ENTRY)
 *                                     cb receives (fromCol, fromRow, toCol, toRow)
 *                                     → start warp animation, freeze rocket
 *
 *   subscribeWarpSectorAdvance(cb)  — fires at TUNNEL→EXIT boundary
 *                                     cb receives (col, row) — the now-entered sector
 *                                     → update fluid params, palette, sector label
 *                                     → unfreeze rocket position
 *                                     → trigger WarpExitMaterialize flash
 *
 *   subscribeWarpComplete(cb)       — fires when EXIT ends (returns to IDLE)
 *                                     cb receives (col, row) — the now-settled sector
 *
 * ─── State accessors ──────────────────────────────────────────────────────────
 *
 *   getCurrentWarpPhase()           — current WarpPhase (IDLE outside transitions)
 *   getPendingSector()              — [col, row] of in-flight destination, or null
 *   getWarpPhaseProgress()          — elapsed / total in the current phase [0,1]
 *
 * ─── Relationship to sectorTransitionStore ────────────────────────────────────
 *
 *   sectorTransitionStore.emitSectorEntry() is still called by RocketOverlay at
 *   physical crossing time — this advances getCurrentSector() immediately so the
 *   next crossing-detection frame uses the correct reference sector.
 *
 *   warpGridNav fires its OWN deferred "sector advance" event at TUNNEL→EXIT,
 *   giving FluidScene and WarpExitMaterialize a clean, phase-aligned trigger.
 *
 *   The two systems are complementary:
 *     sectorTransitionStore  — real-time position tracking (crossing detection)
 *     warpGridNav            — aesthetic sequencing (param tweens, materialize)
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   // In RocketOverlay rAF loop (at physical crossing):
 *   import { triggerCrossing } from '@/lib/warpGridNav';
 *   triggerCrossing(curCol, curRow, nextCol, nextRow);  // origin + destination
 *
 *   // In FluidScene (param tweens):
 *   import { subscribeWarpSectorAdvance } from '@/lib/warpGridNav';
 *   const unsub = subscribeWarpSectorAdvance((col, row) => {
 *     const { fluidParams } = getSectorInfo(col, row);
 *     startParamTween(viscosityRef, viscosityTweenRef, fluidParams.viscosity);
 *   });
 *
 *   // In a renderer (phase polling):
 *   import { getCurrentWarpPhase, getWarpPhaseProgress } from '@/lib/warpGridNav';
 *   const phase    = getCurrentWarpPhase();
 *   const progress = getWarpPhaseProgress();
 *
 * @module
 */

import {
  WarpPhase,
  WARP_PHASE_DURATIONS_MS,
  WARP_TOTAL_DURATION_MS,
} from './warpPhase';

import { GRID_COLS, GRID_ROWS } from './sectorSeed';

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Origin/destination context for an in-flight warp transition.
 *
 * Produced by the navigation state machine at the moment the rocket crosses a
 * sector boundary and consumed by warp transition components (WarpEntryDistortion,
 * WarpExitMaterialize, WarpCanvas) that need both endpoints to compute
 * direction-dependent visual effects (e.g. streak orientation, iris offset,
 * colour gradient from origin palette to destination palette).
 *
 * Available via:
 *   - `getActiveWarpContext()` — zero-overhead accessor for imperative rAF loops
 *   - `subscribeWarpStart(cb)` — destructured from callback args in subscribers
 *   - Props on warp transition components (passed from FluidScene React state)
 */
export interface WarpSectorContext {
  /** Column of the sector the rocket is leaving (0-based, pre-wrap). */
  fromCol: number;
  /** Row of the sector the rocket is leaving (0-based, pre-wrap). */
  fromRow: number;
  /** Column of the sector the rocket is entering (0-based, pre-wrapped). */
  toCol: number;
  /** Row of the sector the rocket is entering (0-based, pre-wrapped). */
  toRow: number;
}

/**
 * Callback fired at physical sector crossing (IDLE→ENTRY).
 *
 * @param fromCol  Origin sector column (the sector the rocket is leaving).
 * @param fromRow  Origin sector row.
 * @param toCol    Destination sector column (pre-wrapped).
 * @param toRow    Destination sector row (pre-wrapped).
 */
export type WarpStartCallback = (
  fromCol: number,
  fromRow: number,
  toCol: number,
  toRow: number,
) => void;

/** Callback fired at TUNNEL→EXIT boundary — official sector-index advance. */
export type WarpSectorAdvanceCallback = (col: number, row: number) => void;

/** Callback fired when the EXIT phase ends and the state returns to IDLE. */
export type WarpCompleteCallback = (col: number, row: number) => void;

// ─── Internal state ───────────────────────────────────────────────────────────

/** Current warp phase — IDLE when no transition is in flight. */
let _phase: WarpPhase = WarpPhase.IDLE;

/** Origin sector for the in-flight transition (sector rocket is leaving). */
let _originCol: number | null = null;
let _originRow: number | null = null;

/** Destination sector for the in-flight transition (null when IDLE). */
let _pendingCol: number | null = null;
let _pendingRow: number | null = null;

/** Wall-clock timestamp when the current phase started (performance.now()). */
let _phaseStartMs = 0;

/** setTimeout handle for the TUNNEL→EXIT advance event. */
let _advanceTimer: ReturnType<typeof setTimeout> | null = null;

/** setTimeout handle for the EXIT→IDLE complete event. */
let _completeTimer: ReturnType<typeof setTimeout> | null = null;

// ─── Subscriber sets ──────────────────────────────────────────────────────────

const _startListeners    = new Set<WarpStartCallback>();
const _advanceListeners  = new Set<WarpSectorAdvanceCallback>();
const _completeListeners = new Set<WarpCompleteCallback>();

// ─── Internal helpers ─────────────────────────────────────────────────────────

/** Clear all pending timers without modifying state. */
function _clearTimers(): void {
  if (_advanceTimer !== null) {
    clearTimeout(_advanceTimer);
    _advanceTimer = null;
  }
  if (_completeTimer !== null) {
    clearTimeout(_completeTimer);
    _completeTimer = null;
  }
}

/** Reset to IDLE state. */
function _resetToIdle(): void {
  _phase       = WarpPhase.IDLE;
  _originCol   = null;
  _originRow   = null;
  _pendingCol  = null;
  _pendingRow  = null;
  _phaseStartMs = 0;
  _clearTimers();
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Trigger a sector crossing and start the warp phase-state machine.
 *
 * Call this when the rocket physically crosses a viewport boundary, passing
 * the destination sector coordinates.
 *
 * Immediately:
 *   - Cancels any in-flight transition (allows rapid sector hops).
 *   - Advances internal phase to ENTRY.
 *   - Fires all `subscribeWarpStart` callbacks.
 *
 * After ENTRY + TUNNEL duration (TUNNEL→EXIT boundary):
 *   - Advances internal phase to EXIT.
 *   - Fires all `subscribeWarpSectorAdvance` callbacks.
 *
 * After TOTAL duration:
 *   - Returns to IDLE.
 *   - Fires all `subscribeWarpComplete` callbacks.
 *
 * @param fromCol  Origin sector column (sector the rocket is leaving).
 * @param fromRow  Origin sector row.
 * @param col      Destination sector column (pre-wrapped by sectorTransitionStore).
 * @param row      Destination sector row   (pre-wrapped by sectorTransitionStore).
 */
export function triggerCrossing(fromCol: number, fromRow: number, col: number, row: number): void {
  // Cancel any in-flight timers from a previous transition
  _clearTimers();

  // Advance to ENTRY
  _phase        = WarpPhase.ENTRY;
  _originCol    = fromCol;
  _originRow    = fromRow;
  _pendingCol   = col;
  _pendingRow   = row;
  _phaseStartMs = typeof performance !== 'undefined' ? performance.now() : 0;

  // Fire IDLE→ENTRY event synchronously (origin + destination)
  for (const fn of _startListeners) {
    try { fn(fromCol, fromRow, col, row); } catch (e) {
      if (process.env.NODE_ENV !== 'production') console.error('[warpGridNav] warpStart callback threw:', e);
    }
  }

  // ── Schedule TUNNEL→EXIT advance ────────────────────────────────────────
  const advanceDelayMs =
    WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
    WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];

  _advanceTimer = setTimeout(() => {
    _advanceTimer = null;
    _phase        = WarpPhase.EXIT;
    _phaseStartMs = typeof performance !== 'undefined' ? performance.now() : 0;

    // Fire TUNNEL→EXIT event (official sector-index advance)
    for (const fn of _advanceListeners) {
      try { fn(col, row); } catch (e) {
        if (process.env.NODE_ENV !== 'production') console.error('[warpGridNav] sectorAdvance callback threw:', e);
      }
    }

    // ── Schedule EXIT→IDLE complete ────────────────────────────────────────
    _completeTimer = setTimeout(() => {
      _completeTimer = null;

      const settledCol = col;
      const settledRow = row;
      _resetToIdle();

      // Fire EXIT→IDLE event
      for (const fn of _completeListeners) {
        try { fn(settledCol, settledRow); } catch (e) {
          if (process.env.NODE_ENV !== 'production') console.error('[warpGridNav] warpComplete callback threw:', e);
        }
      }
    }, WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT]);
  }, advanceDelayMs);
}

/**
 * Cancel any in-flight warp transition and return to IDLE immediately.
 *
 * Does NOT fire the advance or complete callbacks — this is a hard abort.
 * Safe to call when already IDLE (no-op).
 */
export function cancelWarp(): void {
  _resetToIdle();
}

// ─── State accessors ──────────────────────────────────────────────────────────

/**
 * Get the current warp phase.
 *
 * Returns `WarpPhase.IDLE` when no transition is in flight.
 * Returns `WarpPhase.ENTRY | TUNNEL | EXIT` during a transition.
 *
 * Note: TUNNEL is synthesised from the timer schedule — after ENTRY
 * elapses but before the advance timer fires, the state machine internally
 * tracks TUNNEL-equivalent time.  The ENTRY phase timer is implicit
 * (the phase starts at ENTRY, the advance fires at ENTRY+TUNNEL).
 *
 * For renderer use, `WarpPhase.ENTRY` and `WarpPhase.TUNNEL` can be
 * distinguished by comparing elapsed time against ENTRY_MS:
 *
 * ```ts
 * const phase    = getCurrentWarpPhase();
 * const progress = getWarpPhaseProgress();
 * // If phase === WarpPhase.ENTRY and elapsed > ENTRY_MS → we're in TUNNEL
 * ```
 *
 * The three visible phases (ENTRY, TUNNEL, EXIT) are returned faithfully:
 *   - ENTRY:  advanceTimer pending, elapsed < ENTRY_MS
 *   - TUNNEL: advanceTimer pending, elapsed ≥ ENTRY_MS
 *   - EXIT:   completeTimer pending
 *   - IDLE:   no timers
 */
export function getCurrentWarpPhase(): WarpPhase {
  if (_phase === WarpPhase.ENTRY && _advanceTimer !== null) {
    // Check if we're actually in the TUNNEL sub-phase of the ENTRY→EXIT wait
    const elapsed = typeof performance !== 'undefined' ? performance.now() - _phaseStartMs : 0;
    if (elapsed >= WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY]) {
      return WarpPhase.TUNNEL;
    }
  }
  return _phase;
}

/**
 * Get the origin sector for the in-flight transition (the sector the rocket
 * is leaving / has just left).
 *
 * Returns `null` when IDLE.
 */
export function getOriginSector(): readonly [number, number] | null {
  if (_originCol === null || _originRow === null) return null;
  return [_originCol, _originRow] as const;
}

/**
 * Get the destination sector for the in-flight transition.
 *
 * Returns `null` when IDLE.
 */
export function getPendingSector(): readonly [number, number] | null {
  if (_pendingCol === null || _pendingRow === null) return null;
  return [_pendingCol, _pendingRow] as const;
}

/**
 * Get the elapsed progress within the current phase, normalised to [0, 1].
 *
 * Returns 0 when IDLE.  Clamped to [0, 1] to guard against timer imprecision.
 */
export function getWarpPhaseProgress(): number {
  if (_phase === WarpPhase.IDLE) return 0;
  const elapsed  = typeof performance !== 'undefined' ? performance.now() - _phaseStartMs : 0;
  const duration = WARP_PHASE_DURATIONS_MS[
    _phase as WarpPhase.ENTRY | WarpPhase.TUNNEL | WarpPhase.EXIT
  ] ?? WARP_TOTAL_DURATION_MS;
  return Math.min(1, Math.max(0, elapsed / duration));
}

/**
 * True while any non-IDLE phase is running.
 */
export function isWarpActive(): boolean {
  return _phase !== WarpPhase.IDLE;
}

/**
 * Get the full origin/destination context for the in-flight warp transition.
 *
 * Returns a {@link WarpSectorContext} while any non-IDLE phase is active —
 * i.e. from the moment `triggerCrossing()` is called until `_resetToIdle()`
 * clears the state (after EXIT completes).
 *
 * Returns `null` when IDLE.
 *
 * Designed for use in:
 *   - Imperative rAF loops inside warp effect renderers that need zero-overhead
 *     polling without subscribing to the event stream.
 *   - React state initialisation when a subscriber receives the warpStart event
 *     but the component also needs a pull-based accessor.
 *
 * @example
 * // In a rAF tick inside WarpEntryDistortion:
 * const ctx = getActiveWarpContext();
 * if (ctx) {
 *   const dx = ctx.toCol - ctx.fromCol;
 *   const dy = ctx.toRow - ctx.fromRow;
 *   const angle = Math.atan2(dy, dx);
 *   // ... direction-dependent streak orientation ...
 * }
 */
export function getActiveWarpContext(): WarpSectorContext | null {
  if (_originCol === null || _originRow === null ||
      _pendingCol === null || _pendingRow === null) {
    return null;
  }
  return {
    fromCol: _originCol,
    fromRow: _originRow,
    toCol:   _pendingCol,
    toRow:   _pendingRow,
  };
}

// ─── Subscription API ─────────────────────────────────────────────────────────

/**
 * Subscribe to the warp-start event (physical crossing → IDLE→ENTRY).
 *
 * Fired synchronously at the moment the rocket crosses a sector boundary.
 * Use to start the warp animation sequence.
 *
 * @param fn  Callback receives (col, row) of the destination sector.
 * @returns   Unsubscribe function.
 *
 * @example
 * const unsub = subscribeWarpStart((fromCol, fromRow, toCol, toRow) => {
 *   console.log(`Warp: [${fromCol},${fromRow}] → [${toCol},${toRow}]`);
 *   warp.start(); // useWarpTransition rAF sequence
 * });
 */
export function subscribeWarpStart(fn: WarpStartCallback): () => void {
  _startListeners.add(fn);
  return () => _startListeners.delete(fn);
}

/**
 * Subscribe to the sector-advance event (TUNNEL→EXIT boundary).
 *
 * Fired after ENTRY + TUNNEL duration has elapsed, at the moment the EXIT
 * phase begins.  This is the "official" sector-index advance — the rocket
 * has arrived in the new sector and the materialize effect is beginning.
 *
 * Use to update fluid simulation parameters, sector palette, and sector label.
 * Also use to trigger the WarpExitMaterialize iris-open flash.
 *
 * Fires `WARP_PHASE_DURATIONS_MS[ENTRY] + WARP_PHASE_DURATIONS_MS[TUNNEL]`
 * milliseconds after `triggerCrossing()`.
 *
 * @param fn  Callback receives (col, row) of the now-entered sector.
 * @returns   Unsubscribe function.
 *
 * @example
 * const unsub = subscribeWarpSectorAdvance((col, row) => {
 *   const { fluidParams } = getSectorInfo(col, row);
 *   startParamTween(viscosityRef, viscosityTweenRef, fluidParams.viscosity);
 * });
 */
export function subscribeWarpSectorAdvance(fn: WarpSectorAdvanceCallback): () => void {
  _advanceListeners.add(fn);
  return () => _advanceListeners.delete(fn);
}

/**
 * Subscribe to the warp-complete event (EXIT→IDLE).
 *
 * Fired after the full ENTRY + TUNNEL + EXIT duration has elapsed.
 * Use for any post-warp cleanup or analytics.
 *
 * @param fn  Callback receives (col, row) of the settled sector.
 * @returns   Unsubscribe function.
 *
 * @example
 * const unsub = subscribeWarpComplete((col, row) => {
 *   console.log('Landed in sector', col, row);
 * });
 */
export function subscribeWarpComplete(fn: WarpCompleteCallback): () => void {
  _completeListeners.add(fn);
  return () => _completeListeners.delete(fn);
}

// ─── Traversal vector ─────────────────────────────────────────────────────────

/**
 * Compute the shortest-path traversal vector for a warp transition.
 *
 * Returns the signed step count in each dimension after applying wraparound
 * normalisation.  For example, stepping from col=4 to col=0 on a 5-wide grid
 * is a +1 step (wrapping forward), not a −4 step.
 *
 * The result is the traversal direction in grid-space, NOT normalised to unit
 * length — diagonal hops will have `|dx| = |dy| = 1` or more.  Callers that
 * need a unit vector should normalise: `len = Math.sqrt(dx*dx + dy*dy) || 1`.
 *
 * @param ctx  Origin/destination context from `getActiveWarpContext()` or
 *             a `subscribeWarpStart` callback.
 * @returns    `{ dx, dy }` — signed grid steps, wraparound-normalised.
 *
 * @example
 * const { dx, dy } = warpTraversalVector(ctx);
 * const len = Math.sqrt(dx * dx + dy * dy) || 1;
 * const nx  = dx / len;   // unit direction X
 * const ny  = dy / len;   // unit direction Y
 */
export function warpTraversalVector(
  ctx: WarpSectorContext,
): { dx: number; dy: number } {
  let dx = ctx.toCol - ctx.fromCol;
  let dy = ctx.toRow - ctx.fromRow;

  // Take the shortest path across the wraparound boundary.
  // If the raw delta is more than half the grid width/height, wrapping the
  // other direction is shorter.
  if (dx >  GRID_COLS / 2) dx -= GRID_COLS;
  if (dx < -GRID_COLS / 2) dx += GRID_COLS;
  if (dy >  GRID_ROWS / 2) dy -= GRID_ROWS;
  if (dy < -GRID_ROWS / 2) dy += GRID_ROWS;

  return { dx, dy };
}

// ─── Test helpers (not exported to consumers) ─────────────────────────────────
// Exposed via a named export so unit tests can reset module-level state between
// test cases without re-importing the module.

/**
 * Reset all internal state to IDLE and clear all subscribers.
 *
 * FOR TESTING ONLY — do not call in production code.
 */
export function __resetForTest(): void {
  _clearTimers();
  _phase        = WarpPhase.IDLE;
  _originCol    = null;
  _originRow    = null;
  _pendingCol   = null;
  _pendingRow   = null;
  _phaseStartMs = 0;
  _startListeners.clear();
  _advanceListeners.clear();
  _completeListeners.clear();
}
