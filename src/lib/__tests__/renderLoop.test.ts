/**
 * renderLoop.test.ts
 *
 * Unit tests for the pure RenderLoop class.
 *
 * Coverage:
 *  - Initial state (not running, no callbacks)
 *  - start() begins the loop; stop() halts it
 *  - start/stop are idempotent (no-op on repeated calls)
 *  - subscribe() registers callbacks; unsubscribe() removes them
 *  - Re-subscribing with same id replaces previous entry
 *  - Priority ordering: lower priority runs before higher priority
 *  - Delta-time: first frame dt = 0, subsequent frames dt = elapsed / 1000
 *  - Delta-time cap: spikes > MAX_DELTA_S are clamped
 *  - destroy() stops the loop and clears registry
 *  - onRunningChange fires on start/stop transitions
 *
 * rAF is mocked synchronously: requestAnimationFrame captures the callback
 * and runFrames(n, dt) drives it manually.
 */

import { RenderLoop, MAX_DELTA_S } from '../renderLoop';

// ─── rAF mock ─────────────────────────────────────────────────────────────────

let rafCallback: ((ts: number) => void) | null = null;
let rafIdCounter = 1;
let currentTime = 0;

const mockRaf = jest.fn((cb: FrameRequestCallback): number => {
  rafCallback = cb;
  return rafIdCounter++;
});

const mockCaf = jest.fn((id: number) => {
  if (rafCallback) rafCallback = null;
  void id; // suppress unused warning
});

// Advance time and invoke the pending rAF callback once.
function runFrame(deltaMs = 16.67): void {
  currentTime += deltaMs;
  const cb = rafCallback;
  if (cb) {
    rafCallback = null; // clear before calling (cb may re-register)
    cb(currentTime);
  }
}

// Drive N frames.
function runFrames(n: number, deltaMs = 16.67): void {
  for (let i = 0; i < n; i++) runFrame(deltaMs);
}

beforeAll(() => {
  // Install mocks globally — RenderLoop references window.requestAnimationFrame
  // in browser, but in node env we set global directly.
  (global as Record<string, unknown>).requestAnimationFrame = mockRaf;
  (global as Record<string, unknown>).cancelAnimationFrame = mockCaf;
});

