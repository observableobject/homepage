"use client";

/**
 * RocketOverlay.tsx — Lo-fi vector rocket ship SVG overlay
 *
 * Renders a single thin-stroke vector rocket on a fixed SVG layer above
 * the WebGL2 fluid simulation canvas.  Uses requestAnimationFrame to stay
 * in sync with the fluid sim loop without coupling to React state (which
 * would cause unnecessary reconciliation overhead).
 *
 * Coordinate bridge:
 *   Fluid sim : UV space [0,1]² — origin bottom-left
 *   SVG/DOM   : CSS pixels — origin top-left
 *   → Y axis is flipped: svgY = (1 - uvY) * viewportH
 *
 * Aesthetics:
 *   - Thin strokes (1–1.5 px), palette-synced color
 *   - Minimal fill (translucent at 0.06 opacity)
 *   - Lo-fi capsule body + delta fins + nozzle bell
 *   - Thruster flame: animated triangle when thrusting
 *
 * Physics integration:
 *   - rocketState (from rocketStore.ts) is the single source of truth
 *   - spawnRocketRandom() called once on mount
 *   - Other agents (controls, fluid coupling) mutate rocketState directly
 */

import React, { useEffect, useRef, useCallback } from "react";
import {
  rocketState,
  spawnRocketRandom,
  ROCKET_PHYSICS_FIDELITY,
} from "./rocketStore";
import { useRocketInput } from "./useRocketInput";
import {
  subscribePalette,
  getPaletteAccent,
  PALETTE_ACCENTS,
  type PaletteIndex,
} from "@/lib/paletteStore";

// ─── Rotation physics constant ────────────────────────────────────────────────

/**
 * Angular velocity in radians per frame (at 60 fps ≈ 2.5°/frame).
 * Feels snappy yet controllable — tweak here if rotation rate needs tuning.
 */
const ANGULAR_VELOCITY = 0.055; // rad/frame  ≈ 3.2° @ 60 fps

/** Two-pi — used for modulo-free angle wrapping. */
const TWO_PI = Math.PI * 2;

// ─── Sub-AC 4b/4c: Pressure-drift coupling constants ──────────────────────────

/**
 * Pressure-drift force strength — converts density gradient (luma/texel) to
 * UV/s velocity impulse applied to the rocket each frame.
 *
 * Physical interpretation:
 *   - densityGradX/Y ∈ [−0.5, +0.5] (central difference of [0,1] luma over 2× step)
 *   - Force applied: Δvx = −PRESSURE_DRIFT_K × FIDELITY × densityGradX × dt × 60
 *   - Negative sign: rocket is repelled from high-density (bright) zones,
 *     attracted toward low-density (dark) zones — as if swept by fluid pressure.
 *
 * Calibration target:
 *   At peak gradient (0.5 luma/texel) × FIDELITY=1.0 × K=0.004 → Δv ≈ 0.002 UV/frame.
 *   Over 60 frames this accumulates to ~0.12 UV drift — about 12% screen width per second.
 *   Perceptible drift without overwhelming the rocket's self-propulsion (MAX_SPEED=0.007).
 *
 *   K=0.001 → very subtle (barely visible drift, toy screensaver feel)
 *   K=0.004 → default — visible coupling, rocket clearly influenced by fluid
 *   K=0.010 → exaggerated — rocket strongly swept by fluid density patterns
 *
 * Scaled by ROCKET_PHYSICS_FIDELITY so a single constant governs all coupling strength.
 */
const PRESSURE_DRIFT_K = 0.03; // UV·texel / (frame · luma) — fluid pressure clearly felt

