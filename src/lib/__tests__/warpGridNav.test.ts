/**
 * warpGridNav.test.ts — Unit tests for the grid navigation phase-state machine.
 *
 * Coverage:
 *   - triggerCrossing fires warpStart subscribers synchronously with origin+dest
 *   - triggerCrossing sets phase to ENTRY immediately
 *   - getOriginSector returns the sector the rocket is leaving
 *   - getPendingSector returns destination sector during transition
 *   - subscribeWarpSectorAdvance fires after ENTRY + TUNNEL ms
 *   - subscribeWarpComplete fires after TOTAL_DURATION ms
 *   - Rapid re-trigger cancels previous advance timer (no double-fire)
 *   - cancelWarp resets to IDLE without firing advance/complete
 *   - getCurrentWarpPhase: ENTRY → TUNNEL after ENTRY_MS → EXIT after advance
 *   - Unsubscribe functions remove callbacks
 *   - Error in callback does not block remaining callbacks (dev mode guard)
 *   - isWarpActive returns false when IDLE, true during any active phase
 *   - warpTraversalVector: correct direction for axis-aligned and diagonal hops
 *   - warpTraversalVector: shortest-path wraparound normalisation
 *   - AC8: wraparound traversal vector identical to equivalent normal crossing (normalized + unnormalized coords)
 *   - AC8: triggerCrossing + getActiveWarpContext pipeline works for unnormalized wraparound coords
 *   - AC8: warp phase timing advances identically for wraparound vs normal crossing
 */

import {
  triggerCrossing,
  cancelWarp,
  subscribeWarpStart,
  subscribeWarpSectorAdvance,
  subscribeWarpComplete,
  getCurrentWarpPhase,
  getOriginSector,
  getPendingSector,
  getWarpPhaseProgress,
  getActiveWarpContext,
  isWarpActive,
  warpTraversalVector,
  __resetForTest,
} from '../warpGridNav';

import {
  WarpPhase,
  WARP_PHASE_DURATIONS_MS,
  WARP_TOTAL_DURATION_MS,
} from '../warpPhase';

// ─── Setup ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  jest.useFakeTimers();
  __resetForTest();
});

afterEach(() => {
  jest.useRealTimers();
  __resetForTest();
});

// ─── subscribeWarpStart ────────────────────────────────────────────────────────

describe('subscribeWarpStart', () => {
  it('fires synchronously at triggerCrossing with origin + destination', () => {
    const cb = jest.fn();
    subscribeWarpStart(cb);
    triggerCrossing(2, 2, 3, 1);
    expect(cb).toHaveBeenCalledTimes(1);
    // callback receives (fromCol, fromRow, toCol, toRow)
    expect(cb).toHaveBeenCalledWith(2, 2, 3, 1);
  });

  it('fires multiple subscribers', () => {
    const a = jest.fn();
    const b = jest.fn();
    subscribeWarpStart(a);
    subscribeWarpStart(b);
    triggerCrossing(2, 2, 0, 0);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe removes the callback', () => {
    const cb = jest.fn();
    const unsub = subscribeWarpStart(cb);
    unsub();
    triggerCrossing(2, 2, 1, 2);
    expect(cb).not.toHaveBeenCalled();
  });

  it('does not fire advance/complete at crossing time', () => {
    const advance  = jest.fn();
    const complete = jest.fn();
    subscribeWarpSectorAdvance(advance);
    subscribeWarpComplete(complete);
    triggerCrossing(1, 2, 2, 2);
    expect(advance).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('passes correct origin and destination coordinates separately', () => {
    const received: number[][] = [];
    subscribeWarpStart((fromCol, fromRow, toCol, toRow) => {
      received.push([fromCol, fromRow, toCol, toRow]);
    });
    triggerCrossing(0, 2, 4, 2); // wrapping left: from [0,2] to [4,2]
    expect(received).toEqual([[0, 2, 4, 2]]);
  });
});

// ─── Phase state after triggerCrossing ────────────────────────────────────────

describe('getCurrentWarpPhase after triggerCrossing', () => {
  it('is ENTRY immediately after triggerCrossing', () => {
    triggerCrossing(2, 2, 1, 0);
    expect(getCurrentWarpPhase()).toBe(WarpPhase.ENTRY);
  });

  it('is TUNNEL after ENTRY_MS elapses', () => {
    triggerCrossing(2, 2, 1, 0);
    jest.advanceTimersByTime(WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY]);
    // Still before the advance fires (ENTRY + TUNNEL not yet elapsed)
    expect(getCurrentWarpPhase()).toBe(WarpPhase.TUNNEL);
  });

  it('is EXIT after advance fires', () => {
    triggerCrossing(2, 2, 2, 3);
    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs);
    expect(getCurrentWarpPhase()).toBe(WarpPhase.EXIT);
  });

  it('is IDLE after total duration elapses', () => {
    triggerCrossing(2, 2, 0, 4);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(getCurrentWarpPhase()).toBe(WarpPhase.IDLE);
  });
});

