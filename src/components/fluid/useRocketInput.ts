"use client";

/**
 * useRocketInput.ts — Rocket arrow-key input handler
 *
 * Registers keydown/keyup listeners on `window` for the four arrow keys.
 * Maintains a live key-state map in a ref (no React re-renders on key events).
 * Exposes `getSnapshot()` — a stable, zero-allocation per-frame read that
 * returns the current `RocketInputSnapshot` for the rocket update loop.
 *
 * Key mapping:
 *   ArrowUp    → thrustActive  (main engine on)
 *   ArrowDown  → brakeActive   (retro / drag boost)
 *   ArrowLeft  → rotateDir -1  (rotate counter-clockwise)
 *   ArrowRight → rotateDir +1  (rotate clockwise)
 *
 * Design notes:
 *   - Ref-based state avoids triggering React renders during the rAF loop.
 *   - preventDefault() on arrow keys suppresses page-scroll while flying.
 *   - Cleanup is handled by the returned hook teardown (useEffect return fn).
 *   - No game-logic, no failure states — pure input surface.
 */

import { useEffect, useRef, useCallback } from "react";
import { joystickInput, rocketState } from "./rocketStore";

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * Per-frame input snapshot consumed by the rocket physics update loop.
 *
 * Semantics:
 *   thrustActive   — main engine firing (ArrowUp held OR joystick pushed up)
 *   brakeActive    — retro thrust / extra drag (ArrowDown held, joystick pushed
 *                    down, OR center-tap: joystick active within dead zone)
 *   rotateDir      — rotation direction: -1 = CCW, 0 = none, +1 = CW
 *   thrustMagnitude — analog thrust scale ∈ [0, 1].
 *                    Arrow keys always produce 1.0 when active.
 *                    Joystick scales linearly with knob deflection beyond the
 *                    dead zone: 0.0 at dead-zone edge → 1.0 at full deflection.
 *                    Physics should multiply THRUST_ACCEL by this value so a
 *                    gentle joystick nudge produces proportionally less thrust.
 */
export interface RocketInputSnapshot {
  thrustActive: boolean;
  brakeActive: boolean;
  /** -1 | 0 | 1 */
  rotateDir: -1 | 0 | 1;
  /**
   * Analog thrust scale ∈ [0, 1].
   * 1.0 for arrow-key thrust; proportional to joystick deflection beyond dead zone.
   * 0.0 when neither thrust source is active.
   */
  thrustMagnitude: number;
}

/** Internal mutable key-state map — never exposed directly. */
export interface KeyState {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
}

/** Joystick input state consumed by computeRocketSnapshot (exported for tests). */
export interface JoystickState {
  dx: number;
  dy: number;
  magnitude: number;
  active: boolean;
}

const ARROW_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

/**
 * Dead-zone radius for joystick input in normalised units [0,1].
 * Avoids accidental micro-inputs near the knob centre.
 * Exported for unit-testing snapshot computation.
 */
export const JOY_DEAD = 0.25;

/**
 * Angular dead-band for joystick auto-rotate in radians (~4.6°).
 * When the angular error between the joystick target heading and the current
 * rocket heading is below this threshold, `rotateDir` is returned as 0 to
 * prevent oscillation when the rocket is nearly aligned.
 * Exported for unit-testing.
 */
export const ROT_DEADBAND = 0.08;

// ─── Pure snapshot computation ────────────────────────────────────────────────

/**
 * computeRocketSnapshot — Pure function: derive a RocketInputSnapshot from
 * keyboard state, joystick state, and the current rocket heading angle.
 *
 * Extracted from the hot-path hook so it can be unit-tested without a DOM,
 * React renderer, or requestAnimationFrame setup.
 *
 * Control mapping (360° joystick mode):
 *   Joystick active + magnitude > JOY_DEAD  → thrust + auto-rotate toward joystick
 *   Joystick active + magnitude ≤ JOY_DEAD  → center-tap brake gesture
 *   ArrowUp held                             → thrust (full magnitude 1.0)
 *   ArrowDown held                           → brake
 *   ArrowLeft / ArrowRight                   → override rotation direction
 *
 * Auto-rotate heading (joystick):
 *   Target heading  = atan2(joy.dx, -joy.dy)   (screen-space → UV convention)
 *   Angular error   = target − current (wrapped to [-π, π])
 *   |error| < ROT_DEADBAND  → rotateDir = 0 (already aligned)
 *   error > 0               → rotateDir = +1 (rotate CW, clockwise)
 *   error < 0               → rotateDir = -1 (rotate CCW)
 *
 * Analog thrust magnitude:
 *   Keyboard thrust always returns 1.0.
 *   Joystick remaps [JOY_DEAD, 1.0] → [0, 1.0] so partial deflections produce
 *   proportionally less thrust — intuitive mobile feel.
 *
 * @param k            Current keyboard state.
 * @param joy          Current joystick state (from joystickInput store).
 * @param rocketAngle  Current rocket heading angle in radians (clockwise from +Y).
 * @returns            RocketInputSnapshot with merged keyboard + joystick input.
 *
 * @pure — no side effects, no module-level mutation.
 */