/**
 * Sub-AC 4c: Maximum pressure-force impulse magnitude in UV/s.
 *
 * Caps the two-component (fx, fy) force vector before it is added to velocity,
 * preventing runaway acceleration when ROCKET_PHYSICS_FIDELITY > 1 or when
 * the density gradient is pathologically large (e.g. sharp dye injection edge).
 *
 * Formula applied each frame:
 *   |F_raw| = PRESSURE_DRIFT_K × FIDELITY × |∇ρ| × dt × 60
 *   |F_capped| = min(|F_raw|, MAX_PRESSURE_IMPULSE × FIDELITY × dt)
 *
 * At FIDELITY=1 this caps the per-frame impulse at 0.20 UV/s × dt ≈ 0.0033 UV/frame.
 * Even at FIDELITY=2 the cap grows proportionally (0.40 UV/s) so the constant
 * meaningfully scales coupling strength while bounding instability.
 *
 * At FIDELITY=0 the entire coupling is silenced (cap → 0, force → 0).
 */
const MAX_PRESSURE_IMPULSE = 0.20; // UV/s — per-fidelity cap on pressure drift impulse

/**
 * Sub-AC 4c: Density-extreme attenuation edge width (fraction of luma range).
 *
 * When localDensity is near 0 (empty fluid) or near 1 (fully saturated dye),
 * the central-difference gradient approximation becomes unreliable:
 *   - Near 0: all neighbours ~0 → gradient collapses naturally (no action needed).
 *   - Near 1: RGBA32F texels may overflow; our luma clamp pins all saturated
 *     neighbours to 1.0 → gradient collapses artificially, OR one neighbour
 *     clips while another does not → spurious spike in one direction.
 *
 * The attenuation factor fades the force to zero across [0, FADE_EDGE] and
 * [1−FADE_EDGE, 1] luma bands via a smooth ramp, so the rocket coasts smoothly
 * through empty space or densely-saturated zones without jitter.
 *
 * 0.05 → 5% fade band (subtle, clips saturation spikes only)
 * 0.08 → 8% fade band (default — smooth transition, barely perceptible)
 * 0.15 → 15% fade band (more obvious attenuation near empty/full)
 */
const PRESSURE_FADE_EDGE = 0.08; // fraction of luma range to attenuate over at extremes

// ─── Thrust physics constants ─────────────────────────────────────────────────

/**
 * Thrust acceleration magnitude in UV-space units per frame².
 * At 60 fps this gives comfortable acceleration — rocket reaches max speed
 * in ~20 frames (~330 ms) for a punchy but not instantaneous response.
 *
 * UV space: 0→1 spans the full viewport width/height.
 * At MAX_SPEED=0.007 UV/frame, the rocket crosses the screen in ~2.4 s.
 */
const THRUST_ACCEL = 0.0025; // UV/frame²

/**
 * Maximum rocket speed in UV-space units per second (frame-rate independent).
 * At 60 fps the rocket crosses the screen in ≈ 2.4 s.
 */
const MAX_SPEED = 0.9; // UV/s — higher top speed; rocket accelerates continuously

/**
 * Thrust acceleration magnitude in UV-space units per second².
 * Rocket reaches MAX_SPEED in ≈ 0.33 s — punchy but controllable.
 */
const THRUST_ACCEL_PER_SEC = 0.15; // UV/s² — punchy acceleration, rockets feel powerful

/**
 * Passive drag coefficient in continuous-time form.
 * Applied as:  velocity *= exp(-DRAG_COEFF * dt)  ≈  velocity *= (1 − DRAG_COEFF * dt)
 * At 60 fps (dt ≈ 0.01667 s): factor ≈ 1 − 0.72 × 0.01667 ≈ 0.988 — matches
 * the original per-frame constant exactly.
 */
const DRAG_COEFF = 0.18; // s⁻¹ — light space drag; rocket drifts to rest over ~15s

/**
 * Extra drag coefficient applied when brakeActive is held (ArrowDown / joystick down).
 * Combines with DRAG_COEFF for retro-thruster braking.
 *
 * Formula applied each frame:
 *   velocity *= (1 − BRAKE_DRAG_COEFF * dt)
 *
 * This is heading-independent — the damping acts on the full velocity vector
 * regardless of which direction the rocket is pointing.  It decelerates the
 * rocket along its current travel path, not just along the nose direction.
 *
 * At 60 fps (dt ≈ 0.01667 s):
 *   brake factor ≈ 1 − 3.6 × 0.01667 ≈ 0.94 — matches original BRAKE_DRAG.
 */
