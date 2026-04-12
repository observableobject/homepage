/**
 * dockLifecycleStore.test.ts
 *
 * Tests for the dock/undock lifecycle event pub/sub API.
 * Verifies that subscribers receive the correct direction values and that
 * unsubscribe functions clean up correctly.
 */

import {
  subscribeTransitionStart,
  subscribeTransitionComplete,
  _emitTransitionStart,
  _emitTransitionComplete,
  _clearAllListeners,
  type DockTransitionDirection,
} from "../dockLifecycleStore";

beforeEach(() => {
  _clearAllListeners();
});

afterEach(() => {
  _clearAllListeners();
});

// ─── subscribeTransitionStart ─────────────────────────────────────────────────

describe("subscribeTransitionStart", () => {
  it("receives 'open' when emitTransitionStart('open') is called", () => {
    const received: DockTransitionDirection[] = [];
    subscribeTransitionStart((dir) => received.push(dir));

    _emitTransitionStart("open");

    expect(received).toEqual(["open"]);
  });

  it("receives 'close' when emitTransitionStart('close') is called", () => {
    const received: DockTransitionDirection[] = [];
    subscribeTransitionStart((dir) => received.push(dir));

    _emitTransitionStart("close");

    expect(received).toEqual(["close"]);
  });

  it("multiple subscribers all receive the event", () => {
    const a: DockTransitionDirection[] = [];
    const b: DockTransitionDirection[] = [];
    subscribeTransitionStart((d) => a.push(d));
    subscribeTransitionStart((d) => b.push(d));

    _emitTransitionStart("open");

    expect(a).toEqual(["open"]);
    expect(b).toEqual(["open"]);
  });

  it("unsubscribe function stops further events", () => {
    const received: DockTransitionDirection[] = [];
    const unsub = subscribeTransitionStart((d) => received.push(d));

    _emitTransitionStart("open");
    unsub();
    _emitTransitionStart("close");

    expect(received).toEqual(["open"]);
  });

  it("does not receive transitionComplete events", () => {
    const received: DockTransitionDirection[] = [];
    subscribeTransitionStart((d) => received.push(d));

    _emitTransitionComplete("open");
    _emitTransitionComplete("close");

    expect(received).toEqual([]);
  });
});

// ─── subscribeTransitionComplete ──────────────────────────────────────────────

describe("subscribeTransitionComplete", () => {
  it("receives 'open' when emitTransitionComplete('open') is called", () => {
    const received: DockTransitionDirection[] = [];
    subscribeTransitionComplete((dir) => received.push(dir));

    _emitTransitionComplete("open");

    expect(received).toEqual(["open"]);
  });

  it("receives 'close' when emitTransitionComplete('close') is called", () => {
    const received: DockTransitionDirection[] = [];
    subscribeTransitionComplete((dir) => received.push(dir));

    _emitTransitionComplete("close");

    expect(received).toEqual(["close"]);
  });

  it("multiple subscribers all receive the event", () => {
    const a: DockTransitionDirection[] = [];
    const b: DockTransitionDirection[] = [];
    subscribeTransitionComplete((d) => a.push(d));
    subscribeTransitionComplete((d) => b.push(d));

    _emitTransitionComplete("close");

    expect(a).toEqual(["close"]);
    expect(b).toEqual(["close"]);
  });

  it("unsubscribe function stops further events", () => {
    const received: DockTransitionDirection[] = [];
    const unsub = subscribeTransitionComplete((d) => received.push(d));

    _emitTransitionComplete("open");
    unsub();
    _emitTransitionComplete("close");

    expect(received).toEqual(["open"]);
  });

  it("does not receive transitionStart events", () => {
    const received: DockTransitionDirection[] = [];
    subscribeTransitionComplete((d) => received.push(d));

    _emitTransitionStart("open");
    _emitTransitionStart("close");

    expect(received).toEqual([]);
  });
});

// ─── Cross-channel isolation ──────────────────────────────────────────────────

describe("cross-channel isolation", () => {
  it("start and complete listeners are independent sets", () => {
    const starts: DockTransitionDirection[] = [];
    const completes: DockTransitionDirection[] = [];

    subscribeTransitionStart((d) => starts.push(d));
    subscribeTransitionComplete((d) => completes.push(d));

    _emitTransitionStart("open");
    _emitTransitionComplete("close");

    expect(starts).toEqual(["open"]);
    expect(completes).toEqual(["close"]);
  });
});

// ─── _clearAllListeners ───────────────────────────────────────────────────────

describe("_clearAllListeners", () => {
  it("removes all start and complete subscribers", () => {
    const starts: string[] = [];
    const completes: string[] = [];

    subscribeTransitionStart(() => starts.push("s"));
    subscribeTransitionComplete(() => completes.push("c"));

    _clearAllListeners();

    _emitTransitionStart("open");
    _emitTransitionComplete("open");

    expect(starts).toEqual([]);
    expect(completes).toEqual([]);
  });
});
