/**
 * VirtualJoystick — Draggable thumb nub interaction unit tests (AC 4b)
 *
 * Tests the pure `computeJoystickDelta` function that powers both the touch
 * and pointer event handlers.  Runs in the Node environment (no DOM required)
 * because the function has zero DOM dependencies.
 *
 * Covers:
 *  - Zero displacement at ring centre
 *  - Correct direction signs (+x = right, +y = down)
 *  - Clamping: displacement beyond maxTravel is clamped to the ring boundary
 *  - Normalisation: output values are always ∈ [-1, +1]
 *  - Diagonal clamping: magnitude is clamped (not per-axis)
 *  - Custom maxTravel override works correctly
 *  - Degenerate case: maxTravel = 0 returns zero vector
 *  - Dead zone: touches within DEAD_ZONE_RADIUS output zero norm/magnitude
 *  - Magnitude: 5th return element equals sqrt(normX²+normY²)
 */

import { computeJoystickDelta, MAX_TRAVEL, DEAD_ZONE_RADIUS } from "../VirtualJoystick";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Ring centre used throughout tests — arbitrary but consistent. */
const CX = 300;
const CY = 400;

// ─── Zero displacement ────────────────────────────────────────────────────────

describe("computeJoystickDelta — zero displacement at ring centre", () => {
  test("touch exactly at ring centre → [0, 0, 0, 0]", () => {
    const [rawX, rawY, normX, normY] = computeJoystickDelta(CX, CY, CX, CY);
    expect(rawX).toBe(0);
    expect(rawY).toBe(0);
    expect(normX).toBe(0);
    expect(normY).toBe(0);
  });
});

// ─── Direction signs ──────────────────────────────────────────────────────────

describe("computeJoystickDelta — direction sign conventions", () => {
  test("touch to the right of centre → normX > 0, normY ≈ 0", () => {
    const [, , normX, normY] = computeJoystickDelta(CX, CY, CX + 10, CY);
    expect(normX).toBeGreaterThan(0);
    expect(normY).toBeCloseTo(0, 5);
  });

  test("touch to the left of centre → normX < 0, normY ≈ 0", () => {
    const [, , normX, normY] = computeJoystickDelta(CX, CY, CX - 10, CY);
    expect(normX).toBeLessThan(0);
    expect(normY).toBeCloseTo(0, 5);
  });

  test("touch below centre → normY > 0, normX ≈ 0 (screen-down = +y)", () => {
    const [, , normX, normY] = computeJoystickDelta(CX, CY, CX, CY + 10);
    expect(normY).toBeGreaterThan(0);
    expect(normX).toBeCloseTo(0, 5);
  });

  test("touch above centre → normY < 0, normX ≈ 0", () => {
    const [, , normX, normY] = computeJoystickDelta(CX, CY, CX, CY - 10);
    expect(normY).toBeLessThan(0);
    expect(normX).toBeCloseTo(0, 5);
  });
});

// ─── No clamping within range ─────────────────────────────────────────────────

describe("computeJoystickDelta — no clamping within ring bounds", () => {
  test("displacement exactly at MAX_TRAVEL to the right → normX = 1", () => {
    const [rawX, , normX] = computeJoystickDelta(CX, CY, CX + MAX_TRAVEL, CY);
    expect(rawX).toBeCloseTo(MAX_TRAVEL, 5);
    expect(normX).toBeCloseTo(1, 5);
  });

  test("displacement exactly at MAX_TRAVEL upward → normY = -1", () => {
    const [, rawY, , normY] = computeJoystickDelta(CX, CY, CX, CY - MAX_TRAVEL);
    expect(rawY).toBeCloseTo(-MAX_TRAVEL, 5);
    expect(normY).toBeCloseTo(-1, 5);
  });
});

// ─── Clamping beyond ring boundary ───────────────────────────────────────────