const BRAKE_DRAG_COEFF = 3.6; // s⁻¹ — retro-thruster deceleration rate

/**
 * Fluid current carry force — how strongly the rocket is swept along by local fluid velocity.
 * Fluid velocity is in simulation grid units; this scales it to a UV/s impulse.
 * 0.0 = no current carry; rocket ignores fluid velocity entirely.
 * 0.0004 = subtle sweep that matches visual flow speed at normal drift settings.
 * 0.001 = strong sweep — rocket clearly carried by fluid currents.
 */
const FLUID_CURRENT_K = 0.0006; // grid units → UV/s carry force per frame

// Re-export for convenient access by sibling modules
export { ROCKET_PHYSICS_FIDELITY } from "./rocketStore";

// ─── Rocket geometry constants ────────────────────────────────────────────────

/**
 * Rocket body half-length in CSS pixels at reference 1080p viewport.
 * Scales with viewport via the SVG viewBox approach — actually we use
 * pixel-space directly since SVG is fixed over the CSS viewport.
 */
const BODY_HALF_LEN = 32;   // px — nose to nozzle midpoint
const BODY_HALF_W   = 12;   // px — widest point half-width
const FIN_SPAN      = 18;   // px — fin tip to body edge
const FIN_HEIGHT    = 14;   // px — fin axial length
const NOZZLE_W      = 10;   // px — nozzle bell half-width
const NOZZLE_H      = 8;    // px — nozzle bell height
const FLAME_LEN     = 22;   // px — thruster flame length

// ─── SVG path builders ────────────────────────────────────────────────────────

/**
 * Build the rocket body path in local space (rocket points up, origin at centroid).
 *
 *  Nose tip:        (0, -BODY_HALF_LEN)
 *  Shoulder left:   (-BODY_HALF_W, -BODY_HALF_LEN * 0.35)
 *  Hip left:        (-BODY_HALF_W,  BODY_HALF_LEN * 0.55)
 *  Nozzle left:     (-NOZZLE_W,     BODY_HALF_LEN)
 *  Nozzle right:    ( NOZZLE_W,     BODY_HALF_LEN)
 *  Hip right:       ( BODY_HALF_W,  BODY_HALF_LEN * 0.55)
 *  Shoulder right:  ( BODY_HALF_W, -BODY_HALF_LEN * 0.35)
 */
function rocketBodyPath(): string {
  const n  = -BODY_HALF_LEN;           // nose Y
  const sh = -BODY_HALF_LEN * 0.35;    // shoulder Y
  const hp =  BODY_HALF_LEN * 0.55;    // hip Y
  const bt =  BODY_HALF_LEN;           // bottom Y
  const w  =  BODY_HALF_W;
  const nw =  NOZZLE_W;

  return [
    `M 0 ${n}`,
    `L ${w} ${sh}`,
    `L ${w} ${hp}`,
    `L ${nw} ${bt}`,
    `L ${-nw} ${bt}`,
    `L ${-w} ${hp}`,
    `L ${-w} ${sh}`,
    `Z`,
  ].join(" ");
}

/**
 * Left delta fin — swept back, attached at hip.
 */
function leftFinPath(): string {
  const hipY  =  BODY_HALF_LEN * 0.5;
  const rootY =  BODY_HALF_LEN * 0.9;
  return [
    `M ${-BODY_HALF_W} ${hipY}`,
    `L ${-BODY_HALF_W - FIN_SPAN} ${rootY + FIN_HEIGHT}`,
    `L ${-BODY_HALF_W} ${rootY}`,
    `Z`,
  ].join(" ");
}

/**
 * Right delta fin — mirror of left.
 */
function rightFinPath(): string {
  const hipY  =  BODY_HALF_LEN * 0.5;
  const rootY =  BODY_HALF_LEN * 0.9;
  return [
    `M ${BODY_HALF_W} ${hipY}`,
    `L ${BODY_HALF_W + FIN_SPAN} ${rootY + FIN_HEIGHT}`,
    `L ${BODY_HALF_W} ${rootY}`,
    `Z`,
  ].join(" ");
}

