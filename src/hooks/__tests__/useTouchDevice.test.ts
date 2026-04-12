/**
 * useTouchDevice — Unit tests (AC 4a-ii)
 *
 * Tests the pure `isTouchDevice(maxTouchPoints, mqMatches)` kernel that drives
 * the hook.  Running against the node test environment — no jsdom / React
 * lifecycle required.
 *
 * Detection logic under test:
 *   isTouch = (maxTouchPoints > 0) || mqMatches
 *
 * Covered:
 *   A) OR semantics — either signal alone is sufficient
 *   B) maxTouchPoints path — various point counts
 *   C) Media query path
 *   D) No-touch desktop case
 *   E) Module exports (hook symbol exists)
 */

import { isTouchDevice, useTouchDevice } from "../useTouchDevice";

// ─── A: OR semantics ─────────────────────────────────────────────────────────

describe("isTouchDevice — OR semantics", () => {
  test("both true → true", () => {
    expect(isTouchDevice(5, true)).toBe(true);
  });

  test("maxTouchPoints > 0 only → true", () => {
    expect(isTouchDevice(1, false)).toBe(true);
  });

  test("mqMatches only → true", () => {
    expect(isTouchDevice(0, true)).toBe(true);
  });

  test("neither → false", () => {
    expect(isTouchDevice(0, false)).toBe(false);
  });
});

// ─── B: maxTouchPoints path ──────────────────────────────────────────────────

describe("isTouchDevice — navigator.maxTouchPoints signal", () => {
  test("maxTouchPoints = 0  → no touch (desktop default)", () => {
    expect(isTouchDevice(0, false)).toBe(false);
  });

  test("maxTouchPoints = 1  → touch (single-point device)", () => {
    expect(isTouchDevice(1, false)).toBe(true);
  });

  test("maxTouchPoints = 2  → touch (two-finger device)", () => {
    expect(isTouchDevice(2, false)).toBe(true);
  });

  test("maxTouchPoints = 5  → touch (standard iOS 5-finger)", () => {
    expect(isTouchDevice(5, false)).toBe(true);
  });

  test("maxTouchPoints = 10 → touch (standard Android 10-finger)", () => {
    expect(isTouchDevice(10, false)).toBe(true);
  });

  test("maxTouchPoints negative → treated as non-touch (defensive)", () => {
    // Should not happen in practice but the pure function should not crash.
    // -1 > 0 is false so result is false when MQ also false.
    expect(isTouchDevice(-1, false)).toBe(false);
  });
});

// ─── C: Media query path ─────────────────────────────────────────────────────

describe("isTouchDevice — media query signal", () => {
  test("mqMatches = true  → touch (phone/tablet)", () => {
    expect(isTouchDevice(0, true)).toBe(true);
  });

  test("mqMatches = false → no touch when maxTouchPoints also 0", () => {
    expect(isTouchDevice(0, false)).toBe(false);
  });

  test("mqMatches = true  overrides maxTouchPoints = 0 (hybrid device)", () => {
    expect(isTouchDevice(0, true)).toBe(true);
  });
});

// ─── D: Desktop / no-touch cases ─────────────────────────────────────────────

describe("isTouchDevice — desktop no-touch cases", () => {
  test("MacBook Chrome: maxTouchPoints=0, hover:hover+pointer:fine → false", () => {
    expect(isTouchDevice(0, false)).toBe(false);
  });

  test("Windows desktop mouse: same as MacBook Chrome → false", () => {
    expect(isTouchDevice(0, false)).toBe(false);
  });
});

// ─── E: Module exports ───────────────────────────────────────────────────────

describe("useTouchDevice module — exports", () => {
  test("isTouchDevice is exported as a function", () => {
    expect(typeof isTouchDevice).toBe("function");
  });

  test("useTouchDevice is exported as a function (React hook)", () => {
    expect(typeof useTouchDevice).toBe("function");
  });

  test("isTouchDevice takes two arguments", () => {
    expect(isTouchDevice.length).toBe(2);
  });

  test("isTouchDevice returns a boolean", () => {
    expect(typeof isTouchDevice(0, false)).toBe("boolean");
    expect(typeof isTouchDevice(1, true)).toBe("boolean");
  });
});
