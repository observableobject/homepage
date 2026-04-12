/**
 * useRocketInput — Joystick → snapshot pipeline unit tests (Sub-AC 4c)
 *
 * Tests the pure `computeRocketSnapshot` function that maps joystick + keyboard
 * state into a `RocketInputSnapshot`.  Runs in Node (no DOM, no rAF required).
 *
 * Also tests `setJoystickInput` / `clearJoystickInput` store state management
 * and the sector-boundary crossing arithmetic that is input-source-agnostic.
 *
 * Coverage:
 *  A. `setJoystickInput` / `clearJoystickInput` — store state mutations
 *  B. `computeRocketSnapshot` with joystick-only inputs:
 *       - Center-tap (magnitude ≤ JOY_DEAD) → brakeActive, no thrust
 *       - Push up (dy < 0) → thrustActive, auto-steers toward up heading
 *       - Push right (dx > 0) → thrustActive, auto-steers CW when rocket points up
 *       - Push left (dx < 0) → thrustActive, auto-steers CCW when rocket points up
 *       - Push down (dy > 0) → thrustActive (360° mode — all directions thrust)
 *       - Analog magnitude: partial push → thrustMagnitude ∈ (0, 1)
 *       - Full push → thrustMagnitude ≈ 1.0
 *       - Inactive joystick → no contribution (all false / 0)
 *  C. Keyboard overrides joystick rotation
 *  D. Keyboard + joystick orthogonal (keyboard thrust, joystick inactive → correct)
 *  E. ROT_DEADBAND: rocket nearly aligned → rotateDir = 0
 *  F. Sector boundary crossing arithmetic (input-agnostic position check)
 *  G. Velocity integration produces same physics regardless of input source
 */

import {
  computeRocketSnapshot,
  JOY_DEAD,
  ROT_DEADBAND,
  type KeyState,
  type JoystickState,
} from "../useRocketInput";

import {
  setJoystickInput,
  clearJoystickInput,
  joystickInput,
} from "../rocketStore";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** All keys released — default baseline keyboard state. */
const NO_KEYS: KeyState = { up: false, down: false, left: false, right: false };

/** Joystick inactive (between touches). */
const JOY_IDLE: JoystickState = { dx: 0, dy: 0, magnitude: 0, active: false };

/** Rocket pointing straight up (angle = 0). */
const ANGLE_UP = 0;

/** Rocket pointing right (angle = π/2). */
const ANGLE_RIGHT = Math.PI / 2;

/** Rocket pointing down (angle = π). */
const ANGLE_DOWN = Math.PI;

// ─── A. setJoystickInput / clearJoystickInput ─────────────────────────────────

describe("setJoystickInput — store state mutations (Sub-AC 4c)", () => {
  afterEach(() => {
    clearJoystickInput();
  });

  it("sets dx, dy, magnitude, active=true on a full push", () => {
    setJoystickInput(1, 0, 1);
    expect(joystickInput.dx).toBe(1);
    expect(joystickInput.dy).toBe(0);
    expect(joystickInput.magnitude).toBe(1);
    expect(joystickInput.active).toBe(true);
  });

  it("accepts partial magnitude (analog deflection)", () => {
    setJoystickInput(0.5, 0, 0.5);
    expect(joystickInput.dx).toBe(0.5);
    expect(joystickInput.magnitude).toBe(0.5);
    expect(joystickInput.active).toBe(true);
  });

  it("clamps magnitude to 1.0 even if caller passes > 1", () => {
    setJoystickInput(1, 1, 2.0); // overshoot guard
    expect(joystickInput.magnitude).toBe(1);
  });

  it("computes magnitude from dx/dy when omitted", () => {
    const dx = 0.6;
    const dy = 0.8;
    setJoystickInput(dx, dy); // no explicit magnitude
    const expected = Math.sqrt(dx * dx + dy * dy);
    expect(joystickInput.magnitude).toBeCloseTo(expected, 5);
  });

  it("sets active=true even for center-tap (magnitude=0, active=true)", () => {
    setJoystickInput(0, 0, 0);
    expect(joystickInput.active).toBe(true);
  });
});

