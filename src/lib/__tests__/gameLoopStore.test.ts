/**
 * gameLoopStore.test.ts — Unit tests for game-loop freeze singleton (Sub-AC 3b)
 *
 * Tests the freeze/unfreeze API and subscriber notification.
 */

import {
  freezeGameLoop,
  unfreezeGameLoop,
  isGameFrozen,
  subscribeGameFrozen,
  __resetForTest,
} from '@/lib/gameLoopStore';

beforeEach(() => {
  __resetForTest();
});

// ─── Initial state ────────────────────────────────────────────────────────────

describe('initial state', () => {
  it('starts unfrozen', () => {
    expect(isGameFrozen()).toBe(false);
  });
});

// ─── freezeGameLoop ───────────────────────────────────────────────────────────

describe('freezeGameLoop', () => {
  it('sets isGameFrozen() to true', () => {
    freezeGameLoop();
    expect(isGameFrozen()).toBe(true);
  });

  it('is idempotent when already frozen', () => {
    freezeGameLoop();
    freezeGameLoop();
    expect(isGameFrozen()).toBe(true);
  });
});

// ─── unfreezeGameLoop ─────────────────────────────────────────────────────────

describe('unfreezeGameLoop', () => {
  it('sets isGameFrozen() to false after freeze', () => {
    freezeGameLoop();
    unfreezeGameLoop();
    expect(isGameFrozen()).toBe(false);
  });

  it('is idempotent when already unfrozen', () => {
    unfreezeGameLoop();
    unfreezeGameLoop();
    expect(isGameFrozen()).toBe(false);
  });
});

// ─── subscribeGameFrozen ──────────────────────────────────────────────────────

describe('subscribeGameFrozen', () => {
  it('fires immediately with current state (unfrozen)', () => {
    const cb = jest.fn();
    subscribeGameFrozen(cb);
    expect(cb).toHaveBeenCalledWith(false);
  });

  it('fires immediately with current state (frozen)', () => {
    freezeGameLoop();
    const cb = jest.fn();
    subscribeGameFrozen(cb);
    expect(cb).toHaveBeenCalledWith(true);
  });

  it('notifies on freeze', () => {
    const cb = jest.fn();
    subscribeGameFrozen(cb);
    cb.mockClear(); // ignore the immediate fire

    freezeGameLoop();
    expect(cb).toHaveBeenCalledWith(true);
  });

  it('notifies on unfreeze', () => {
    freezeGameLoop();
    const cb = jest.fn();
    subscribeGameFrozen(cb);
    cb.mockClear(); // ignore the immediate fire

    unfreezeGameLoop();
    expect(cb).toHaveBeenCalledWith(false);
  });

  it('does NOT notify when freeze is called while already frozen (idempotent)', () => {
    freezeGameLoop();
    const cb = jest.fn();
    subscribeGameFrozen(cb);
    cb.mockClear();

    freezeGameLoop(); // already frozen — should not notify
    expect(cb).not.toHaveBeenCalled();
  });

  it('does NOT notify when unfreeze is called while already unfrozen (idempotent)', () => {
    const cb = jest.fn();
    subscribeGameFrozen(cb);
    cb.mockClear();

    unfreezeGameLoop(); // already unfrozen — should not notify
    expect(cb).not.toHaveBeenCalled();
  });

  it('notifies multiple subscribers', () => {
    const a = jest.fn();
    const b = jest.fn();
    subscribeGameFrozen(a);
    subscribeGameFrozen(b);
    a.mockClear();
    b.mockClear();

    freezeGameLoop();
    expect(a).toHaveBeenCalledWith(true);
    expect(b).toHaveBeenCalledWith(true);
  });

  it('unsubscribe stops future notifications', () => {
    const cb = jest.fn();
    const unsub = subscribeGameFrozen(cb);
    cb.mockClear();

    unsub();
    freezeGameLoop();
    expect(cb).not.toHaveBeenCalled();
  });

  it('continues to notify remaining subscribers after one unsubscribes', () => {
    const a = jest.fn();
    const b = jest.fn();
    const unsubA = subscribeGameFrozen(a);
    subscribeGameFrozen(b);
    a.mockClear();
    b.mockClear();

    unsubA();
    freezeGameLoop();
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledWith(true);
  });

  it('listener that throws does not block other listeners', () => {
    const bad  = jest.fn(() => { throw new Error('boom'); });
    const good = jest.fn();
    subscribeGameFrozen(bad);
    subscribeGameFrozen(good);
    bad.mockClear();
    good.mockClear();

    // Should not throw despite listener error
    expect(() => freezeGameLoop()).not.toThrow();
    expect(good).toHaveBeenCalledWith(true);
  });
});

// ─── Integration: warp lifecycle ──────────────────────────────────────────────

describe('warp lifecycle integration', () => {
  it('freeze → unfreeze restores unfrozen state', () => {
    expect(isGameFrozen()).toBe(false);
    freezeGameLoop();
    expect(isGameFrozen()).toBe(true);
    unfreezeGameLoop();
    expect(isGameFrozen()).toBe(false);
  });

  it('multiple cycles work correctly', () => {
    for (let i = 0; i < 3; i++) {
      freezeGameLoop();
      expect(isGameFrozen()).toBe(true);
      unfreezeGameLoop();
      expect(isGameFrozen()).toBe(false);
    }
  });
});