// ─── isWarpActive ─────────────────────────────────────────────────────────────

describe('isWarpActive', () => {
  it('is false initially', () => {
    expect(isWarpActive()).toBe(false);
  });

  it('is true immediately after triggerCrossing', () => {
    triggerCrossing(2, 2, 3, 3);
    expect(isWarpActive()).toBe(true);
  });

  it('is false after total duration', () => {
    triggerCrossing(2, 2, 3, 3);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(isWarpActive()).toBe(false);
  });
});

// ─── getOriginSector ──────────────────────────────────────────────────────────

describe('getOriginSector', () => {
  it('returns null when IDLE', () => {
    expect(getOriginSector()).toBeNull();
  });

  it('returns [fromCol, fromRow] immediately after triggerCrossing', () => {
    triggerCrossing(1, 3, 2, 3);
    expect(getOriginSector()).toEqual([1, 3]);
  });

  it('tracks a different origin from the destination', () => {
    triggerCrossing(0, 2, 4, 2); // wrapped left crossing
    expect(getOriginSector()).toEqual([0, 2]);
    expect(getPendingSector()).toEqual([4, 2]);
  });

  it('updates origin on rapid re-trigger', () => {
    triggerCrossing(2, 2, 3, 2);
    jest.advanceTimersByTime(50);
    triggerCrossing(3, 2, 4, 2); // new crossing from new origin
    expect(getOriginSector()).toEqual([3, 2]);
    expect(getPendingSector()).toEqual([4, 2]);
  });

  it('returns null after transition completes', () => {
    triggerCrossing(2, 2, 3, 2);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(getOriginSector()).toBeNull();
  });

  it('returns null after cancelWarp', () => {
    triggerCrossing(0, 0, 1, 0);
    cancelWarp();
    expect(getOriginSector()).toBeNull();
  });
});

// ─── getPendingSector ─────────────────────────────────────────────────────────

describe('getPendingSector', () => {
  it('returns null when IDLE', () => {
    expect(getPendingSector()).toBeNull();
  });

  it('returns [col, row] during transition', () => {
    triggerCrossing(2, 2, 4, 2);
    expect(getPendingSector()).toEqual([4, 2]);
  });

  it('returns null after transition completes', () => {
    triggerCrossing(2, 2, 4, 2);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(getPendingSector()).toBeNull();
  });
});

// ─── subscribeWarpSectorAdvance ───────────────────────────────────────────────