/**
 * Nozzle bell (trapezoid below body).
 */
function nozzlePath(): string {
  const top = BODY_HALF_LEN;
  const bot = BODY_HALF_LEN + NOZZLE_H;
  return [
    `M ${-NOZZLE_W} ${top}`,
    `L ${-NOZZLE_W - 4} ${bot}`,
    `L ${NOZZLE_W + 4} ${bot}`,
    `L ${NOZZLE_W} ${top}`,
    `Z`,
  ].join(" ");
}

/**
 * Thruster flame — animated triangle below nozzle.
 * @param phase animation phase [0,1] for flicker
 */
function flamePath(phase: number): string {
  const top    = BODY_HALF_LEN + NOZZLE_H;
  const flicker = 0.75 + 0.25 * Math.sin(phase * Math.PI * 2);
  const len    = FLAME_LEN * flicker;
  const spread = (NOZZLE_W + 3) * (0.8 + 0.2 * flicker);
  return [
    `M ${-spread} ${top}`,
    `L 0 ${top + len}`,
    `L ${spread} ${top}`,
    `Z`,
  ].join(" ");
}

/**
 * Cockpit window — small circle near nose.
 */
function cockpitPath(): string {
  return `M 0 ${-BODY_HALF_LEN * 0.55} m -5 0 a 5 5 0 1 0 10 0 a 5 5 0 1 0 -10 0`;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * Props accepted by RocketOverlay.
 * The component is largely self-contained but accepts a palette index
 * override for SSR consistency (avoids hydration mismatch on first render).
 */
export interface RocketOverlayProps {
  /** Initial palette index — keeps SSR and client renders consistent. */
  initialPaletteIndex?: PaletteIndex;
}

/**
 * RocketOverlay — fixed SVG layer rendering the rocket ship.
 *
 * Lifecycle:
 *  1. Mount: spawnRocketRandom() → sets rocketState.x/y/angle
 *  2. rAF loop: reads rocketState, updates SVG transform via DOM ref
 *  3. Palette subscribe: updates stroke/fill color when P key cycles
 *  4. Unmount: cancel rAF, unsubscribe palette
 *
 * The SVG element is positioned fixed over the full viewport and uses
 * a <g> element with transform="translate(x,y) rotate(deg)" to position
 * the rocket — no React state or reconciliation in the render path.
 */
export function RocketOverlay({ initialPaletteIndex = 0 }: RocketOverlayProps) {
  const svgRef       = useRef<SVGSVGElement>(null);
  const groupRef     = useRef<SVGGElement>(null);
  const flameRef     = useRef<SVGPathElement>(null);
  const strokeRef    = useRef<string>(PALETTE_ACCENTS[initialPaletteIndex].color);
  const rafRef       = useRef<number>(0);
  const flamePhase   = useRef<number>(0);
  const mountedRef   = useRef<boolean>(false);
  /** Timestamp of the previous rAF call (ms) — used to compute dt. */
  const prevTimeRef  = useRef<number>(-1);

  // Input surface — stable getSnapshot reference across renders
  const getSnapshot  = useRocketInput();

  // ── Palette color sync ─────────────────────────────────────────────────
  useEffect(() => {
    const unsub = subscribePalette((idx) => {
      strokeRef.current = PALETTE_ACCENTS[idx].color;
      // Propagate new color to SVG elements directly — no setState needed
      const svg = svgRef.current;
      if (!svg) return;
      svg.querySelectorAll("[data-rocket-stroke]").forEach((el) => {
        (el as SVGElement).setAttribute("stroke", strokeRef.current);
      });
      svg.querySelectorAll("[data-rocket-fill]").forEach((el) => {
        const accent = getPaletteAccent();
        (el as SVGElement).setAttribute(
          "fill",
          accent.colorAlpha(0.06)
        );
      });
      svg.querySelectorAll("[data-flame-stroke]").forEach((el) => {
        (el as SVGElement).setAttribute("stroke", strokeRef.current);
      });
      // Update flame fill to new palette's translucent accent (0.35 opacity)
      svg.querySelectorAll("[data-flame-fill]").forEach((el) => {
        const a = getPaletteAccent();
        (el as SVGElement).setAttribute("fill", a.colorAlpha(0.35));
      });
    });
    return unsub;
  }, []);

  // ── rAF render loop ────────────────────────────────────────────────────
  const tick = useCallback((now: DOMHighResTimeStamp) => {
    const group = groupRef.current;
    const svg   = svgRef.current;
    if (!group || !svg || !mountedRef.current) return;

    // ── dt calculation ─────────────────────────────────────────────────
    // Compute elapsed seconds since the last frame.  On the very first tick
    // prevTimeRef is -1 so we fall back to the ideal 60 fps period (1/60 s).
    // Clamped to 100 ms (10 fps floor) so a tab coming back from sleep does
    // not produce a giant position jump.
    const prev = prevTimeRef.current;
    const dt   = prev < 0 ? 1 / 60 : Math.min((now - prev) / 1000, 0.1);
    prevTimeRef.current = now;

    // ── Sub-AC 2b: Rotation mechanics ──────────────────────────────────
    // Consume left/right from input snapshot each frame.
    // rotateDir: -1 = CCW (left arrow), 0 = none, +1 = CW (right arrow)
    // Angle convention: 0 = nose up (+Y), increases clockwise.
    // Wrapping to [0, 2π] instead of clamping — heading is a circular value.
    const { rotateDir, thrustActive, brakeActive, thrustMagnitude } = getSnapshot();

    // Mirror input state into rocketState so fluid coupling & other systems can read it.
    // thrustMagnitude propagates the joystick's analog deflection into FluidScene
    // so the thruster exhaust injection scales correctly for partial pushes.
    rocketState.rotationDir     = rotateDir;
    rocketState.thrusting       = thrustActive;
    rocketState.thrustMagnitude = thrustMagnitude; // 1.0 keyboard, [0,1] joystick
    rocketState.braking         = brakeActive;

    if (rotateDir !== 0) {
      // Increment or decrement angle by angular velocity × dt (frame-rate independent)
      let a = rocketState.angle + rotateDir * ANGULAR_VELOCITY * dt * 60;
      // Wrap into [0, 2π] — modulo for negative angles handled explicitly
      a = ((a % TWO_PI) + TWO_PI) % TWO_PI;
      rocketState.angle = a;
    }

    // ── Sub-AC 2c-i: Thrust acceleration ───────────────────────────────
    // Heading convention: angle=0 → nose points up (+Y in UV space).
    // Clockwise-positive angle → thrust direction decomposition:
    //   ax = sin(angle) × THRUST_ACCEL   (rightward when angle = π/2)
    //   ay = cos(angle) × THRUST_ACCEL   (upward    when angle = 0)
    //
    // thrustMagnitude ∈ [0, 1]:
    //   1.0 for arrow-key input (always full power).
    //   Analog for joystick: remapped past-dead-zone upward deflection.
    //   Multiplied into the acceleration so a gentle joystick push gives
    //   proportionally less thrust — intuitive analog feel on mobile.
    if (thrustActive) {
      const a = rocketState.angle;
      const scale = thrustMagnitude; // ∈ [0, 1]; 1.0 for keyboard
      rocketState.vx += Math.sin(a) * THRUST_ACCEL_PER_SEC * dt * scale;
      rocketState.vy += Math.cos(a) * THRUST_ACCEL_PER_SEC * dt * scale;
    }

    // ── Sub-AC 2c-ii: Brake damping ────────────────────────────────────
    // Passive drag applied every frame — rocket decelerates naturally once
    // thrust is released.  Formula: velocity *= (1 − DRAG_COEFF × dt)
    //
    // When brakeActive (ArrowDown / joystick-down held), an extra damping term
    // stacks on top for retro-thruster braking.  The combined formula is:
    //   velocity *= (1 − DRAG_COEFF × dt) × (1 − BRAKE_DRAG_COEFF × dt)
    //
    // Critically, damping is applied identically to both vx and vy components,
    // so the deceleration is **heading-independent** — the rocket slows along
    // its current travel direction regardless of which way the nose points.
    // This lets a player point away from their travel vector and brake
    // into a curve, which feels physically plausible.
    const passiveDrag = 1 - DRAG_COEFF * dt;
    const brakeDamp   = brakeActive ? (1 - BRAKE_DRAG_COEFF * dt) : 1;
    const totalDamp   = passiveDrag * brakeDamp;

    rocketState.vx *= totalDamp;
    rocketState.vy *= totalDamp;

    // ── Sub-AC 4b/4c: Pressure-driven drift force — capped + attenuated ──
    // densityGradX/Y are central-difference approximations of the dye-luma
    // gradient at the rocket's UV position, sampled every DENSITY_SAMPLE_INTERVAL
    // frames by FluidScene's readPixels block.
    //
    // Force convention:
    //   F = −PRESSURE_DRIFT_K × ROCKET_PHYSICS_FIDELITY × ∇ρ
    //
    // Negative sign: rocket moves OPPOSITE to the density gradient.
    //   High density to the right (gx > 0) → F pushes rocket leftward (repulsion)
    //   Low density to the right (gx < 0) → F pulls rocket rightward (attraction)
    //
    // This mimics pressure-driven flow in compressible fluids: high-density
    // (bright) zones act as pressure sources that push the rocket away;
    // low-density (dark) voids act as pressure sinks that attract the rocket.
    //
    // Sub-AC 4c additions:
    //
    //   (A) Magnitude cap:
    //       The raw force vector is capped at MAX_PRESSURE_IMPULSE × FIDELITY × dt
    //       before application.  This prevents runaway acceleration when
    //       ROCKET_PHYSICS_FIDELITY > 1 or when a sharp dye edge (e.g. fresh
    //       injection) produces a pathologically large gradient spike.
    //       The cap scales with FIDELITY so the constant still meaningfully
    //       controls coupling strength at all values including extremes.
    //
    //   (B) Density-extreme attenuation:
    //       localDensity near 0 or 1 indicates the rocket is in an empty or
    //       fully-saturated zone where the central-difference gradient estimate
    //       is unreliable (neighbours all clamped → gradient artificially 0, or
    //       one neighbour overshoots → spurious directional spike).
    //       A smoothstep ramp over PRESSURE_FADE_EDGE (8% luma) attenuates the
    //       force to zero at both extremes — the rocket coasts through empty
    //       space and saturated blobs without jitter.
    //
    // Applied before the MAX_SPEED clamp so the drift cannot breach the overall
    // speed limit — keeps screensaver energy bounded and controllable.
    {
      // Raw scale: PRESSURE_DRIFT_K normalises gradient amplitude (luma/texel
      // → UV/s), × dt × 60 converts to per-frame impulse at any frame rate.
      const driftScale = PRESSURE_DRIFT_K * ROCKET_PHYSICS_FIDELITY * dt * 60;

      // Uncapped force components (UV/frame)
      let fx = -driftScale * rocketState.densityGradX;
      let fy = -driftScale * rocketState.densityGradY;

      // ── (A) Magnitude cap ───────────────────────────────────────────────
      // Cap = MAX_PRESSURE_IMPULSE × FIDELITY × dt  (UV/frame)
      // Scales with FIDELITY so the constant remains a meaningful knob.
      // When FIDELITY=0 the cap is 0 → force zeroed (coupling fully disabled).
      const forceCap = MAX_PRESSURE_IMPULSE * ROCKET_PHYSICS_FIDELITY * dt;
      const fMag2 = fx * fx + fy * fy;
      if (fMag2 > forceCap * forceCap && fMag2 > 0) {
        const inv = forceCap / Math.sqrt(fMag2);
        fx *= inv;
        fy *= inv;
      }

      // ── (B) Density-extreme attenuation ────────────────────────────────
      // smoothstep(edge0, edge1, x) = t² (3 − 2t), t = clamp((x−e0)/(e1−e0))
      // Produces a smooth S-curve from 0 at x≤edge0 to 1 at x≥edge1.
      //
      // attenLow:  ramps 0→1 as density rises from 0 to FADE_EDGE
      // attenHigh: ramps 1→0 as density rises from (1−FADE_EDGE) to 1
      //
      // Combined: force × attenLow × attenHigh → fades force to 0 at both
      // density extremes while leaving the mid-range coupling intact.
      const ρ   = rocketState.localDensity;
      const tLo = Math.min(Math.max(ρ / PRESSURE_FADE_EDGE, 0), 1);
      const tHi = Math.min(Math.max((1 - ρ) / PRESSURE_FADE_EDGE, 0), 1);
      // S-curve: t²(3−2t)
      const atten = (tLo * tLo * (3 - 2 * tLo)) * (tHi * tHi * (3 - 2 * tHi));

      rocketState.vx += fx * atten;
      rocketState.vy += fy * atten;
    }

    // ── Fluid current carry force ──────────────────────────────────────────────
    // Apply local fluid velocity as a direct carry force on the rocket.
    // This makes the rocket visibly swim with fluid currents — high-velocity
    // zones sweep it along, creating the feeling of floating IN the fluid.
    // Scaled by ROCKET_PHYSICS_FIDELITY so the fidelity knob affects all coupling.
    rocketState.vx += rocketState.fluidVx * FLUID_CURRENT_K * ROCKET_PHYSICS_FIDELITY * dt * 60;
    rocketState.vy += rocketState.fluidVy * FLUID_CURRENT_K * ROCKET_PHYSICS_FIDELITY * dt * 60;

    // Clamp velocity magnitude to MAX_SPEED — prevents runaway acceleration
    // and keeps the rocket controllable at any frame rate.
    const spd = Math.sqrt(rocketState.vx * rocketState.vx + rocketState.vy * rocketState.vy);
    if (spd > MAX_SPEED) {
      const inv = MAX_SPEED / spd;
      rocketState.vx *= inv;
      rocketState.vy *= inv;
    }

    // ── Sub-AC 6a-i: Heading vector & speed scalar ─────────────────────
    // Recompute each frame after velocity clamping so downstream systems
    // (thruster injection, wake placement) always see current-frame values
    // without redundant Math.sin/cos calls.
    //
    // Heading = normalized nose direction vector derived from angle:
    //   headingX = sin(angle)   headingY = cos(angle)
    //
    // Thruster-facing = exhaust direction (opposite of nose):
    //   thrusterFacingX = -sin(angle)   thrusterFacingY = -cos(angle)
    //
    // speed in UV/s, post-clamp: always ≤ MAX_SPEED.
    // Used by FluidScene to scale thruster and wake injection splat strengths.
    {
      const a = rocketState.angle;
      const hx = Math.sin(a);
      const hy = Math.cos(a);
      rocketState.headingX        =  hx;
      rocketState.headingY        =  hy;
      rocketState.thrusterFacingX = -hx;
      rocketState.thrusterFacingY = -hy;
      // Recompute from clamped components — branch-free
      rocketState.speed = Math.sqrt(
        rocketState.vx * rocketState.vx + rocketState.vy * rocketState.vy
      );
    }

    // ── Sub-AC 2c-iii: Position integration ───────────────────────────
    // Integrate updated velocity into world position each frame:
    //   pos += vel × dt   (UV/s × s → UV displacement per frame)
    //
    // dt is frame-rate-independent (~0.0167 s at 60 fps, clamped to 0.1 s).
    // vx/vy are in UV/s; multiplying by dt gives UV displacement per frame.
    //
    // After integration, toroidal boundary wrap keeps the rocket on-screen
    // indefinitely in screensaver mode — no hard walls, no edge collisions.
    //
    // Wake injection (fluid → rocket) is handled in FluidScene.tsx Stage 5.6.D,
    // which reads rocketState.vx/vy and injects them into the GPU velocity field
    // via the addForces Gaussian splat program — completing the two-way coupling.
    rocketState.x += rocketState.vx * dt;
    rocketState.y += rocketState.vy * dt;

    // Toroidal boundary wrap — screensaver style, no hard walls
    rocketState.x = ((rocketState.x % 1) + 1) % 1;
    rocketState.y = ((rocketState.y % 1) + 1) % 1;

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // UV → CSS pixel coordinate mapping (Y flipped: UV bottom-left → CSS top-left)
    const px = rocketState.x * vw;
    const py = (1 - rocketState.y) * vh;

    // SVG rotation: rocketState.angle is radians from +Y clockwise
    const deg = (rocketState.angle * 180) / Math.PI;

    group.setAttribute(
      "transform",
      `translate(${px.toFixed(1)}, ${py.toFixed(1)}) rotate(${deg.toFixed(2)})`
    );

    // Flame animation
    const flame = flameRef.current;
    if (flame) {
      if (rocketState.thrusting) {
        flamePhase.current = (flamePhase.current + 0.08) % 1;
        flame.setAttribute("d", flamePath(flamePhase.current));
        flame.setAttribute("opacity", "0.85");
      } else {
        flame.setAttribute("opacity", "0");
      }
    }

    rafRef.current = requestAnimationFrame(tick);
  }, []);

  // ── Mount: spawn + start rAF ───────────────────────────────────────────
  useEffect(() => {
    mountedRef.current = true;

    // Randomise spawn position (AC 1 core requirement)
    spawnRocketRandom();

    // Sync initial palette color to SVG elements
    const accent = getPaletteAccent();
    strokeRef.current = accent.color;

    // Kick off render loop
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(rafRef.current);
    };
  }, [tick]);

  // ── Derived initial values (SSR-safe) ─────────────────────────────────
  const accent = PALETTE_ACCENTS[initialPaletteIndex];
  const color  = accent.color;
  const fill   = accent.colorAlpha(0.06);
  const flameFill = accent.colorAlpha(0.35);

  return (
    <svg
      ref={svgRef}
      style={{
        position: "fixed",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",    // pass-through — fluid sim handles all pointer events
        zIndex: 10,               // above WebGL canvas (z-index 0), below any UI
        overflow: "visible",
      }}
      aria-hidden="true"
    >
      {/*
        Single <g> element — transform updated each rAF frame via DOM ref.
        All paths are in local "rocket space" (pointing up, centroid at origin).
        The transform translates to CSS-pixel position and rotates by heading.
      */}
      <g ref={groupRef} transform="translate(-9999, -9999)">

        {/* Thruster flame — shown only when thrusting */}
        <path
          ref={flameRef}
          d={flamePath(0)}
          fill={flameFill}
          stroke={color}
          strokeWidth="1"
          strokeLinejoin="round"
          opacity="0"
          data-flame-stroke="1"
          data-flame-fill="1"
        />

        {/* Left delta fin */}
        <path
          d={leftFinPath()}
          fill={fill}
          stroke={color}
          strokeWidth="1"
          strokeLinejoin="round"
          data-rocket-stroke="1"
          data-rocket-fill="1"
        />

        {/* Right delta fin */}
        <path
          d={rightFinPath()}
          fill={fill}
          stroke={color}
          strokeWidth="1"
          strokeLinejoin="round"
          data-rocket-stroke="1"
          data-rocket-fill="1"
        />

        {/* Nozzle bell */}
        <path
          d={nozzlePath()}
          fill={fill}
          stroke={color}
          strokeWidth="1"
          strokeLinejoin="round"
          data-rocket-stroke="1"
          data-rocket-fill="1"
        />

        {/* Rocket body — topmost so it renders over fins */}
        <path
          d={rocketBodyPath()}
          fill={fill}
          stroke={color}
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          data-rocket-stroke="1"
          data-rocket-fill="1"
        />

        {/* Cockpit window */}
        <path
          d={cockpitPath()}
          fill="none"
          stroke={color}
          strokeWidth="1"
          strokeLinecap="round"
          data-rocket-stroke="1"
        />

      </g>
    </svg>
  );
}