describe("computeJoystickDelta — clamping when touch exceeds ring radius", () => {
  test("far right touch → rawX clamped to MAX_TRAVEL, normX = 1", () => {
    const far = CX + MAX_TRAVEL * 5;
    const [rawX, rawY, normX, normY] = computeJoystickDelta(CX, CY, far, CY);
    expect(rawX).toBeCloseTo(MAX_TRAVEL, 5);
    expect(rawY).toBeCloseTo(0, 5);
    expect(normX).toBeCloseTo(1, 5);
    expect(normY).toBeCloseTo(0, 5);
  });

  test("far left touch → rawX clamped to -MAX_TRAVEL, normX = -1", () => {
    const far = CX - MAX_TRAVEL * 5;
    const [rawX, , normX] = computeJoystickDelta(CX, CY, far, CY);
    expect(rawX).toBeCloseTo(-MAX_TRAVEL, 5);
    expect(normX).toBeCloseTo(-1, 5);
  });

  test("far down touch → rawY clamped to MAX_TRAVEL, normY = 1", () => {
    const far = CY + MAX_TRAVEL * 5;
    const [, rawY, , normY] = computeJoystickDelta(CX, CY, CX, far);
    expect(rawY).toBeCloseTo(MAX_TRAVEL, 5);
    expect(normY).toBeCloseTo(1, 5);
  });

  test("far up touch → rawY clamped to -MAX_TRAVEL, normY = -1", () => {
    const far = CY - MAX_TRAVEL * 5;
    const [, rawY, , normY] = computeJoystickDelta(CX, CY, CX, far);
    expect(rawY).toBeCloseTo(-MAX_TRAVEL, 5);
    expect(normY).toBeCloseTo(-1, 5);
  });
});

// ─── Normalised output range ──────────────────────────────────────────────────

describe("computeJoystickDelta — normalised output always ∈ [-1, +1]", () => {
  const testPoints: Array<[number, number]> = [
    [CX + MAX_TRAVEL * 2, CY],
    [CX - MAX_TRAVEL * 2, CY],
    [CX, CY + MAX_TRAVEL * 2],
    [CX, CY - MAX_TRAVEL * 2],
    [CX + MAX_TRAVEL * 3, CY + MAX_TRAVEL * 3],  // diagonal far corner
    [CX - MAX_TRAVEL * 3, CY - MAX_TRAVEL * 3],
    [CX + 1, CY + 1],                             // small near-centre
    [CX + MAX_TRAVEL * 0.5, CY + MAX_TRAVEL * 0.5], // half-way diagonal
  ];

  test.each(testPoints)(
    "touch at (%d, %d) → normX and normY both ∈ [-1, +1]",
    (tx, ty) => {
      const [, , normX, normY] = computeJoystickDelta(CX, CY, tx, ty);
      expect(normX).toBeGreaterThanOrEqual(-1);
      expect(normX).toBeLessThanOrEqual(1);
      expect(normY).toBeGreaterThanOrEqual(-1);
      expect(normY).toBeLessThanOrEqual(1);
    }
  );
});

// ─── Diagonal clamping (circular, not square) ─────────────────────────────────

describe("computeJoystickDelta — clamping is circular (not per-axis)", () => {
  test("diagonal far touch → magnitude of raw vector equals MAX_TRAVEL", () => {
    // 45° diagonal at 3× MAX_TRAVEL distance — should be clamped to circle edge
    const angle = Math.PI / 4;
    const tx = CX + Math.cos(angle) * MAX_TRAVEL * 3;
    const ty = CY + Math.sin(angle) * MAX_TRAVEL * 3;

    const [rawX, rawY] = computeJoystickDelta(CX, CY, tx, ty);
    const magnitude = Math.sqrt(rawX * rawX + rawY * rawY);

    expect(magnitude).toBeCloseTo(MAX_TRAVEL, 4);
  });

  test("diagonal within bounds → no clamping applied", () => {
    // 45° at 0.5 × MAX_TRAVEL — within circle, should not be scaled
    const angle = Math.PI / 4;
    const offset = MAX_TRAVEL * 0.5;
    const tx = CX + Math.cos(angle) * offset;
    const ty = CY + Math.sin(angle) * offset;

    const [rawX, rawY] = computeJoystickDelta(CX, CY, tx, ty);
    const magnitude = Math.sqrt(rawX * rawX + rawY * rawY);

    // Should equal the actual offset (no clamping)
    expect(magnitude).toBeCloseTo(offset, 4);
  });

  test("clamped diagonal: normX² + normY² ≈ 1 at full extension", () => {
    const angle = Math.PI / 3; // 60°
    const tx = CX + Math.cos(angle) * MAX_TRAVEL * 5;
    const ty = CY + Math.sin(angle) * MAX_TRAVEL * 5;

    const [, , normX, normY] = computeJoystickDelta(CX, CY, tx, ty);
    const normMag = Math.sqrt(normX * normX + normY * normY);

    expect(normMag).toBeCloseTo(1, 4);
  });
});