export function computeRocketSnapshot(
  k: KeyState,
  joy: JoystickState,
  rocketAngle: number,
): RocketInputSnapshot {
  // ── Joystick contribution ──────────────────────────────────────────────
  //
  // Displacement vector (joy.dx, joy.dy) is already normalised to [-1,+1]
  // by VirtualJoystick.computeDelta. joy.magnitude is the Euclidean length
  // computed once per touch event in setJoystickInput — zero alloc here.
  //
  // Control mapping (screen-space dy: positive = knob moved downward):
  //   Any deflection beyond JOY_DEAD     → thrust in that direction (360° mode)
  //   magnitude ≤ JOY_DEAD while active  → CENTER TAP → brake flag
  //     Interpretation: user tapped ring without deflecting — "stop" gesture.
  //
  // Analog thrust magnitude:
  //   Arrow keys always produce thrustMagnitude = 1.0.
  //   Joystick remaps the useful range [JOY_DEAD, 1] → [0, 1]
  //   so a barely-deflected push produces proportionally less acceleration.
  //   This gives intuitive analog control feel on mobile.

  const joyActive = joy.active;

  // Center-tap: joystick touched but knob within dead zone → brake gesture.
  const isCenterTap = joyActive && joy.magnitude <= JOY_DEAD;

  // Full 360°: any deflection beyond dead zone = thrust in that direction.
  const joyThrust = joyActive && joy.magnitude > JOY_DEAD;
  // Brake: center-tap only (no explicit down-push brake for 360° mode).
  const joyBrake = joyActive && isCenterTap;

  // Auto-rotate toward joystick direction.
  // joy.dx: +1=right (screen), joy.dy: +1=down (screen).
  // Rocket angle convention: 0=up (+Y UV), clockwise-positive = atan2(sin, cos).
  // Screen Y is flipped vs UV Y → target = atan2(joy.dx, -joy.dy).
  let joyRotate: -1 | 0 | 1 = 0;
  let joyMagnitude = 0;
  if (joyThrust) {
    // Analog magnitude: remap [JOY_DEAD, 1] → [0, 1]
    joyMagnitude = (joy.magnitude - JOY_DEAD) / (1.0 - JOY_DEAD);
    if (joyMagnitude > 1) joyMagnitude = 1;

    // Target heading from joystick direction.
    // atan2(joy.dx, -joy.dy): x-arg=horizontal, y-arg=vertical (flipped for UV).
    // Result: 0 = up, +π/2 = right, π = down, -π/2 = left — matching rocket convention.
    const targetAngle = Math.atan2(joy.dx, -joy.dy);
    // Angular error, reliably wrapped to [-π, π] via trig identity
    const err = Math.atan2(
      Math.sin(targetAngle - rocketAngle),
      Math.cos(targetAngle - rocketAngle),
    );
    joyRotate = Math.abs(err) < ROT_DEADBAND ? 0 : err > 0 ? 1 : -1;
  }

  const thrustActive    = k.up   || joyThrust;
  const brakeActive     = k.down || joyBrake;
  // Arrow key → full magnitude; joystick → analog magnitude; neither → 0.
  const thrustMagnitude = k.up ? 1.0 : joyMagnitude;

  // Keyboard takes priority over joystick for rotation.
  const rotateDir = (
    k.left && !k.right ? -1
    : k.right && !k.left ? 1
    : joyRotate
  ) as -1 | 0 | 1;

  return { thrustActive, brakeActive, rotateDir, thrustMagnitude };
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * useRocketInput — keyboard input surface for the rocket.
 *
 * @returns `getSnapshot` — call once per rAF frame to read current input.
 *
 * @example
 * const getSnapshot = useRocketInput();
 * // inside rAF loop:
 * const { thrustActive, brakeActive, rotateDir } = getSnapshot();
 */
export function useRocketInput(): () => RocketInputSnapshot {
  const keysRef = useRef<KeyState>({
    up: false,
    down: false,
    left: false,
    right: false,
  });

  // Stable snapshot getter — same function reference across all renders.
  // Reads directly from the mutable ref; zero allocation in the hot path
  // because the returned object is the same one we mutate in-place below.
  const snapshotRef = useRef<RocketInputSnapshot>({
    thrustActive: false,
    brakeActive: false,
    rotateDir: 0,
    thrustMagnitude: 0,
  });

  const getSnapshot = useCallback((): RocketInputSnapshot => {
    // Delegate to pure computation — reads live module-level stores.
    const result = computeRocketSnapshot(
      keysRef.current,
      joystickInput,
      rocketState.angle,
    );
    // Mutate snapshot in-place (zero allocation on hot path).
    const s = snapshotRef.current;
    s.thrustActive    = result.thrustActive;
    s.brakeActive     = result.brakeActive;
    s.thrustMagnitude = result.thrustMagnitude;
    s.rotateDir       = result.rotateDir;
    return s;
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!ARROW_KEYS.has(e.key)) return;
      // Prevent arrow keys from scrolling the page while rocket is active.
      e.preventDefault();

      const k = keysRef.current;
      switch (e.key) {
        case "ArrowUp":    k.up    = true; break;
        case "ArrowDown":  k.down  = true; break;
        case "ArrowLeft":  k.left  = true; break;
        case "ArrowRight": k.right = true; break;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (!ARROW_KEYS.has(e.key)) return;

      const k = keysRef.current;
      switch (e.key) {
        case "ArrowUp":    k.up    = false; break;
        case "ArrowDown":  k.down  = false; break;
        case "ArrowLeft":  k.left  = false; break;
        case "ArrowRight": k.right = false; break;
      }
    };

    // Blur resets all keys — prevents stuck-key when focus leaves window.
    const handleBlur = () => {
      const k = keysRef.current;
      k.up = k.down = k.left = k.right = false;
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup",   handleKeyUp);
    window.addEventListener("blur",    handleBlur);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup",   handleKeyUp);
      window.removeEventListener("blur",    handleBlur);
    };
  }, []);

  return getSnapshot;
}
