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
} from "./rocketStore";
import { physicsConstants } from "@/lib/physicsStore";
import { useRocketInput } from "./useRocketInput";
import {
  subscribeSectorAccent,
  getSectorAccent,
} from "@/lib/sectorAccentStore";
import {
  emitSectorEntry,
  getCurrentSector,
} from "@/lib/sectorTransitionStore";
import {
  triggerCrossing,
  subscribeWarpStart,
  subscribeWarpSectorAdvance,
} from "@/lib/warpGridNav";
import { isGameFrozen } from "@/lib/gameLoopStore";
import { useWarpTransition } from "@/hooks/useWarpTransition";
import { WarpPhase } from "@/lib/warpPhase";
import { tickProximity, setMobileMode } from "@/lib/proximityStore";
import { useTouchDevice } from "@/hooks/useTouchDevice";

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
const PRESSURE_DRIFT_K = 0.07; // UV·texel / (frame · luma) — fluid pressure clearly felt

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
const MAX_PRESSURE_IMPULSE = 0.45; // UV/s — per-fidelity cap on pressure drift impulse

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
/**
 * Fluid current carry force — how strongly the rocket is swept along by local fluid velocity.
 * Fluid velocity is in simulation grid units; this scales it to a UV/s impulse.
 * Not exposed in the physics panel — internal calibration constant.
 */
const FLUID_CURRENT_K = 0.002; // grid units → UV/s carry force per frame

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
 * Boosted thruster flame — used during warp ENTRY acceleration phase.
 *
 * @param phase  Animation phase [0,1] for flicker.
 * @param scale  Length multiplier applied to FLAME_LEN (> 1 = longer flame).
 *               At warpProgress=1 this is 1.6 — a 60% longer burst plume.
 */
function flamePathBoosted(phase: number, scale: number): string {
  const top    = BODY_HALF_LEN + NOZZLE_H;
  const flicker = 0.75 + 0.25 * Math.sin(phase * Math.PI * 2);
  const len    = FLAME_LEN * flicker * scale;
  const spread = (NOZZLE_W + 3) * (0.8 + 0.2 * flicker);
  return [
    `M ${-spread} ${top}`,
    `L 0 ${top + len}`,
    `L ${spread} ${top}`,
    `Z`,
  ].join(" ");
}

// ─── Sub-AC 2b-i: Warp entry animation constants ──────────────────────────────

/**
 * Peak rocket scale multiplier at maximum ENTRY progress.
 *
 * At entryProgress=1.0, the rocket sprite grows to 1.15× its base size.
 * This 15% growth conveys acceleration buildup without appearing jarring:
 *   - Too little (< 0.05): barely perceptible
 *   - Too much  (> 0.25): comic/cartoony, breaks the lo-fi aesthetic
 */
const WARP_SCALE_PEAK = 0.15;

/**
 * Peak motion blur magnitude in CSS pixels along the rocket's velocity axis.
 *
 * Applied as directional feGaussianBlur — the stdDeviation in each axis is
 * weighted by the normalised velocity component (|vx/|v||, |vy/|v||) so the
 * blur runs along the flight path rather than equally in x and y.
 *
 * 8px gives a visible speed-streak effect without obscuring the rocket silhouette.
 */
const WARP_BLUR_PEAK_PX = 8;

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
  // Reserved for future props — sector accent now sourced from sectorAccentStore
}

/**
 * RocketOverlay — fixed SVG layer rendering the rocket ship.
 *
 * Lifecycle:
 *  1. Mount: spawnRocketRandom() → sets rocketState.x/y/angle
 *  2. rAF loop: reads rocketState, updates SVG transform via DOM ref
 *  3. Sector accent subscribe: updates stroke/fill when sector changes
 *  4. Unmount: cancel rAF, unsubscribe accent
 *
 * The SVG element is positioned fixed over the full viewport and uses
 * a <g> element with transform="translate(x,y) rotate(deg)" to position
 * the rocket — no React state or reconciliation in the render path.
 */