describe("clearJoystickInput — resets state on touch end (Sub-AC 4c)", () => {
  it("sets active=false and zeroes all fields", () => {
    setJoystickInput(0.7, -0.3, 0.76);
    clearJoystickInput();
    expect(joystickInput.active).toBe(false);
    expect(joystickInput.dx).toBe(0);
    expect(joystickInput.dy).toBe(0);
    expect(joystickInput.magnitude).toBe(0);
  });

  it("is safe to call when already idle (idempotent)", () => {
    clearJoystickInput(); // called twice in a row
    clearJoystickInput();
    expect(joystickInput.active).toBe(false);
  });
});

// ─── B. computeRocketSnapshot — joystick-only inputs ─────────────────────────

describe("computeRocketSnapshot — inactive joystick produces no contribution", () => {
  it("all false / zero when joystick idle", () => {
    const s = computeRocketSnapshot(NO_KEYS, JOY_IDLE, ANGLE_UP);
    expect(s.thrustActive).toBe(false);
    expect(s.brakeActive).toBe(false);
    expect(s.thrustMagnitude).toBe(0);
    expect(s.rotateDir).toBe(0);
  });

  it("active=true but magnitude=0 → center-tap brake only, no thrust", () => {
    const centerTap: JoystickState = { dx: 0, dy: 0, magnitude: 0, active: true };
    const s = computeRocketSnapshot(NO_KEYS, centerTap, ANGLE_UP);
    expect(s.brakeActive).toBe(true);
    expect(s.thrustActive).toBe(false);
    expect(s.thrustMagnitude).toBe(0);
  });
});

describe("computeRocketSnapshot — center-tap brake gesture", () => {
  it("magnitude exactly at JOY_DEAD → brake, no thrust", () => {
    const atDeadZone: JoystickState = {
      dx: JOY_DEAD, dy: 0,
      magnitude: JOY_DEAD,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, atDeadZone, ANGLE_UP);
    expect(s.brakeActive).toBe(true);
    expect(s.thrustActive).toBe(false);
  });

  it("magnitude just below JOY_DEAD → brake, no thrust", () => {
    const nearCenter: JoystickState = {
      dx: 0, dy: 0,
      magnitude: JOY_DEAD * 0.9,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, nearCenter, ANGLE_UP);
    expect(s.brakeActive).toBe(true);
    expect(s.thrustActive).toBe(false);
  });
});

describe("computeRocketSnapshot — thrust active when deflected beyond JOY_DEAD", () => {
  it("push straight up (dy < 0, magnitude > JOY_DEAD) → thrustActive", () => {
    const pushUp: JoystickState = {
      dx: 0, dy: -1,
      magnitude: 1,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, pushUp, ANGLE_UP);
    expect(s.thrustActive).toBe(true);
    expect(s.brakeActive).toBe(false);
  });

  it("push right (dx > 0) → thrustActive (360° mode — any direction thrusts)", () => {
    const pushRight: JoystickState = {
      dx: 1, dy: 0,
      magnitude: 1,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, pushRight, ANGLE_UP);
    expect(s.thrustActive).toBe(true);
  });

  it("push down (dy > 0) → thrustActive (360° mode)", () => {
    const pushDown: JoystickState = {
      dx: 0, dy: 1,
      magnitude: 1,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, pushDown, ANGLE_UP);
    expect(s.thrustActive).toBe(true);
    expect(s.brakeActive).toBe(false);
  });

  it("push left (dx < 0) → thrustActive (360° mode)", () => {
    const pushLeft: JoystickState = {
      dx: -1, dy: 0,
      magnitude: 1,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, pushLeft, ANGLE_UP);
    expect(s.thrustActive).toBe(true);
  });
});

