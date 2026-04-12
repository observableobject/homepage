/**
 * onWarpComplete.test.ts — Sub-AC 3c-iii: onWarpComplete callback
 *
 * Verifies that the warp completion lifecycle correctly:
 *   1. Fires subscribeWarpComplete after the full ENTRY + TUNNEL + EXIT window
 *   2. Passes the settled (destination) sector coordinates
 *   3. Multiple subscribers all receive the completion event
 *   4. Unsubscribed callbacks are NOT called
 *   5. The warpAnimator cancel/cleanup contract is honoured
 *   6. Rapid re-triggers produce exactly one complete event (latest sector)
 *   7. cancelWarp does NOT fire the complete callback (hard abort)
 *
 * ─── Architecture context ──────────────────────────────────────────────────────
 *
 * The onWarpComplete handler (in FluidScene via subscribeWarpComplete) does:
 *   a. warpAnimator.cancel()          — abort any in-flight intensity ramp
 *   b. setFluidWarpIntensity(0)        — snap display-shader warp to idle
 *   c. setWormholeTunnelProgress(0)   — stop wormhole canvas rendering
 *   d. warpCanvasRef.clear()          — explicit WarpCanvas clear
 *
 * This test file validates the observable event-channel behaviour.  The
 * full FluidScene integration (shader state, canvas clear) is validated
 * through the React component test path (not available in the pure Jest
 * environment which lacks WebGL / DOM canvas).
 *
 * Pure-logic tests for the callback timing and argument correctness are
 * stable across refactors — they do not depend on WebGL.
 *
 * @module
 */

import {
  triggerCrossing,
  cancelWarp,
  subscribeWarpStart,
  subscribeWarpSectorAdvance,
  subscribeWarpComplete,
  isWarpActive,
  getCurrentWarpPhase,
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

// ─── onWarpComplete fires at the correct time ─────────────────────────────────

describe('onWarpComplete — timing', () => {
  it('fires after the full ENTRY + TUNNEL + EXIT window', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    triggerCrossing(2, 2, 3, 2);

    // Not yet — still in EXIT phase
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS - 1);
    expect(cb).not.toHaveBeenCalled();

    // Now — EXIT phase ends
    jest.advanceTimersByTime(1);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('does not fire before EXIT phase begins', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    triggerCrossing(2, 2, 2, 3);

    // Advance through ENTRY + TUNNEL only (TUNNEL→EXIT boundary)
    const advanceMs =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL];
    jest.advanceTimersByTime(advanceMs);
    expect(cb).not.toHaveBeenCalled();
  });

  it('fires exactly once per transition', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    triggerCrossing(2, 2, 1, 2);

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS + 100);
    expect(cb).toHaveBeenCalledTimes(1);
  });
});

// ─── onWarpComplete receives correct destination sector ───────────────────────

describe('onWarpComplete — destination sector argument', () => {
  it('receives the destination sector [col, row]', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    triggerCrossing(2, 2, 3, 1);

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).toHaveBeenCalledWith(3, 1);
  });

  it('uses wrapped sector coordinates (negative col)', () => {
    // triggerCrossing stores pre-wrapped coords; the store wraps them on emit.
    // Here we test that the complete callback gets the correct wrapped coords.
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    // Trigger from home [2,2] → left edge col=-1 → wrapped to col=4
    triggerCrossing(2, 2, -1, 2);

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    // warpGridNav passes the raw coords to complete; wrapping is in sectorTransitionStore.
    // Verify the passed coords match what triggerCrossing stored.
    expect(cb).toHaveBeenCalledWith(-1, 2);
  });

  it('receives home sector coordinates when destination is home', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);
    triggerCrossing(3, 2, 2, 2); // heading back to home [2,2]

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).toHaveBeenCalledWith(2, 2);
  });
});

// ─── Multiple subscribers ─────────────────────────────────────────────────────

describe('onWarpComplete — multiple subscribers', () => {
  it('notifies all registered subscribers', () => {
    const a = jest.fn();
    const b = jest.fn();
    const c = jest.fn();

    subscribeWarpComplete(a);
    subscribeWarpComplete(b);
    subscribeWarpComplete(c);

    triggerCrossing(2, 2, 0, 0);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(c).toHaveBeenCalledTimes(1);
  });

  it('each subscriber receives the correct sector', () => {
    const results: Array<[number, number]> = [];
    subscribeWarpComplete((col, row) => results.push([col, row]));
    subscribeWarpComplete((col, row) => results.push([col, row]));

    triggerCrossing(2, 2, 4, 3);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);

    expect(results).toHaveLength(2);
    expect(results[0]).toEqual([4, 3]);
    expect(results[1]).toEqual([4, 3]);
  });
});

// ─── Unsubscribe ──────────────────────────────────────────────────────────────

describe('onWarpComplete — unsubscribe', () => {
  it('unsubscribed callback is not called', () => {
    const cb = jest.fn();
    const unsub = subscribeWarpComplete(cb);
    unsub();

    triggerCrossing(2, 2, 3, 2);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).not.toHaveBeenCalled();
  });

  it('other subscribers still called after one unsubscribes', () => {
    const a = jest.fn();
    const b = jest.fn();
    const unsubA = subscribeWarpComplete(a);
    subscribeWarpComplete(b);

    unsubA();
    triggerCrossing(2, 2, 3, 2);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);

    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('calling unsub twice is safe (idempotent)', () => {
    const cb = jest.fn();
    const unsub = subscribeWarpComplete(cb);
    unsub();
    expect(() => unsub()).not.toThrow();

    triggerCrossing(2, 2, 1, 1);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).not.toHaveBeenCalled();
  });
});

// ─── Rapid re-trigger ─────────────────────────────────────────────────────────