// ─── Custom maxTravel override ────────────────────────────────────────────────

describe("computeJoystickDelta — custom maxTravel parameter", () => {
  test("custom maxTravel = 100 → normX = 1 at 100px right", () => {
    const [rawX, , normX] = computeJoystickDelta(CX, CY, CX + 100, CY, 100);
    expect(rawX).toBeCloseTo(100, 5);
    expect(normX).toBeCloseTo(1, 5);
  });

  test("custom maxTravel = 100 → clamps at 200px", () => {
    const [rawX, , normX] = computeJoystickDelta(CX, CY, CX + 200, CY, 100);
    expect(rawX).toBeCloseTo(100, 5);
    expect(normX).toBeCloseTo(1, 5);
  });

  test("small maxTravel = 10 → still normalises correctly", () => {
    const [, , normX, normY] = computeJoystickDelta(CX, CY, CX + 5, CY, 10);
    expect(normX).toBeCloseTo(0.5, 5);
    expect(normY).toBeCloseTo(0, 5);
  });
});

// ─── Degenerate case ──────────────────────────────────────────────────────────

describe("computeJoystickDelta — degenerate edge cases", () => {
  test("maxTravel = 0 → returns zero vector (no division by zero)", () => {
    const result = computeJoystickDelta(CX, CY, CX + 50, CY, 0);
    const [rawX, rawY, normX, normY] = result;
    expect(rawX).toBe(0);
    expect(rawY).toBe(0);
    expect(normX).toBe(0);
    expect(normY).toBe(0);
  });

  test("touch exactly at ring centre with any maxTravel → rawX=rawY=normX=normY=0", () => {
    const [rawX, rawY, normX, normY] = computeJoystickDelta(CX, CY, CX, CY, 50);
    expect(rawX).toBe(0);
    expect(rawY).toBe(0);
    expect(normX).toBe(0);
    expect(normY).toBe(0);
  });
});

// ─── Consistency with MAX_TRAVEL constant ─────────────────────────────────────

describe("computeJoystickDelta — default maxTravel matches MAX_TRAVEL export", () => {
  test("default maxTravel equals exported MAX_TRAVEL constant", () => {
    // Call with explicit MAX_TRAVEL and compare against default
    const withDefault = computeJoystickDelta(CX, CY, CX + MAX_TRAVEL * 2, CY);
    const withExplicit = computeJoystickDelta(CX, CY, CX + MAX_TRAVEL * 2, CY, MAX_TRAVEL);
    expect(withDefault).toEqual(withExplicit);
  });
});

// ─── 5-tuple return shape ─────────────────────────────────────────────────────

describe("computeJoystickDelta — returns 5-element tuple", () => {
  test("returns exactly 5 elements", () => {
    const result = computeJoystickDelta(CX, CY, CX + MAX_TRAVEL, CY);
    expect(result).toHaveLength(5);
  });

  test("5th element is magnitude (Euclidean length of normX/normY)", () => {
    const [, , normX, normY, magnitude] = computeJoystickDelta(
      CX, CY, CX + MAX_TRAVEL * 0.7, CY + MAX_TRAVEL * 0.3
    );
    const expected = Math.sqrt(normX * normX + normY * normY);
    expect(magnitude).toBeCloseTo(expected, 5);
  });

  test("magnitude is 1.0 at full ring extension (right)", () => {
    const [, , , , magnitude] = computeJoystickDelta(CX, CY, CX + MAX_TRAVEL * 5, CY);
    expect(magnitude).toBeCloseTo(1.0, 5);
  });

  test("magnitude is 0 at ring centre", () => {
    const [, , , , magnitude] = computeJoystickDelta(CX, CY, CX, CY);
    expect(magnitude).toBe(0);
  });

  test("magnitude always ∈ [0, 1]", () => {
    const points: Array<[number, number]> = [
      [CX + MAX_TRAVEL * 2, CY],
      [CX - MAX_TRAVEL * 3, CY + MAX_TRAVEL * 3],
      [CX + MAX_TRAVEL * 0.5, CY - MAX_TRAVEL * 0.5],
    ];
    for (const [tx, ty] of points) {
      const [, , , , mag] = computeJoystickDelta(CX, CY, tx, ty);
      expect(mag).toBeGreaterThanOrEqual(0);
      expect(mag).toBeLessThanOrEqual(1);
    }
  });
});