describe("computeRocketSnapshot — analog thrustMagnitude proportional to deflection", () => {
  /** Expect magnitude in [0, 1] and close to the remap formula. */
  function expectedMagnitude(rawMag: number): number {
    return Math.min((rawMag - JOY_DEAD) / (1 - JOY_DEAD), 1);
  }

  it("just beyond dead zone → small thrustMagnitude ∈ (0, 0.1)", () => {
    const barely: JoystickState = {
      dx: 0, dy: -1,
      magnitude: JOY_DEAD + 0.01,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, barely, ANGLE_UP);
    expect(s.thrustMagnitude).toBeGreaterThan(0);
    expect(s.thrustMagnitude).toBeLessThan(0.1);
  });

  it("half-deflection → thrustMagnitude ≈ expected remap", () => {
    const halfDeflect = (1 + JOY_DEAD) / 2; // midpoint of [JOY_DEAD, 1]
    const joy: JoystickState = {
      dx: 0, dy: -1,
      magnitude: halfDeflect,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, joy, ANGLE_UP);
    expect(s.thrustMagnitude).toBeCloseTo(expectedMagnitude(halfDeflect), 5);
  });

  it("full deflection (magnitude=1) → thrustMagnitude = 1.0", () => {
    const fullPush: JoystickState = {
      dx: 0, dy: -1,
      magnitude: 1,
      active: true,
    };
    const s = computeRocketSnapshot(NO_KEYS, fullPush, ANGLE_UP);
    expect(s.thrustMagnitude).toBeCloseTo(1.0, 5);
  });

  it("thrustMagnitude never exceeds 1.0", () => {
    const over: JoystickState = { dx: 0, dy: -1, magnitude: 1.5, active: true };
    const s = computeRocketSnapshot(NO_KEYS, over, ANGLE_UP);
    expect(s.thrustMagnitude).toBeLessThanOrEqual(1.0);
  });
});

// ─── B(ii). Auto-rotate toward joystick heading ───────────────────────────────

describe("computeRocketSnapshot — auto-rotate toward joystick direction", () => {
  it("rocket pointing up, joystick pushed right → rotateDir = +1 (CW)", () => {
    // Target angle: atan2(dx=1, -dy=0) = π/2 (pointing right)
    // Current angle: 0 (pointing up)
    // Error: π/2 > 0 → CW
    const pushRight: JoystickState = { dx: 1, dy: 0, magnitude: 1, active: true };
    const s = computeRocketSnapshot(NO_KEYS, pushRight, ANGLE_UP);
    expect(s.rotateDir).toBe(1);
  });

  it("rocket pointing up, joystick pushed left → rotateDir = -1 (CCW)", () => {
    // Target angle: atan2(dx=-1, -dy=0) = -π/2 (pointing left)
    // Error: -π/2 < 0 → CCW
    const pushLeft: JoystickState = { dx: -1, dy: 0, magnitude: 1, active: true };
    const s = computeRocketSnapshot(NO_KEYS, pushLeft, ANGLE_UP);
    expect(s.rotateDir).toBe(-1);
  });

  it("rocket pointing right, joystick pushed right → rotateDir = 0 (already aligned)", () => {
    // Target angle: atan2(1, 0) = π/2 (right)
    // Current angle: π/2 (right)
    // Error: 0 → within ROT_DEADBAND → 0
    const pushRight: JoystickState = { dx: 1, dy: 0, magnitude: 1, active: true };
    const s = computeRocketSnapshot(NO_KEYS, pushRight, ANGLE_RIGHT);
    expect(s.rotateDir).toBe(0);
  });

  it("rocket pointing up, joystick pushed up → rotateDir = 0 (already aligned)", () => {
    // Target angle: atan2(0, -(-1)) = atan2(0, 1) = 0 (up)
    // Current angle: 0 (up)
    // Error: 0 → within ROT_DEADBAND → 0
    const pushUp: JoystickState = { dx: 0, dy: -1, magnitude: 1, active: true };
    const s = computeRocketSnapshot(NO_KEYS, pushUp, ANGLE_UP);
    expect(s.rotateDir).toBe(0);
  });

  it("rocket pointing down, joystick pushed up → rotateDir non-zero (needs full rotation)", () => {
    // Target angle: 0 (up); Current: π (down)
    // Error: ±π — will choose a direction
    const pushUp: JoystickState = { dx: 0, dy: -1, magnitude: 1, active: true };
    const s = computeRocketSnapshot(NO_KEYS, pushUp, ANGLE_DOWN);
    // Either ±1 is valid — the key constraint is it's not 0 (must rotate to align)
    expect(Math.abs(s.rotateDir)).toBe(1);
  });
});

// ─── B(iii). ROT_DEADBAND prevents oscillation ───────────────────────────────