describe('subscribeWarpSectorAdvance', () => {
  it('does not fire before advance delay', () => {
    const cb = jest.fn();
    subscribeWarpSectorAdvance(cb);
    triggerCrossing(2, 2, 1, 3);

    // Advance by ENTRY_MS — still in TUNNEL, not yet fired
    jest.advanceTimersByTime(WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY]);
    expect(cb).not.toHaveBeenCalled();
  });

  it('fires at ENTRY + TUNNEL boundary', () => {
    const cb = jest.fn();
    subscribeWarpSectorAdvance(cb);
    triggerCrossing(2, 2, 1, 3);

    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs);

    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(1, 3);
  });

  it('fires with the correct sector coordinates', () => {
    const cb = jest.fn();
    subscribeWarpSectorAdvance(cb);
    triggerCrossing(2, 2, 0, 4);

    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs);

    expect(cb).toHaveBeenCalledWith(0, 4);
  });

  it('unsubscribe prevents callback from firing', () => {
    const cb = jest.fn();
    const unsub = subscribeWarpSectorAdvance(cb);
    unsub();
    triggerCrossing(2, 2, 2, 2);

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).not.toHaveBeenCalled();
  });

  it('fires multiple subscribers at advance boundary', () => {
    const a = jest.fn();
    const b = jest.fn();
    subscribeWarpSectorAdvance(a);
    subscribeWarpSectorAdvance(b);
    triggerCrossing(2, 2, 3, 0);

    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs);

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});

// ─── subscribeWarpComplete ────────────────────────────────────────────────────

describe('subscribeWarpComplete', () => {
  it('fires after total duration', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    triggerCrossing(2, 2, 2, 1);

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(2, 1);
  });

  it('does not fire before total duration', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    triggerCrossing(2, 2, 2, 1);

    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs); // only up to EXIT start
    expect(cb).not.toHaveBeenCalled();
  });

  it('unsubscribe prevents callback', () => {
    const cb = jest.fn();
    const unsub = subscribeWarpComplete(cb);
    unsub();
    triggerCrossing(2, 2, 0, 0);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).not.toHaveBeenCalled();
  });
});

// ─── Rapid re-trigger / cancellation ─────────────────────────────────────────

describe('rapid re-trigger', () => {
  it('cancels previous advance timer and fires once with new coords', () => {
    const cb = jest.fn();
    subscribeWarpSectorAdvance(cb);

    triggerCrossing(2, 2, 1, 0);
    jest.advanceTimersByTime(100); // partial ENTRY
    triggerCrossing(1, 0, 2, 0); // re-trigger before advance fired

    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs);

    // Should have fired exactly once, with the SECOND crossing's coords
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(2, 0);
  });

  it('fires start callback for each trigger with correct origin+dest', () => {
    const startCb = jest.fn();
    subscribeWarpStart(startCb);

    triggerCrossing(2, 2, 0, 1);
    triggerCrossing(0, 1, 1, 1);

    expect(startCb).toHaveBeenCalledTimes(2);
    expect(startCb).toHaveBeenNthCalledWith(1, 2, 2, 0, 1);
    expect(startCb).toHaveBeenNthCalledWith(2, 0, 1, 1, 1);
  });

  it('complete fires with final sector after re-trigger', () => {
    const complete = jest.fn();
    subscribeWarpComplete(complete);

    triggerCrossing(2, 2, 0, 0);
    jest.advanceTimersByTime(50); // partial
    triggerCrossing(0, 0, 4, 4); // re-trigger

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);

    // Only one complete, for the second sector
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(4, 4);
  });
});

// ─── cancelWarp ───────────────────────────────────────────────────────────────

describe('cancelWarp', () => {
  it('returns to IDLE immediately', () => {
    triggerCrossing(2, 2, 1, 1);
    cancelWarp();
    expect(getCurrentWarpPhase()).toBe(WarpPhase.IDLE);
    expect(isWarpActive()).toBe(false);
  });

  it('does NOT fire advance callback', () => {
    const advance = jest.fn();
    subscribeWarpSectorAdvance(advance);
    triggerCrossing(2, 2, 2, 2);
    cancelWarp();
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(advance).not.toHaveBeenCalled();
  });

  it('does NOT fire complete callback', () => {
    const complete = jest.fn();
    subscribeWarpComplete(complete);
    triggerCrossing(2, 2, 2, 2);
    cancelWarp();
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(complete).not.toHaveBeenCalled();
  });

  it('clears getPendingSector', () => {
    triggerCrossing(2, 2, 3, 3);
    cancelWarp();
    expect(getPendingSector()).toBeNull();
  });

  it('clears getOriginSector', () => {
    triggerCrossing(2, 2, 3, 3);
    cancelWarp();
    expect(getOriginSector()).toBeNull();
  });

  it('is safe to call when already IDLE', () => {
    expect(() => cancelWarp()).not.toThrow();
  });
});