// ─── Dead zone ────────────────────────────────────────────────────────────────

describe("computeJoystickDelta — dead zone filtering", () => {
  test("DEAD_ZONE_RADIUS constant is positive and smaller than MAX_TRAVEL", () => {
    expect(DEAD_ZONE_RADIUS).toBeGreaterThan(0);
    expect(DEAD_ZONE_RADIUS).toBeLessThan(MAX_TRAVEL);
  });

  test("touch within dead zone → normX=0, normY=0, magnitude=0", () => {
    // Move to just inside dead zone (< DEAD_ZONE_RADIUS from centre)
    const inDeadZone = DEAD_ZONE_RADIUS * 0.5;
    const [, , normX, normY, magnitude] = computeJoystickDelta(
      CX, CY, CX + inDeadZone, CY
    );
    expect(normX).toBe(0);
    expect(normY).toBe(0);
    expect(magnitude).toBe(0);
  });

  test("touch at exactly dead zone boundary → normX=0, normY=0, magnitude=0", () => {
    const [, , normX, normY, magnitude] = computeJoystickDelta(
      CX, CY, CX + DEAD_ZONE_RADIUS, CY
    );
    expect(normX).toBe(0);
    expect(normY).toBe(0);
    expect(magnitude).toBe(0);
  });

  test("touch just beyond dead zone → non-zero output", () => {
    const justOutside = DEAD_ZONE_RADIUS + 1;
    const [, , normX, normY, magnitude] = computeJoystickDelta(
      CX, CY, CX + justOutside, CY
    );
    expect(normX).toBeGreaterThan(0);
    expect(normY).toBeCloseTo(0, 5);
    expect(magnitude).toBeGreaterThan(0);
  });

  test("dead zone: rawX/rawY still track finger position (visual knob follows touch)", () => {
    // Even inside dead zone, raw pixel offset reflects the actual touch position
    // so the visual knob tracks where the user is touching.
    const inDeadZone = DEAD_ZONE_RADIUS * 0.5;
    const [rawX, rawY] = computeJoystickDelta(CX, CY, CX + inDeadZone, CY);
    // rawX should equal the actual displacement (not forced to 0)
    expect(rawX).toBeCloseTo(inDeadZone, 5);
    expect(rawY).toBeCloseTo(0, 5);
  });

  test("dead zone: diagonal within dead zone → normX=normY=0", () => {
    // Diagonal touch that is within dead zone circle
    const angle = Math.PI / 4;
    const dist = DEAD_ZONE_RADIUS * 0.8;
    const tx = CX + Math.cos(angle) * dist;
    const ty = CY + Math.sin(angle) * dist;
    const [, , normX, normY, magnitude] = computeJoystickDelta(CX, CY, tx, ty);
    expect(normX).toBe(0);
    expect(normY).toBe(0);
    expect(magnitude).toBe(0);
  });

  test("custom deadZone override works", () => {
    // Pass explicit dead zone larger than default; touch at DEAD_ZONE_RADIUS+1
    // (which is normally outside dead zone) should now be inside.
    const bigDeadZone = DEAD_ZONE_RADIUS + 5;
    const touch = DEAD_ZONE_RADIUS + 1; // inside bigDeadZone
    const [, , normX, normY, magnitude] = computeJoystickDelta(
      CX, CY, CX + touch, CY, MAX_TRAVEL, bigDeadZone
    );
    expect(normX).toBe(0);
    expect(normY).toBe(0);
    expect(magnitude).toBe(0);
  });

  test("deadZone=0 disables dead zone — any non-zero displacement produces output", () => {
    const [, , normX, , magnitude] = computeJoystickDelta(
      CX, CY, CX + 1, CY, MAX_TRAVEL, 0
    );
    expect(normX).toBeGreaterThan(0);
    expect(magnitude).toBeGreaterThan(0);
  });
});