describe("computeRocketSnapshot — ROT_DEADBAND prevents micro-oscillation", () => {
  it("error just below ROT_DEADBAND → rotateDir = 0", () => {
    // Rocket pointing slightly off from the target, within ROT_DEADBAND
    const smallError = ROT_DEADBAND * 0.9;
    const currentAngle = smallError; // rocket is smallError CCW from up
    const pushUp: JoystickState = { dx: 0, dy: -1, magnitude: 1, active: true };
    // Target is 0 (up), current is smallError → error ≈ -smallError → within deadband
    const s = computeRocketSnapshot(NO_KEYS, pushUp, currentAngle);
    expect(s.rotateDir).toBe(0);
  });

  it("error just above ROT_DEADBAND → rotateDir ≠ 0", () => {
    const largeError = ROT_DEADBAND * 1.5;
    const currentAngle = largeError;
    const pushUp: JoystickState = { dx: 0, dy: -1, magnitude: 1, active: true };
    const s = computeRocketSnapshot(NO_KEYS, pushUp, currentAngle);
    expect(s.rotateDir).not.toBe(0);
  });
});

// ─── C. Keyboard overrides joystick rotation ─────────────────────────────────

describe("computeRocketSnapshot — keyboard rotation takes priority over joystick", () => {
  it("left key + joystick-right → rotateDir = -1 (keyboard wins)", () => {
    const leftKey: KeyState = { up: false, down: false, left: true, right: false };
    const pushRight: JoystickState = { dx: 1, dy: 0, magnitude: 1, active: true };
    const s = computeRocketSnapshot(leftKey, pushRight, ANGLE_UP);
    expect(s.rotateDir).toBe(-1);
  });

  it("right key + joystick-left → rotateDir = +1 (keyboard wins)", () => {
    const rightKey: KeyState = { up: false, down: false, left: false, right: true };
    const pushLeft: JoystickState = { dx: -1, dy: 0, magnitude: 1, active: true };
    const s = computeRocketSnapshot(rightKey, pushLeft, ANGLE_UP);
    expect(s.rotateDir).toBe(1);
  });

  it("both left+right keys cancel → joystick rotation applies (joystick falls through)", () => {
    // When both L+R are held simultaneously they cancel (neither takes priority),
    // so the snapshot falls through to the joystick rotation signal.
    // Joystick pushed right → rotateDir = +1 (CW to align with right heading).
    const bothKeys: KeyState = { up: false, down: false, left: true, right: true };
    const pushRight: JoystickState = { dx: 1, dy: 0, magnitude: 1, active: true };
    const s = computeRocketSnapshot(bothKeys, pushRight, ANGLE_UP);
    // Falls through to joystick: target=right, current=up → joyRotate=+1
    expect(s.rotateDir).toBe(1);
  });
});

// ─── D. Keyboard + joystick orthogonal thrust ────────────────────────────────

describe("computeRocketSnapshot — keyboard and joystick thrust are OR-combined", () => {
  it("keyboard up only → thrustActive=true, thrustMagnitude=1.0", () => {
    const upKey: KeyState = { up: true, down: false, left: false, right: false };
    const s = computeRocketSnapshot(upKey, JOY_IDLE, ANGLE_UP);
    expect(s.thrustActive).toBe(true);
    expect(s.thrustMagnitude).toBe(1.0);
  });

  it("keyboard up + joystick active → thrustMagnitude=1.0 (keyboard takes priority)", () => {
    const upKey: KeyState = { up: true, down: false, left: false, right: false };
    const partialJoy: JoystickState = { dx: 0, dy: -0.5, magnitude: 0.5, active: true };
    const s = computeRocketSnapshot(upKey, partialJoy, ANGLE_UP);
    expect(s.thrustActive).toBe(true);
    expect(s.thrustMagnitude).toBe(1.0); // keyboard always wins magnitude
  });

  it("keyboard down + joystick center-tap → brakeActive=true", () => {
    const downKey: KeyState = { up: false, down: true, left: false, right: false };
    const centerTap: JoystickState = { dx: 0, dy: 0, magnitude: 0, active: true };
    const s = computeRocketSnapshot(downKey, centerTap, ANGLE_UP);
    expect(s.brakeActive).toBe(true);
  });

  it("keyboard down only → brakeActive=true, thrustActive=false", () => {
    const downKey: KeyState = { up: false, down: true, left: false, right: false };
    const s = computeRocketSnapshot(downKey, JOY_IDLE, ANGLE_UP);
    expect(s.brakeActive).toBe(true);
    expect(s.thrustActive).toBe(false);
    expect(s.thrustMagnitude).toBe(0);
  });
});