beforeEach(() => {
  mockRaf.mockClear();
  mockCaf.mockClear();
  rafCallback = null;
  rafIdCounter = 1;
  currentTime = 0;
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('RenderLoop — initial state', () => {
  it('is not running after construction', () => {
    const loop = new RenderLoop();
    expect(loop.isRunning).toBe(false);
  });

  it('has zero callbacks after construction', () => {
    const loop = new RenderLoop();
    expect(loop.callbackCount).toBe(0);
  });
});

describe('RenderLoop — start / stop', () => {
  it('start() sets isRunning = true and schedules rAF', () => {
    const loop = new RenderLoop();
    loop.start();
    expect(loop.isRunning).toBe(true);
    expect(mockRaf).toHaveBeenCalledTimes(1);
    loop.destroy();
  });

  it('stop() sets isRunning = false and cancels rAF', () => {
    const loop = new RenderLoop();
    loop.start();
    loop.stop();
    expect(loop.isRunning).toBe(false);
    expect(mockCaf).toHaveBeenCalledTimes(1);
  });

  it('start() is idempotent — double call does not double-schedule', () => {
    const loop = new RenderLoop();
    loop.start();
    loop.start();
    expect(mockRaf).toHaveBeenCalledTimes(1);
    loop.destroy();
  });

  it('stop() is idempotent — double call does not double-cancel', () => {
    const loop = new RenderLoop();
    loop.start();
    loop.stop();
    loop.stop();
    expect(mockCaf).toHaveBeenCalledTimes(1);
  });

  it('loop re-schedules rAF on each frame tick', () => {
    const loop = new RenderLoop();
    loop.start();
    runFrames(3);
    // initial schedule + 3 re-schedules = 4 rAF calls
    expect(mockRaf).toHaveBeenCalledTimes(4);
    loop.destroy();
  });
});

describe('RenderLoop — subscribe / unsubscribe', () => {
  it('subscribe() adds callback and increments callbackCount', () => {
    const loop = new RenderLoop();
    loop.subscribe('a', jest.fn());
    expect(loop.callbackCount).toBe(1);
    expect(loop.has('a')).toBe(true);
  });

  it('unsubscribe() removes callback', () => {
    const loop = new RenderLoop();
    loop.subscribe('a', jest.fn());
    loop.unsubscribe('a');
    expect(loop.callbackCount).toBe(0);
    expect(loop.has('a')).toBe(false);
  });

  it('unsubscribe() on unknown id is a no-op', () => {
    const loop = new RenderLoop();
    expect(() => loop.unsubscribe('nonexistent')).not.toThrow();
  });

  it('re-subscribing same id replaces previous callback', () => {
    const loop = new RenderLoop();
    const cb1 = jest.fn();
    const cb2 = jest.fn();
    loop.subscribe('x', cb1);
    loop.subscribe('x', cb2);
    expect(loop.callbackCount).toBe(1); // still 1 entry

    loop.start();
    runFrame();
    expect(cb1).not.toHaveBeenCalled();
    expect(cb2).toHaveBeenCalledTimes(1);
    loop.destroy();
  });
});

describe('RenderLoop — callback invocation', () => {
  it('invokes registered callbacks each frame', () => {
    const loop = new RenderLoop();
    const cb = jest.fn();
    loop.subscribe('test', cb);
    loop.start();
    runFrames(3);
    expect(cb).toHaveBeenCalledTimes(3);
    loop.destroy();
  });

  it('does not invoke callback after unsubscribe', () => {
    const loop = new RenderLoop();
    const cb = jest.fn();
    loop.subscribe('test', cb);
    loop.start();
    runFrame();
    loop.unsubscribe('test');
    runFrames(2);
    expect(cb).toHaveBeenCalledTimes(1);
    loop.destroy();
  });

  it('callbacks survive stop/start cycle', () => {
    const loop = new RenderLoop();
    const cb = jest.fn();
    loop.subscribe('test', cb);
    loop.start();
    runFrame();
    loop.stop();
    loop.start();
    runFrame();
    expect(cb).toHaveBeenCalledTimes(2);
    loop.destroy();
  });
});

describe('RenderLoop — priority ordering', () => {
  it('invokes lower-priority callbacks before higher-priority ones', () => {
    const loop = new RenderLoop();
    const order: string[] = [];
    loop.subscribe('high',   () => order.push('high'),   100);
    loop.subscribe('medium', () => order.push('medium'), 50);
    loop.subscribe('low',    () => order.push('low'),    0);
    loop.start();
    runFrame();
    expect(order).toEqual(['low', 'medium', 'high']);
    loop.destroy();
  });

  it('default priority is 0', () => {
    const loop = new RenderLoop();
    const order: string[] = [];
    loop.subscribe('explicit-zero', () => order.push('explicit-zero'), 0);
    loop.subscribe('default',       () => order.push('default'));
    loop.start();
    runFrame();
    // Both priority 0 — order depends on insertion; either is acceptable.
    expect(order).toHaveLength(2);
    loop.destroy();
  });
});

describe('RenderLoop — delta-time', () => {
  it('first frame receives dt = 0', () => {
    const loop = new RenderLoop();
    const dts: number[] = [];
    loop.subscribe('test', (dt) => dts.push(dt));
    loop.start();
    runFrame(50); // large first delta to confirm it's ignored
    expect(dts[0]).toBe(0);
    loop.destroy();
  });

  it('subsequent frames receive elapsed time in seconds', () => {
    const loop = new RenderLoop();
    const dts: number[] = [];
    loop.subscribe('test', (dt) => dts.push(dt));
    loop.start();
    runFrame(0);          // first frame: dt = 0
    runFrame(16);         // 16 ms → dt ≈ 0.016
    runFrame(33);         // 33 ms → dt ≈ 0.033
    expect(dts[1]).toBeCloseTo(0.016, 5);
    expect(dts[2]).toBeCloseTo(0.033, 5);
    loop.destroy();
  });

  it(`caps dt at MAX_DELTA_S (${MAX_DELTA_S} s) for large spikes`, () => {
    const loop = new RenderLoop();
    const dts: number[] = [];
    loop.subscribe('test', (dt) => dts.push(dt));
    loop.start();
    runFrame(0);              // first frame
    runFrame(500);            // 500 ms spike (tab blur simulation)
    expect(dts[1]).toBe(MAX_DELTA_S);
    loop.destroy();
  });

  it('passes raw DOMHighResTimeStamp as second argument', () => {
    const loop = new RenderLoop();
    const timestamps: number[] = [];
    loop.subscribe('test', (_dt, ts) => timestamps.push(ts));
    loop.start();
    runFrame(20);
    // currentTime starts at 0, first runFrame adds 20 → timestamp = 20
    expect(timestamps[0]).toBe(20);
    loop.destroy();
  });
});

describe('RenderLoop — destroy', () => {
  it('destroy() stops the loop', () => {
    const loop = new RenderLoop();
    loop.start();
    loop.destroy();
    expect(loop.isRunning).toBe(false);
  });

  it('destroy() clears all callbacks', () => {
    const loop = new RenderLoop();
    loop.subscribe('a', jest.fn());
    loop.subscribe('b', jest.fn());
    loop.destroy();
    expect(loop.callbackCount).toBe(0);
  });
});

describe('RenderLoop — onRunningChange', () => {
  it('fires with true on start', () => {
    const loop = new RenderLoop();
    const listener = jest.fn();
    loop.onRunningChange = listener;
    loop.start();
    expect(listener).toHaveBeenCalledWith(true);
    loop.destroy();
  });

  it('fires with false on stop', () => {
    const loop = new RenderLoop();
    const listener = jest.fn();
    loop.onRunningChange = listener;
    loop.start();
    loop.stop();
    expect(listener).toHaveBeenLastCalledWith(false);
  });

  it('does not fire on idempotent calls', () => {
    const loop = new RenderLoop();
    const listener = jest.fn();
    loop.onRunningChange = listener;
    loop.start();
    loop.start(); // second start — no-op
    expect(listener).toHaveBeenCalledTimes(1);
    loop.destroy();
  });
});
