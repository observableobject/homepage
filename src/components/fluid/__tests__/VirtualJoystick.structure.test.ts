/**
 * VirtualJoystick — Static structure unit tests (AC 4a-i)
 *
 * Verifies that all layout/opacity/z-index constants are exported and have
 * the correct values so that the joystick's static DOM structure is well-defined
 * without relying on magic numbers embedded in JSX.
 *
 * These tests run in the Node environment (no DOM required) — they only inspect
 * the exported constant values from the module.
 */

import {
  RING_SIZE,
  KNOB_SIZE,
  MAX_TRAVEL,
  DEAD_ZONE_RADIUS,
  JOYSTICK_Z_INDEX,
  RING_BORDER_OPACITY_IDLE,
  RING_BORDER_OPACITY_ACTIVE,
  RING_BG_OPACITY_IDLE,
  RING_BG_OPACITY_ACTIVE,
  KNOB_BORDER_OPACITY_IDLE,
  KNOB_BORDER_OPACITY_ACTIVE,
  KNOB_BG_OPACITY_IDLE,
  KNOB_BG_OPACITY_ACTIVE,
  CENTRE_DOT_OPACITY,
  KNOB_DOT_OPACITY_IDLE,
  KNOB_DOT_OPACITY_ACTIVE,
} from "../VirtualJoystick";

// ─── Geometry ────────────────────────────────────────────────────────────────

describe("VirtualJoystick — static geometry constants", () => {
  test("RING_SIZE is a positive integer (CSS px)", () => {
    expect(RING_SIZE).toBeGreaterThan(0);
    expect(Number.isInteger(RING_SIZE)).toBe(true);
  });

  test("KNOB_SIZE is smaller than RING_SIZE", () => {
    expect(KNOB_SIZE).toBeGreaterThan(0);
    expect(KNOB_SIZE).toBeLessThan(RING_SIZE);
  });

  test("MAX_TRAVEL leaves margin so knob never clips outside ring", () => {
    // MAX_TRAVEL must be less than the inner radius so the knob edge stays inside.
    const innerRadius = RING_SIZE / 2;
    const knobRadius = KNOB_SIZE / 2;
    expect(MAX_TRAVEL).toBeLessThan(innerRadius - knobRadius);
    expect(MAX_TRAVEL).toBeGreaterThan(0);
  });

  test("MAX_TRAVEL matches derived formula", () => {
    expect(MAX_TRAVEL).toBe((RING_SIZE - KNOB_SIZE) / 2 - 4);
  });

  test("DEAD_ZONE_RADIUS is a positive number smaller than MAX_TRAVEL", () => {
    expect(DEAD_ZONE_RADIUS).toBeGreaterThan(0);
    expect(DEAD_ZONE_RADIUS).toBeLessThan(MAX_TRAVEL);
  });
});

// ─── Z-index layering ─────────────────────────────────────────────────────────

describe("VirtualJoystick — z-index layering", () => {
  test("JOYSTICK_Z_INDEX is a positive integer", () => {
    expect(JOYSTICK_Z_INDEX).toBeGreaterThan(0);
    expect(Number.isInteger(JOYSTICK_Z_INDEX)).toBe(true);
  });

  test("JOYSTICK_Z_INDEX equals 20 (matches MobileHUD stacking layer)", () => {
    expect(JOYSTICK_Z_INDEX).toBe(20);
  });
});

// ─── Opacity values ───────────────────────────────────────────────────────────

describe("VirtualJoystick — opacity constants in [0, 1]", () => {
  const opacityConstants: [string, number][] = [
    ["RING_BORDER_OPACITY_IDLE", RING_BORDER_OPACITY_IDLE],
    ["RING_BORDER_OPACITY_ACTIVE", RING_BORDER_OPACITY_ACTIVE],
    ["RING_BG_OPACITY_IDLE", RING_BG_OPACITY_IDLE],
    ["RING_BG_OPACITY_ACTIVE", RING_BG_OPACITY_ACTIVE],
    ["KNOB_BORDER_OPACITY_IDLE", KNOB_BORDER_OPACITY_IDLE],
    ["KNOB_BORDER_OPACITY_ACTIVE", KNOB_BORDER_OPACITY_ACTIVE],
    ["KNOB_BG_OPACITY_IDLE", KNOB_BG_OPACITY_IDLE],
    ["KNOB_BG_OPACITY_ACTIVE", KNOB_BG_OPACITY_ACTIVE],
    ["CENTRE_DOT_OPACITY", CENTRE_DOT_OPACITY],
    ["KNOB_DOT_OPACITY_IDLE", KNOB_DOT_OPACITY_IDLE],
    ["KNOB_DOT_OPACITY_ACTIVE", KNOB_DOT_OPACITY_ACTIVE],
  ];

  test.each(opacityConstants)(
    "%s is a number in [0, 1]",
    (_name, value) => {
      expect(typeof value).toBe("number");
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  );
});

describe("VirtualJoystick — active opacity > idle opacity (visual feedback)", () => {
  test("ring border more opaque when active", () => {
    expect(RING_BORDER_OPACITY_ACTIVE).toBeGreaterThan(RING_BORDER_OPACITY_IDLE);
  });

  test("ring background more opaque when active", () => {
    expect(RING_BG_OPACITY_ACTIVE).toBeGreaterThan(RING_BG_OPACITY_IDLE);
  });

  test("knob border more opaque when active", () => {
    expect(KNOB_BORDER_OPACITY_ACTIVE).toBeGreaterThan(KNOB_BORDER_OPACITY_IDLE);
  });

  test("knob background more opaque when active", () => {
    expect(KNOB_BG_OPACITY_ACTIVE).toBeGreaterThan(KNOB_BG_OPACITY_IDLE);
  });

  test("knob dot fully opaque when active", () => {
    expect(KNOB_DOT_OPACITY_ACTIVE).toBe(1.0);
  });
});