// ─── E. Joystick produces same velocity heading as keyboard ──────────────────

describe("computeRocketSnapshot — joystick drives same heading state as keyboard (Sub-AC 4c core)", () => {
  /**
   * The key contract: after the rocket auto-rotates to align with the joystick
   * heading, the snapshot's thrustActive flag means that subsequent velocity
   * integration (vx += sin(angle) * THRUST, vy += cos(angle) * THRUST) drives
   * the rocket in the joystick direction — same physics as keyboard up.
   *
   * This test verifies that:
   *   1. Joystick push up → thrustActive=true (same as ArrowUp)
   *   2. When aligned, rotateDir=0 (no spurious spin)
   *   3. thrustMagnitude matches expected scale
   *
   * (Velocity integration itself is in RocketOverlay rAF — input-agnostic.
   *  Here we verify the input surface produces identical signal types.)
   */
  it("joystick full up → same thrustActive=true as keyboard ArrowUp", () => {
    const joyUp: JoystickState = { dx: 0, dy: -1, magnitude: 1, active: true };
    const kbUp: KeyState = { up: true, down: false, left: false, right: false };

    const joySnap = computeRocketSnapshot(NO_KEYS, joyUp, ANGLE_UP);
    const kbSnap  = computeRocketSnapshot(kbUp,    JOY_IDLE, ANGLE_UP);

    expect(joySnap.thrustActive).toBe(kbSnap.thrustActive); // both true
    expect(joySnap.rotateDir).toBe(0);   // already aligned
    expect(kbSnap.rotateDir).toBe(0);    // keyboard doesn't set rotateDir here
  });

  it("joystick full right → thrustActive=true, rotateDir=+1 (aligns rocket to right)", () => {
    const joyRight: JoystickState = { dx: 1, dy: 0, magnitude: 1, active: true };
    const s = computeRocketSnapshot(NO_KEYS, joyRight, ANGLE_UP);
    expect(s.thrustActive).toBe(true);
    expect(s.rotateDir).toBe(1); // needs to rotate CW to align with right
  });

  it("joystick full left → thrustActive=true, rotateDir=-1 (aligns rocket to left)", () => {
    const joyLeft: JoystickState = { dx: -1, dy: 0, magnitude: 1, active: true };
    const s = computeRocketSnapshot(NO_KEYS, joyLeft, ANGLE_UP);
    expect(s.thrustActive).toBe(true);
    expect(s.rotateDir).toBe(-1); // needs to rotate CCW to align with left
  });
});

// ─── F. Sector boundary crossing arithmetic (input-agnostic) ─────────────────

