/**
 * warpGridNav.test.ts — Unit tests for the grid navigation phase-state machine.
 *
 * Coverage:
 *   - triggerCrossing fires warpStart subscribers synchronously
 *   - triggerCrossing sets phase to ENTRY immediately
 *   - getPendingSector returns destination sector during transition
 *   - subscribeWarpSectorAdvance fires after ENTRY + TUNNEL ms
 *   - subscribeWarpComplete fires after TOTAL_DURATION ms
 *   - Rapid re-trigger cancels previous advance timer (no double-fire)
 *   - cancelWarp resets to IDLE without firing advance/complete
 *   - getCurrentWarpPhase: ENTRY → TUNNEL after ENTRY_MS → EXIT after advance
 *   - Unsubscribe functions remove callbacks
 *   - Error in callback does not block remaining callbacks (dev mode guard)
 *   - isWarpActive returns false when IDLE, true during any active phase
 */

import {
  triggerCrossing,
  cancelWarp,
  subscribeWarpStart,
  subscribeWarpSectorAdvance,
  subscribeWarpComplete,
  getCurrentWarpPhase,
  getPendingSector,
  getWarpPhaseProgress,
  isWarpActive,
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
  it('fires synchronously at triggerCrossing', () => {
    const cb = jest.fn();
    subscribeWarpStart(cb);
    triggerCrossing(3, 1);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(3, 1);
  });

  it('fires multiple subscribers', () => {
    const a = jest.fn();
    const b = jest.fn();
    subscribeWarpStart(a);
    subscribeWarpStart(b);
    triggerCrossing(0, 0);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe removes the callback', () => {
    const cb = jest.fn();
    const unsub = subscribeWarpStart(cb);
    unsub();
    triggerCrossing(1, 2);
    expect(cb).not.toHaveBeenCalled();
  });

  it('does not fire advance/complete at crossing time', () => {
    const advance  = jest.fn();
    const complete = jest.fn();
    subscribeWarpSectorAdvance(advance);
    subscribeWarpComplete(complete);
    triggerCrossing(2, 2);
    expect(advance).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });
});

// ─── Phase state after triggerCrossing ────────────────────────────────────────

describe('getCurrentWarpPhase after triggerCrossing', () => {
  it('is ENTRY immediately after triggerCrossing', () => {
    triggerCrossing(1, 0);
    expect(getCurrentWarpPhase()).toBe(WarpPhase.ENTRY);
  });

  it('is TUNNEL after ENTRY_MS elapses', () => {
    triggerCrossing(1, 0);
    jest.advanceTimersByTime(WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY]);
    // Still before the advance fires (ENTRY + TUNNEL not yet elapsed)
    expect(getCurrentWarpPhase()).toBe(WarpPhase.TUNNEL);
  });

  it('is EXIT after advance fires', () => {
    triggerCrossing(2, 3);
    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs);
    expect(getCurrentWarpPhase()).toBe(WarpPhase.EXIT);
  });

  it('is IDLE after total duration elapses', () => {
    triggerCrossing(0, 4);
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
    triggerCrossing(3, 3);
    expect(isWarpActive()).toBe(true);
  });

  it('is false after total duration', () => {
    triggerCrossing(3, 3);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(isWarpActive()).toBe(false);
  });
});

// ─── getPendingSector ─────────────────────────────────────────────────────────

describe('getPendingSector', () => {
  it('returns null when IDLE', () => {
    expect(getPendingSector()).toBeNull();
  });

  it('returns [col, row] during transition', () => {
    triggerCrossing(4, 2);
    expect(getPendingSector()).toEqual([4, 2]);
  });

  it('returns null after transition completes', () => {
    triggerCrossing(4, 2);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(getPendingSector()).toBeNull();
  });
});

// ─── subscribeWarpSectorAdvance ───────────────────────────────────────────────

describe('subscribeWarpSectorAdvance', () => {
  it('does not fire before advance delay', () => {
    const cb = jest.fn();
    subscribeWarpSectorAdvance(cb);
    triggerCrossing(1, 3);

    // Advance by ENTRY_MS — still in TUNNEL, not yet fired
    jest.advanceTimersByTime(WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY]);
    expect(cb).not.toHaveBeenCalled();
  });

  it('fires at ENTRY + TUNNEL boundary', () => {
    const cb = jest.fn();
    subscribeWarpSectorAdvance(cb);
    triggerCrossing(1, 3);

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
    triggerCrossing(0, 4);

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
    triggerCrossing(2, 2);

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).not.toHaveBeenCalled();
  });

  it('fires multiple subscribers at advance boundary', () => {
    const a = jest.fn();
    const b = jest.fn();
    subscribeWarpSectorAdvance(a);
    subscribeWarpSectorAdvance(b);
    triggerCrossing(3, 0);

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
    triggerCrossing(2, 1);

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(2, 1);
  });

  it('does not fire before total duration', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    triggerCrossing(2, 1);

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
    triggerCrossing(0, 0);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).not.toHaveBeenCalled();
  });
});

// ─── Rapid re-trigger / cancellation ─────────────────────────────────────────

describe('rapid re-trigger', () => {
  it('cancels previous advance timer and fires once with new coords', () => {
    const cb = jest.fn();
    subscribeWarpSectorAdvance(cb);

    triggerCrossing(1, 0);
    jest.advanceTimersByTime(100); // partial ENTRY
    triggerCrossing(2, 0); // re-trigger before advance fired

    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs);

    // Should have fired exactly once, with the SECOND crossing's coords
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(2, 0);
  });

  it('fires start callback for each trigger', () => {
    const startCb = jest.fn();
    subscribeWarpStart(startCb);

    triggerCrossing(0, 1);
    triggerCrossing(1, 1);

    expect(startCb).toHaveBeenCalledTimes(2);
  });

  it('complete fires with final sector after re-trigger', () => {
    const complete = jest.fn();
    subscribeWarpComplete(complete);

    triggerCrossing(0, 0);
    jest.advanceTimersByTime(50); // partial
    triggerCrossing(4, 4); // re-trigger

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);

    // Only one complete, for the second sector
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(4, 4);
  });
});

// ─── cancelWarp ───────────────────────────────────────────────────────────────

describe('cancelWarp', () => {
  it('returns to IDLE immediately', () => {
    triggerCrossing(1, 1);
    cancelWarp();
    expect(getCurrentWarpPhase()).toBe(WarpPhase.IDLE);
    expect(isWarpActive()).toBe(false);
  });

  it('does NOT fire advance callback', () => {
    const advance = jest.fn();
    subscribeWarpSectorAdvance(advance);
    triggerCrossing(2, 2);
    cancelWarp();
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(advance).not.toHaveBeenCalled();
  });

  it('does NOT fire complete callback', () => {
    const complete = jest.fn();
    subscribeWarpComplete(complete);
    triggerCrossing(2, 2);
    cancelWarp();
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(complete).not.toHaveBeenCalled();
  });

  it('clears getPendingSector', () => {
    triggerCrossing(3, 3);
    cancelWarp();
    expect(getPendingSector()).toBeNull();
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
    expect(() => triggerCrossing(0, 0)).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('error in one sectorAdvance callback does not block others', () => {
    const good = jest.fn();
    subscribeWarpSectorAdvance(() => { throw new Error('boom'); });
    subscribeWarpSectorAdvance(good);
    triggerCrossing(0, 0);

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
    triggerCrossing(1, 1);
    jest.advanceTimersByTime(50);
    const p = getWarpPhaseProgress();
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThanOrEqual(1);
  });
});