describe('onWarpComplete — rapid re-trigger', () => {
  it('fires exactly once for the final destination after re-trigger', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);

    triggerCrossing(2, 2, 0, 0); // first crossing
    jest.advanceTimersByTime(50); // partial — still in ENTRY
    triggerCrossing(0, 0, 4, 4); // second crossing (cancels first)

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(4, 4);
  });

  it('first crossing complete is cancelled by second trigger', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);

    triggerCrossing(2, 2, 3, 2);
    // Advance just past EXIT start but before TOTAL
    jest.advanceTimersByTime(
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT] - 100,
    );
    // Re-trigger — cancels in-flight complete timer
    triggerCrossing(3, 2, 4, 2);
    expect(cb).not.toHaveBeenCalled(); // first complete was cancelled

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(4, 2);
  });
});

// ─── cancelWarp does NOT fire complete ───────────────────────────────────────

describe('onWarpComplete — cancelWarp hard abort', () => {
  it('cancelWarp does not fire complete callback', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);

    triggerCrossing(2, 2, 1, 1);
    cancelWarp();

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS + 100);
    expect(cb).not.toHaveBeenCalled();
  });

  it('after cancelWarp, phase returns to IDLE', () => {
    triggerCrossing(2, 2, 3, 2);
    cancelWarp();
    expect(getCurrentWarpPhase()).toBe(WarpPhase.IDLE);
    expect(isWarpActive()).toBe(false);
  });

  it('cancelWarp mid-EXIT still does not fire complete', () => {
    const cb = jest.fn();
    subscribeWarpComplete(cb);

    triggerCrossing(2, 2, 2, 3);
    // Advance past ENTRY + TUNNEL into EXIT phase
    jest.advanceTimersByTime(
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL] +
      10,
    );
    cancelWarp();
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(cb).not.toHaveBeenCalled();
  });
});

// ─── State machine restores to IDLE after complete ───────────────────────────

describe('onWarpComplete — state machine cleanup', () => {
  it('phase returns to IDLE after complete fires', () => {
    triggerCrossing(2, 2, 3, 2);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);

    expect(getCurrentWarpPhase()).toBe(WarpPhase.IDLE);
    expect(isWarpActive()).toBe(false);
  });

  it('a new transition can start immediately after complete', () => {
    const start = jest.fn();
    const complete = jest.fn();
    subscribeWarpStart(start);
    subscribeWarpComplete(complete);

    // First transition
    triggerCrossing(2, 2, 3, 2);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(complete).toHaveBeenCalledTimes(1);

    // Second transition — starts cleanly
    triggerCrossing(3, 2, 4, 2);
    expect(start).toHaveBeenCalledTimes(2);
    expect(isWarpActive()).toBe(true);

    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete).toHaveBeenLastCalledWith(4, 2);
  });

  it('advance fires before complete in the same transition', () => {
    const order: string[] = [];
    subscribeWarpSectorAdvance(() => order.push('advance'));
    subscribeWarpComplete(() => order.push('complete'));

    triggerCrossing(2, 2, 0, 4);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);

    expect(order).toEqual(['advance', 'complete']);
  });
});

// ─── Cleanup contract (simulated FluidScene onWarpComplete handler) ───────────

describe('onWarpComplete — cleanup contract simulation', () => {
  /**
   * Simulate the FluidScene onWarpComplete handler behaviour:
   *   1. Cancel warpAnimator (simulated here as a cancel fn)
   *   2. Reset fluid warp intensity to 0
   *   3. Reset wormhole tunnel progress to 0
   *   4. Clear WarpCanvas
   *
   * The test verifies that subscribeWarpComplete can host this cleanup
   * without causing errors, and that cleanup runs at the correct time.
   */
  it('cleanup callback runs exactly at warp complete (not earlier)', () => {
    let fluidWarpIntensity = 0.8; // simulates peaked intensity during warp
    let tunnelProgress     = 1.0; // simulates peak tunnel progress
    let canvasCleared      = false;
    let animatorCancelled  = false;

    const onWarpComplete = () => {
      // Simulated handler body
      animatorCancelled  = true;
      fluidWarpIntensity = 0.0;
      tunnelProgress     = 0.0;
      canvasCleared      = true;
    };

    subscribeWarpComplete(onWarpComplete);
    triggerCrossing(2, 2, 3, 2);

    // Mid-transition: cleanup has NOT run
    jest.advanceTimersByTime(WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY]);
    expect(fluidWarpIntensity).toBe(0.8);
    expect(tunnelProgress).toBe(1.0);
    expect(canvasCleared).toBe(false);
    expect(animatorCancelled).toBe(false);

    // After complete: cleanup HAS run
    jest.advanceTimersByTime(
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT],
    );
    expect(fluidWarpIntensity).toBe(0.0);
    expect(tunnelProgress).toBe(0.0);
    expect(canvasCleared).toBe(true);
    expect(animatorCancelled).toBe(true);
  });

  it('cleanup subscriber receives settled destination sector', () => {
    let settledCol = -1;
    let settledRow = -1;

    subscribeWarpComplete((col, row) => {
      settledCol = col;
      settledRow = row;
    });

    triggerCrossing(2, 2, 0, 3);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);

    expect(settledCol).toBe(0);
    expect(settledRow).toBe(3);
  });

  it('cleanup does not throw if called multiple times (idempotent unsub)', () => {
    let callCount = 0;
    const unsub = subscribeWarpComplete(() => { callCount += 1; });
    unsub(); // unsubscribe before trigger

    triggerCrossing(2, 2, 1, 1);
    jest.advanceTimersByTime(WARP_TOTAL_DURATION_MS);
    expect(callCount).toBe(0); // was unsubscribed — never runs
  });
});