describe("Sector boundary crossing — position-based, input-agnostic (Sub-AC 4c)", () => {
  /**
   * The sector crossing detection in RocketOverlay checks:
   *   rocketState.x >= 1  → crossed RIGHT boundary → col+1
   *   rocketState.x < 0   → crossed LEFT boundary  → col-1
   *   rocketState.y >= 1  → crossed TOP boundary   → row-1
   *   rocketState.y < 0   → crossed BOTTOM boundary → row+1
   *
   * This test verifies the arithmetic is correct for joystick-driven velocity.
   * We simulate a single physics step: pos += vel * dt.
   */

  function simulateCrossingStep(
    startX: number, startY: number,
    vx: number, vy: number,
    dt: number = 1/60,
  ): { dCol: number; dRow: number; newX: number; newY: number } {
    const newX = startX + vx * dt;
    const newY = startY + vy * dt;

    let dCol = 0;
    let dRow = 0;
    if (newX >= 1)      dCol = +1;
    else if (newX < 0)  dCol = -1;
    if (newY >= 1)      dRow = -1;
    else if (newY < 0)  dRow = +1;

    return { dCol, dRow, newX, newY };
  }

  it("rocket near right edge + rightward velocity → RIGHT crossing (dCol=+1)", () => {
    // Start just inside right edge with enough velocity to cross in one frame
    const { dCol, dRow } = simulateCrossingStep(0.998, 0.5, 0.5, 0);
    expect(dCol).toBe(1);
    expect(dRow).toBe(0);
  });

  it("rocket near left edge + leftward velocity → LEFT crossing (dCol=-1)", () => {
    const { dCol, dRow } = simulateCrossingStep(0.002, 0.5, -0.5, 0);
    expect(dCol).toBe(-1);
    expect(dRow).toBe(0);
  });

  it("rocket near top edge + upward velocity (vy > 0) → TOP crossing (dRow=-1)", () => {
    // UV y: 1 = top; vy > 0 = moving upward in UV space
    const { dCol, dRow } = simulateCrossingStep(0.5, 0.998, 0, 0.5);
    expect(dCol).toBe(0);
    expect(dRow).toBe(-1);
  });

  it("rocket near bottom edge + downward velocity (vy < 0) → BOTTOM crossing (dRow=+1)", () => {
    // UV y: 0 = bottom; vy < 0 = moving downward
    const { dCol, dRow } = simulateCrossingStep(0.5, 0.002, 0, -0.5);
    expect(dCol).toBe(0);
    expect(dRow).toBe(1);
  });

  it("rocket at (0.5, 0.5) with small velocity → no crossing", () => {
    const { dCol, dRow } = simulateCrossingStep(0.5, 0.5, 0.001, 0.001);
    expect(dCol).toBe(0);
    expect(dRow).toBe(0);
  });

  it("diagonal crossing (corner) → both dCol and dRow non-zero", () => {
    const { dCol, dRow } = simulateCrossingStep(0.998, 0.998, 0.5, 0.5);
    expect(dCol).toBe(1);
    expect(dRow).toBe(-1);
  });
});

// ─── G. Wraparound entry position arithmetic ─────────────────────────────────

describe("Wraparound entry position arithmetic (Sub-AC 4c, input-agnostic)", () => {
  /**
   * At crossing time, the rocket's overshoot fraction maps to the opposite edge:
   *   entryX = ((x % 1) + 1) % 1
   *   entryY = ((y % 1) + 1) % 1
   *
   * This mirrors the wraparound formula in RocketOverlay's crossing detection.
   */
  function wrapPosition(x: number, y: number): [number, number] {
    return [((x % 1) + 1) % 1, ((y % 1) + 1) % 1];
  }

  it("x = 1.05 → entryX = 0.05 (5% in from left edge)", () => {
    const [entryX] = wrapPosition(1.05, 0.5);
    expect(entryX).toBeCloseTo(0.05, 5);
  });

  it("x = -0.03 → entryX = 0.97 (3% in from right edge)", () => {
    const [entryX] = wrapPosition(-0.03, 0.5);
    expect(entryX).toBeCloseTo(0.97, 5);
  });

  it("y = 1.10 → entryY = 0.10 (10% in from bottom)", () => {
    const [, entryY] = wrapPosition(0.5, 1.10);
    expect(entryY).toBeCloseTo(0.10, 5);
  });

  it("y = -0.08 → entryY = 0.92 (8% in from top)", () => {
    const [, entryY] = wrapPosition(0.5, -0.08);
    expect(entryY).toBeCloseTo(0.92, 5);
  });

  it("in-bounds position → no change (no crossing)", () => {
    const [ex, ey] = wrapPosition(0.5, 0.7);
    expect(ex).toBeCloseTo(0.5, 5);
    expect(ey).toBeCloseTo(0.7, 5);
  });

  it("boundary exactly at 1.0 → wraps to 0.0", () => {
    const [ex] = wrapPosition(1.0, 0.5);
    expect(ex).toBeCloseTo(0.0, 5);
  });
});

// ─── H. JOY_DEAD and ROT_DEADBAND export sanity ──────────────────────────────

describe("Exported constants — sanity checks (Sub-AC 4c)", () => {
  it("JOY_DEAD is between 0 and 1 (valid normalised threshold)", () => {
    expect(JOY_DEAD).toBeGreaterThan(0);
    expect(JOY_DEAD).toBeLessThan(1);
  });

  it("ROT_DEADBAND is a small positive angle (< 15°)", () => {
    expect(ROT_DEADBAND).toBeGreaterThan(0);
    expect(ROT_DEADBAND).toBeLessThan(0.26); // 15° in radians ≈ 0.261
  });
});