export function RocketOverlay(_props: RocketOverlayProps = {}) {
  const svgRef       = useRef<SVGSVGElement>(null);
  const groupRef     = useRef<SVGGElement>(null);
  const flameRef     = useRef<SVGPathElement>(null);
  const strokeRef    = useRef<string>(getSectorAccent().hex);
  const rafRef       = useRef<number>(0);
  const flamePhase   = useRef<number>(0);
  const mountedRef   = useRef<boolean>(false);
  /** Timestamp of the previous rAF call (ms) — used to compute dt. */
  const prevTimeRef  = useRef<number>(-1);

  // ── Sub-AC 2b-i: Warp entry animation refs ────────────────────────────────
  /** feGaussianBlur element — stdDeviation mutated each rAF tick during ENTRY. */
  const blurRef      = useRef<SVGFEGaussianBlurElement>(null);

  /**
   * Warp phase and eased progress refs — synced from useWarpTransition state
   * each render so the rAF tick can read them without stale-closure issues.
   *
   * Using refs (not state) here keeps the rAF hot path free of setState calls:
   * the visual update is pure DOM mutation, not React reconciliation.
   */
  const warpPhaseRef    = useRef<WarpPhase>(WarpPhase.IDLE);
  const warpProgressRef = useRef<number>(0);

  /** Stable reference to warp.start() — always points to the current callback. */
  const warpStartRef = useRef<() => void>(() => {});

  // ── Sub-AC 2d-ii: Re-entry position snap ──────────────────────────────────

  /**
   * Computed entry UV position for the current warp transition.
   *
   * Set at boundary-crossing time to the rocket's wrapped position (= the
   * opposite edge of the new sector, preserving the overshoot fraction).
   * Cleared when the EXIT phase begins and the position freeze lifts.
   *
   * Format: { x, y } in UV space [0,1]² — already wrapped.
   * null = no warp in progress.
   */
  const warpEntryPosRef = useRef<{ x: number; y: number } | null>(null);

  /**
   * True while the rocket position should be held at the entry edge.
   *
   * Set true at boundary crossing → warp ENTRY starts.
   * Set false at EXIT phase onset (ENTRY_MS + TUNNEL_MS after crossing).
   * While true, position integration is skipped and the rocket is pinned
   * to warpEntryPosRef so it appears at the correct opposite edge when
   * the WarpExitMaterialize iris-open reveals the new sector.
   */
  const warpFrozenRef = useRef<boolean>(false);

  /**
   * setTimeout handle for the EXIT-phase unfreeze.
   * Cleared and reset on each new sector crossing to prevent overlapping timers.
   */
  const warpSnapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Warp transition hook — drives phase sequencing via its own rAF loop.
  // Phase + easedProgress are synced to refs (see useEffect below) so the
  // rAF callback can read them without triggering extra re-renders.
  const warp = useWarpTransition();

  // Input surface — stable getSnapshot reference across renders
  const getSnapshot  = useRocketInput();

  // ── Sub-AC 2b-i: Sync warp state into refs every render ──────────────────
  // useWarpTransition fires setState per rAF tick during an active warp,
  // causing re-renders.  We sink the reactive values into refs here so the
  // rAF hot path can read them without stale-closure issues — no extra
  // setState or reconciliation triggered from the rAF callback itself.
  useEffect(() => {
    warpPhaseRef.current    = warp.phase;
    warpProgressRef.current = warp.easedProgress;
    warpStartRef.current    = warp.start;
  });

  // ── Sub-AC 2d-iii: Warp phase-state machine subscriptions ────────────────
  //
  // warpGridNav.triggerCrossing() is called at physical crossing (in the rAF
  // loop below).  Here we subscribe to its two phase-boundary events:
  //
  //   subscribeWarpStart       → fires at crossing (IDLE→ENTRY)
  //                               → start the rAF warp animation sequence
  //
  //   subscribeWarpSectorAdvance → fires at TUNNEL→EXIT boundary
  //                               → unfreeze rocket position (Sub-AC 2d-ii)
  //                               → materialize effect plays automatically
  //                                 (WarpExitMaterialize also subscribes)
  //
  // This replaces the previous subscribeSectorEntry + manual setTimeout pattern
  // with a clean phase-aligned state machine.
  //
  // warpStartRef is always current — safe to call from a stable closure.
  useEffect(() => {
    // IDLE→ENTRY: start warp animation sequence
    const unsubStart = subscribeWarpStart(() => {
      warpStartRef.current();
    });

    // TUNNEL→EXIT: unfreeze rocket position — sector has officially advanced
    const unsubAdvance = subscribeWarpSectorAdvance(() => {
      warpFrozenRef.current   = false;
      warpEntryPosRef.current = null;
      if (warpSnapTimerRef.current !== null) {
        clearTimeout(warpSnapTimerRef.current);
        warpSnapTimerRef.current = null;
      }
    });

    return () => {
      unsubStart();
      unsubAdvance();
      // Cancel any residual timer (guard against unmount mid-transition)
      if (warpSnapTimerRef.current !== null) {
        clearTimeout(warpSnapTimerRef.current);
        warpSnapTimerRef.current = null;
      }
      warpFrozenRef.current   = false;
      warpEntryPosRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sector palette color sync ──────────────────────────────────────────
  useEffect(() => {
    const unsub = subscribeSectorAccent(({ accent }) => {
      strokeRef.current = accent.hex;
      // Propagate new color to SVG elements directly — no setState needed
      const svg = svgRef.current;
      if (!svg) return;
      svg.querySelectorAll("[data-rocket-stroke]").forEach((el) => {
        (el as SVGElement).setAttribute("stroke", strokeRef.current);
      });
      svg.querySelectorAll("[data-rocket-fill]").forEach((el) => {
        (el as SVGElement).setAttribute("fill", accent.rgba(0.06));
      });
      svg.querySelectorAll("[data-flame-stroke]").forEach((el) => {
        (el as SVGElement).setAttribute("stroke", strokeRef.current);
      });
      // Update flame fill to new sector palette's translucent accent (0.35 opacity)
      svg.querySelectorAll("[data-flame-fill]").forEach((el) => {
        (el as SVGElement).setAttribute("fill", accent.rgba(0.35));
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

    // ── Sub-AC 3b: Freeze guard — skip physics + input during warp ───────────
    // isGameFrozen() is true between warpStart (IDLE→ENTRY) and warpComplete
    // (EXIT→IDLE).  Input, rotation, thrust, velocity integration, and crossing
    // detection are all suppressed.  The SVG position/angle update below still
    // runs so the rocket remains visible at its frozen position during the warp.
    // Warp visual effects (scale, blur, flame) also continue — they're driven
    // by warpPhaseRef which is updated by the separate useWarpTransition rAF.
    if (!isGameFrozen()) {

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
      let a = rocketState.angle + rotateDir * physicsConstants.rotation * dt * 60;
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
      rocketState.vx += Math.sin(a) * physicsConstants.thrust * dt * scale;
      rocketState.vy += Math.cos(a) * physicsConstants.thrust * dt * scale;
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
    const passiveDrag = 1 - physicsConstants.drag * dt;
    const brakeDamp   = brakeActive ? (1 - physicsConstants.brakeDrag * dt) : 1;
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
      const driftScale = PRESSURE_DRIFT_K * physicsConstants.fidelity * dt * 60;

      // Uncapped force components (UV/frame)
      let fx = -driftScale * rocketState.densityGradX;
      let fy = -driftScale * rocketState.densityGradY;

      // ── (A) Magnitude cap ───────────────────────────────────────────────
      // Cap = MAX_PRESSURE_IMPULSE × FIDELITY × dt  (UV/frame)
      // Scales with FIDELITY so the constant remains a meaningful knob.
      // When FIDELITY=0 the cap is 0 → force zeroed (coupling fully disabled).
      const forceCap = MAX_PRESSURE_IMPULSE * physicsConstants.fidelity * dt;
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
    rocketState.vx += rocketState.fluidVx * FLUID_CURRENT_K * physicsConstants.fidelity * dt * 60;
    rocketState.vy += rocketState.fluidVy * FLUID_CURRENT_K * physicsConstants.fidelity * dt * 60;

    // Clamp velocity magnitude to MAX_SPEED — prevents runaway acceleration
    // and keeps the rocket controllable at any frame rate.
    const spd = Math.sqrt(rocketState.vx * rocketState.vx + rocketState.vy * rocketState.vy);
    if (spd > physicsConstants.maxSpeed) {
      const inv = physicsConstants.maxSpeed / spd;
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
    //
    // ── Sub-AC 2d-ii: Position freeze during warp ────────────────────────
    // While warpFrozenRef is true (ENTRY + TUNNEL phases, 700 ms), skip position
    // integration and pin the rocket to the entry edge so it doesn't drift
    // across the new sector before the EXIT iris-open reveals it there.
    //
    // Velocity and heading continue to update normally so the player can pre-aim
    // before the warp completes — the motion state is preserved, only the
    // position is held.
    if (!warpFrozenRef.current) {
      rocketState.x += rocketState.vx * dt;
      rocketState.y += rocketState.vy * dt;
    } else {
      // Frozen: pin to recorded entry position each tick (guards against any
      // edge-case mutation from external systems writing to rocketState directly).
      const ep = warpEntryPosRef.current;
      if (ep) {
        rocketState.x = ep.x;
        rocketState.y = ep.y;
      }
    }

    // ── Sub-AC 7c-iii-b: Sector-boundary crossing detection ──────────────
    // Before the toroidal wrap, check if the new position has crossed a grid
    // boundary.  If so, compute the new sector [col, row] and emit a
    // sector-entry event so FluidScene can update viscosity / turbulence.
    //
    // UV convention: x ∈ [0,1] left→right, y ∈ [0,1] bottom→top.
    // Grid row convention: row 0 = top of grid (screen-space).
    //
    //   | Exit direction | Enters            | col/row delta |
    //   |----------------|-------------------|---------------|
    //   | right  (x ≥ 1) | left edge  (x→0+) | col + 1       |
    //   | left   (x < 0) | right edge (x→1−) | col − 1       |
    //   | top    (y ≥ 1) | bottom     (y→0+) | row − 1       |
    //   | bottom (y < 0) | top        (y→1−) | row + 1       |
    //
    // Sub-AC 2d-ii: at crossing time we also compute the exact entry UV
    // position — the fraction of overshoot past the boundary, mapped to the
    // opposite edge — and store it in warpEntryPosRef.  The rocket is then
    // frozen at this position for ENTRY + TUNNEL (700 ms) so that when the
    // EXIT white-flash iris-open begins, the rocket is already at the correct
    // edge of the new sector, pointing in the same heading it had at crossing.
    {
      const [curCol, curRow] = getCurrentSector();
      let dCol = 0;
      let dRow = 0;
      if (rocketState.x >= 1)      dCol = +1;
      else if (rocketState.x < 0)  dCol = -1;
      if (rocketState.y >= 1)      dRow = -1;
      else if (rocketState.y < 0)  dRow = +1;

      if (dCol !== 0 || dRow !== 0) {
        // ── Sub-AC 2d-ii: compute opposite-edge entry position ──────────
        //
        // The entry position is the overshoot past the crossed boundary,
        // mapped to the corresponding entry edge of the new sector:
        //
        //   Exited RIGHT  (x ≥ 1): entry x = x − 1  (distance from left edge)
        //   Exited LEFT   (x < 0): entry x = x + 1  (distance from right edge)
        //   Exited TOP    (y ≥ 1): entry y = y − 1  (distance from bottom edge)
        //   Exited BOTTOM (y < 0): entry y = y + 1  (distance from top edge)
        //
        // This is equivalent to ((pos % 1) + 1) % 1 but expressed explicitly
        // per-axis so it reads as intentional calculation, not a fallback modulo.
        const entryX = ((rocketState.x % 1) + 1) % 1;
        const entryY = ((rocketState.y % 1) + 1) % 1;

        // Record entry position and freeze.  Heading (angle) is preserved —
        // the rocket continues in the same direction through the warp gate.
        warpEntryPosRef.current = { x: entryX, y: entryY };
        warpFrozenRef.current   = true;

        // ── Sub-AC 2d-iii: Two-step sector advance ──────────────────────
        //
        // emitSectorEntry:  advances getCurrentSector() immediately so the
        //   next crossing-detection frame uses the correct reference sector.
        //   This fires sectorTransitionStore subscribers (WarpEntryDistortion).
        //
        // triggerCrossing:  enters the warpGridNav phase-state machine.
        //   - Fires subscribeWarpStart listeners NOW (→ warp.start())
        //   - Fires subscribeWarpSectorAdvance listeners at TUNNEL→EXIT boundary
        //     (→ FluidScene param tweens, SectorLabel, WarpExitMaterialize flash)
        //
        // Separation ensures fluid params / palette only update at the moment
        // the EXIT iris-open reveals the new sector — not at crossing time.
        const nextCol = curCol + dCol;
        const nextRow = curRow + dRow;
        emitSectorEntry(nextCol, nextRow);
        triggerCrossing(curCol, curRow, nextCol, nextRow);
      }
    }

    // Toroidal boundary wrap — brings any out-of-bounds position back in-range.
    // When the rocket is frozen this is a no-op (entry pos already in [0,1]).
    // When unfrozen, it handles any rare edge-case where the rocket exits
    // during a frame where warpFrozen was just lifted.
    rocketState.x = ((rocketState.x % 1) + 1) % 1;
    rocketState.y = ((rocketState.y % 1) + 1) % 1;

    // ── Sub-AC 6b: Proximity detection — must run after wrap so position ──────
    // is always in [0,1]² before distance calculation.
    // tickProximity reads getCurrentSector() internally and compares to each
    // landmark's sector; emits dockReady / dockClear events on threshold crossings.
    tickProximity(rocketState.x, rocketState.y);

    } // end if (!isGameFrozen()) — physics + input block

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // UV → CSS pixel coordinate mapping (Y flipped: UV bottom-left → CSS top-left)
    const px = rocketState.x * vw;
    const py = (1 - rocketState.y) * vh;

    // SVG rotation: rocketState.angle is radians from +Y clockwise
    const deg = (rocketState.angle * 180) / Math.PI;

    // ── Sub-AC 2b-i: Warp ENTRY acceleration effects ─────────────────────
    // Read warp phase and eased progress (0→1) from refs — no React state read.
    const warpPhase    = warpPhaseRef.current;
    const warpProgress = warpProgressRef.current;
    const isEntry      = warpPhase === WarpPhase.ENTRY;

    // Scale growth — rocket sprite swells 0–15% during ENTRY to convey
    // acceleration buildup before the hyperspace tunnel kicks in.
    const warpScale = isEntry ? 1 + warpProgress * WARP_SCALE_PEAK : 1;

    group.setAttribute(
      "transform",
      `translate(${px.toFixed(1)}, ${py.toFixed(1)}) rotate(${deg.toFixed(2)}) scale(${warpScale.toFixed(3)})`
    );

    // ── Directional motion blur (feGaussianBlur) ──────────────────────────
    // During ENTRY, apply a velocity-weighted directional blur so the rocket
    // appears to streak along its flight path.
    //
    // Approach:
    //   1. Normalize the screen-space velocity vector (vx, -vy after Y flip).
    //   2. Weight the peak blur magnitude by each axis component (|nx|, |ny|).
    //   3. Scale by warpProgress so the blur ramps from 0 → WARP_BLUR_PEAK_PX.
    //
    // stdDeviation="sdX sdY" blurs independently on each axis — this is an
    // axis-aligned approximation of directional motion blur, but reads as
    // intentionally directional when the velocity vector is not 45°.
    const blur = blurRef.current;
    if (blur) {
      if (isEntry && warpProgress > 0.02) {
        const svx  = rocketState.vx;
        const svy  = -rocketState.vy; // Y-flip: UV ↑ → screen ↓
        const vMag = Math.sqrt(svx * svx + svy * svy) || 0.001;
        const nx   = svx / vMag;
        const ny   = svy / vMag;
        const blurAmt = warpProgress * WARP_BLUR_PEAK_PX;
        const sdX = (Math.abs(nx) * blurAmt).toFixed(2);
        const sdY = (Math.abs(ny) * blurAmt).toFixed(2);
        blur.setAttribute("stdDeviation", `${sdX} ${sdY}`);
        // Apply filter to group only while active — avoids no-op filter cost
        groupRef.current?.setAttribute("filter", "url(#rocket-warp-blur)");
      } else {
        // Reset — remove filter so the GPU skips the compositing step entirely
        blur.setAttribute("stdDeviation", "0 0");
        groupRef.current?.removeAttribute("filter");
      }
    }

    // ── Flame animation (with warp ENTRY boost) ───────────────────────────
    // During ENTRY, always show a boosted flame (even if thrust key is not held)
    // to convey the sense of surging acceleration.
    // Flame length scales from 1× → 1.6× (60% longer at peak entry progress).
    // Opacity: normal thrusting = 0.85; ENTRY boost = 0.6 → 1.0.
    const flame = flameRef.current;
    if (flame) {
      flamePhase.current = (flamePhase.current + 0.08) % 1;
      if (isEntry) {
        // Warp acceleration burst — always visible, grows with progress
        const flameScale   = 1 + warpProgress * 0.6;
        const flameOpacity = (0.6 + warpProgress * 0.4).toFixed(2);
        flame.setAttribute("d",       flamePathBoosted(flamePhase.current, flameScale));
        flame.setAttribute("opacity", flameOpacity);
      } else if (rocketState.thrusting) {
        flame.setAttribute("d",       flamePath(flamePhase.current));
        flame.setAttribute("opacity", "0.85");
      } else {
        flame.setAttribute("opacity", "0");
      }
    }

    rafRef.current = requestAnimationFrame(tick);
  }, []);

  // ── Sub-AC 6c: Platform-aware proximity threshold ─────────────────────
  // Sync touch-device detection to the proximityStore singleton so mobile
  // devices get the 2.5× forgiving dock radius.  Runs once on mount and
  // re-runs if the media query changes (e.g. DevTools device emulation).
  const isTouch = useTouchDevice();
  useEffect(() => {
    setMobileMode(isTouch);
  }, [isTouch]);

  // ── Mount: spawn + start rAF ───────────────────────────────────────────
  useEffect(() => {
    mountedRef.current = true;

    // Randomise spawn position (AC 1 core requirement)
    spawnRocketRandom();

    // Sync initial sector accent color to SVG elements
    strokeRef.current = getSectorAccent().hex;

    // Kick off render loop
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(rafRef.current);
    };
  }, [tick]);

  // ── Derived initial values (SSR-safe) ─────────────────────────────────
  // Use a static fallback for SSR (Jovian warm cream); sector accent applied
  // on mount via the subscribeSectorAccent useEffect above.
  const color     = strokeRef.current;
  const initAccent = getSectorAccent();
  const fill      = initAccent.rgba(0.06);
  const flameFill = initAccent.rgba(0.35);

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
        Sub-AC 2b-i: SVG filter for warp-entry directional motion blur.
        filterUnits="objectBoundingBox" (default) so x/y/width/height are
        relative to the rocket sprite's bounding box — generous overflow
        ensures blur doesn't clip at the edges.
        primitiveUnits="userSpaceOnUse" (default) so feGaussianBlur's
        stdDeviation values are in CSS pixels, matching our WARP_BLUR_PEAK_PX
        constant directly.
        The filter is activated/deactivated dynamically via the group's
        `filter` attribute (set/removed in the rAF tick above).
      */}
      <defs>
        <filter
          id="rocket-warp-blur"
          x="-60%"
          y="-60%"
          width="220%"
          height="220%"
        >
          <feGaussianBlur
            ref={blurRef}
            in="SourceGraphic"
            stdDeviation="0 0"
          />
        </filter>
      </defs>

      {/*
        Single <g> element — transform updated each rAF frame via DOM ref.
        All paths are in local "rocket space" (pointing up, centroid at origin).
        The transform translates to CSS-pixel position and rotates by heading.
        The `filter` attribute is added/removed dynamically during warp ENTRY.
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