// ─── Error isolation ──────────────────────────────────────────────────────────

describe('callback error isolation', () => {
  it('error in one warpStart callback does not block others', () => {
    const good = jest.fn();
    subscribeWarpStart(() => { throw new Error('boom'); });
    subscribeWarpStart(good);
    expect(() => triggerCrossing(2, 2, 0, 0)).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('error in one sectorAdvance callback does not block others', () => {
    const good = jest.fn();
    subscribeWarpSectorAdvance(() => { throw new Error('boom'); });
    subscribeWarpSectorAdvance(good);
    triggerCrossing(2, 2, 0, 0);

    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    expect(() => jest.advanceTimersByTime(advanceMs)).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
  });
});

// ─── getWarpPhaseProgress ─────────────────────────────────────────────────────

describe('getWarpPhaseProgress', () => {
  it('returns 0 when IDLE', () => {
    expect(getWarpPhaseProgress()).toBe(0);
  });

  it('returns value between 0 and 1 during transition', () => {
    triggerCrossing(2, 2, 1, 1);
    jest.advanceTimersByTime(50);
    const p = getWarpPhaseProgress();
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThanOrEqual(1);
  });
});

// ─── warpTraversalVector (Sub-AC 3c-ii) ───────────────────────────────────────

describe('warpTraversalVector', () => {
  it('returns correct direction for a rightward hop', () => {
    const v = warpTraversalVector({ fromCol: 2, fromRow: 2, toCol: 3, toRow: 2 });
    expect(v.dx).toBe(1);
    expect(v.dy).toBe(0);
  });

  it('returns correct direction for a leftward hop', () => {
    const v = warpTraversalVector({ fromCol: 3, fromRow: 2, toCol: 2, toRow: 2 });
    expect(v.dx).toBe(-1);
    expect(v.dy).toBe(0);
  });

  it('returns correct direction for an upward hop', () => {
    const v = warpTraversalVector({ fromCol: 2, fromRow: 2, toCol: 2, toRow: 1 });
    expect(v.dx).toBe(0);
    expect(v.dy).toBe(-1);
  });

  it('returns correct direction for a downward hop', () => {
    const v = warpTraversalVector({ fromCol: 2, fromRow: 2, toCol: 2, toRow: 3 });
    expect(v.dx).toBe(0);
    expect(v.dy).toBe(1);
  });

  it('returns correct direction for a diagonal hop', () => {
    const v = warpTraversalVector({ fromCol: 1, fromRow: 1, toCol: 2, toRow: 2 });
    expect(v.dx).toBe(1);
    expect(v.dy).toBe(1);
  });

  it('takes the short wraparound path: col 4→0 is +1 not -4', () => {
    const v = warpTraversalVector({ fromCol: 4, fromRow: 2, toCol: 0, toRow: 2 });
    expect(v.dx).toBe(1);  // +1 (wrap forward) not -4
    expect(v.dy).toBe(0);
  });

  it('takes the short wraparound path: col 0→4 is -1 not +4', () => {
    const v = warpTraversalVector({ fromCol: 0, fromRow: 2, toCol: 4, toRow: 2 });
    expect(v.dx).toBe(-1); // -1 (wrap backward) not +4
    expect(v.dy).toBe(0);
  });

  it('takes the short wraparound path: row 4→0 is +1 not -4', () => {
    const v = warpTraversalVector({ fromCol: 2, fromRow: 4, toCol: 2, toRow: 0 });
    expect(v.dx).toBe(0);
    expect(v.dy).toBe(1);  // +1 (wrap down) not -4
  });

  it('takes the short wraparound path: row 0→4 is -1 not +4', () => {
    const v = warpTraversalVector({ fromCol: 2, fromRow: 0, toCol: 2, toRow: 4 });
    expect(v.dx).toBe(0);
    expect(v.dy).toBe(-1); // -1 (wrap up) not +4
  });

  it('handles same-sector (zero-vector) without NaN', () => {
    const v = warpTraversalVector({ fromCol: 2, fromRow: 2, toCol: 2, toRow: 2 });
    expect(v.dx).toBe(0);
    expect(v.dy).toBe(0);
  });

  // ── AC 8: Wraparound crossings are visually identical to normal crossings ──
  //
  // RocketOverlay sends UNNORMALIZED coordinates when the rocket crosses a grid
  // edge: e.g. col 4 + dCol +1 = toCol 5 (not yet wrapped to 0).  These tests
  // verify that warpTraversalVector produces the same shortest-path direction
  // for the unnormalized form as it does for equivalent normal crossings —
  // guaranteeing that barrel distortion, chromatic aberration, and iris-open
  // effects are visually identical regardless of whether the grid edge was crossed.

  it('AC8 — unnormalized right-wrap (toCol=5) gives same vector as normal rightward hop', () => {
    // RocketOverlay sends triggerCrossing(4, 2, 5, 2) on a right-edge wrap.
    // This must produce dx=+1, identical to a normal [2,2]→[3,2] crossing.
    const wrapV   = warpTraversalVector({ fromCol: 4, fromRow: 2, toCol: 5, toRow: 2 });
    const normalV = warpTraversalVector({ fromCol: 2, fromRow: 2, toCol: 3, toRow: 2 });
    expect(wrapV.dx).toBe(normalV.dx);  // both +1
    expect(wrapV.dy).toBe(normalV.dy);  // both 0
  });

  it('AC8 — unnormalized left-wrap (toCol=-1) gives same vector as normal leftward hop', () => {
    // RocketOverlay sends triggerCrossing(0, 2, -1, 2) on a left-edge wrap.
    // This must produce dx=-1, identical to a normal [3,2]→[2,2] crossing.
    const wrapV   = warpTraversalVector({ fromCol: 0, fromRow: 2, toCol: -1, toRow: 2 });
    const normalV = warpTraversalVector({ fromCol: 3, fromRow: 2, toCol: 2, toRow: 2 });
    expect(wrapV.dx).toBe(normalV.dx);  // both -1
    expect(wrapV.dy).toBe(normalV.dy);  // both 0
  });

  it('AC8 — unnormalized top-wrap (toRow=-1) gives same vector as normal upward hop', () => {
    // RocketOverlay sends triggerCrossing(2, 0, 2, -1) on a top-edge wrap.
    // (row -1 when flying upward from row 0 — row decrements when going up)
    const wrapV   = warpTraversalVector({ fromCol: 2, fromRow: 0, toCol: 2, toRow: -1 });
    const normalV = warpTraversalVector({ fromCol: 2, fromRow: 3, toCol: 2, toRow: 2 });
    expect(wrapV.dx).toBe(normalV.dx);  // both 0
    expect(wrapV.dy).toBe(normalV.dy);  // both -1
  });

  it('AC8 — unnormalized bottom-wrap (toRow=5) gives same vector as normal downward hop', () => {
    // RocketOverlay sends triggerCrossing(2, 4, 2, 5) on a bottom-edge wrap.
    const wrapV   = warpTraversalVector({ fromCol: 2, fromRow: 4, toCol: 2, toRow: 5 });
    const normalV = warpTraversalVector({ fromCol: 2, fromRow: 2, toCol: 2, toRow: 3 });
    expect(wrapV.dx).toBe(normalV.dx);  // both 0
    expect(wrapV.dy).toBe(normalV.dy);  // both +1
  });
});

// ── AC 8: Wraparound crossing end-to-end parity ────────────────────────────────
//
// Verifies that the full triggerCrossing → subscriber → getActiveWarpContext
// pipeline behaves identically for wraparound crossings as for normal crossings:
//   - warpStart fires with the raw (possibly unnormalized) from/to coords
//   - getActiveWarpContext returns a valid context
//   - warpTraversalVector on that context produces the correct shortest-path vector

describe('AC8 — wraparound crossing pipeline parity', () => {
  it('triggerCrossing with unnormalized right-wrap (4→5) fires warpStart', () => {
    const cb = jest.fn();
    subscribeWarpStart(cb);
    // Simulate RocketOverlay crossing from col 4 to col 5 (right-edge wrap)
    triggerCrossing(4, 2, 5, 2);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(4, 2, 5, 2);
  });

  it('getActiveWarpContext is non-null during unnormalized right-wrap', () => {
    triggerCrossing(4, 2, 5, 2);
    const ctx = getActiveWarpContext();
    expect(ctx).not.toBeNull();
  });

  it('warpTraversalVector from getActiveWarpContext during right-wrap == normal rightward', () => {
    // Wraparound: col 4 → col 5 (unnormalized)
    triggerCrossing(4, 2, 5, 2);
    const wrapCtx = getActiveWarpContext()!;
    const wrapV   = warpTraversalVector(wrapCtx);

    __resetForTest();

    // Normal: col 2 → col 3
    triggerCrossing(2, 2, 3, 2);
    const normalCtx = getActiveWarpContext()!;
    const normalV   = warpTraversalVector(normalCtx);

    expect(wrapV.dx).toBe(normalV.dx);  // both +1
    expect(wrapV.dy).toBe(normalV.dy);  // both 0
  });

  it('triggerCrossing with unnormalized left-wrap (0→-1) fires warpStart', () => {
    const cb = jest.fn();
    subscribeWarpStart(cb);
    triggerCrossing(0, 2, -1, 2);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(0, 2, -1, 2);
  });

  it('warpTraversalVector from getActiveWarpContext during left-wrap == normal leftward', () => {
    triggerCrossing(0, 2, -1, 2);
    const wrapCtx = getActiveWarpContext()!;
    const wrapV   = warpTraversalVector(wrapCtx);

    __resetForTest();

    triggerCrossing(3, 2, 2, 2);
    const normalCtx = getActiveWarpContext()!;
    const normalV   = warpTraversalVector(normalCtx);

    expect(wrapV.dx).toBe(normalV.dx);  // both -1
    expect(wrapV.dy).toBe(normalV.dy);  // both 0
  });

  it('warpTraversalVector from getActiveWarpContext during top-wrap == normal upward', () => {
    // Flying upward from row 0 → row -1 (unnormalized)
    triggerCrossing(2, 0, 2, -1);
    const wrapCtx = getActiveWarpContext()!;
    const wrapV   = warpTraversalVector(wrapCtx);

    __resetForTest();

    triggerCrossing(2, 3, 2, 2);
    const normalCtx = getActiveWarpContext()!;
    const normalV   = warpTraversalVector(normalCtx);

    expect(wrapV.dx).toBe(normalV.dx);  // both 0
    expect(wrapV.dy).toBe(normalV.dy);  // both -1
  });

  it('warpTraversalVector from getActiveWarpContext during bottom-wrap == normal downward', () => {
    // Flying downward from row 4 → row 5 (unnormalized)
    triggerCrossing(2, 4, 2, 5);
    const wrapCtx = getActiveWarpContext()!;
    const wrapV   = warpTraversalVector(wrapCtx);

    __resetForTest();

    triggerCrossing(2, 2, 2, 3);
    const normalCtx = getActiveWarpContext()!;
    const normalV   = warpTraversalVector(normalCtx);

    expect(wrapV.dx).toBe(normalV.dx);  // both 0
    expect(wrapV.dy).toBe(normalV.dy);  // both +1
  });

  it('warp phase advances identically for wraparound vs normal crossing', () => {
    // Wraparound: verify timing phase state machine works identically
    const advanceCb = jest.fn();
    const completeCb = jest.fn();
    subscribeWarpSectorAdvance(advanceCb);
    subscribeWarpComplete(completeCb);

    triggerCrossing(4, 2, 5, 2); // right-edge wrap

    expect(advanceCb).not.toHaveBeenCalled();
    expect(completeCb).not.toHaveBeenCalled();

    const entryMs  = WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY];
    const tunnelMs = WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    const exitMs   = WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT];
    jest.advanceTimersByTime(entryMs + tunnelMs);
    expect(advanceCb).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(exitMs);
    expect(completeCb).toHaveBeenCalledTimes(1);
  });
});
