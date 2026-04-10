"use client";

import { useRef, useState, useCallback, useEffect } from "react";
import { GrayScottCanvas, GrayScottCanvasHandle } from "./GrayScottCanvas";
import { GrayScottFallback } from "./GrayScottFallback";
import { MicIndicator } from "@/components/ui/MicIndicator";
import { useMicrophone } from "@/hooks/useMicrophone";
import {
  createPingPong,
  destroyPingPong,
  getReadTarget,
  PingPongState,
} from "./pingPong";
import {
  createSimProgram,
  createFullScreenQuad,
  runSimSteps,
  destroySimProgram,
  SimProgram,
  SimQuad,
  SimParams,
} from "./simShader";
import {
  createDisplayProgram,
  renderDisplay,
  destroyDisplayProgram,
  DisplayProgram,
  PaletteIndex,
  PALETTE_COUNT,
  DEFAULT_PALETTE_INDEX,
} from "./displayShader";
import { SIM_WIDTH, SIM_HEIGHT } from "../reaction-diffusion/seeds";
import { DEFAULT_PRESET, getNextPreset, GrayScottPreset } from "./presets";
import { ParamInterpolator, presetToParams, GrayScottParams } from "./paramInterpolator";
import { notifyPaletteChange } from "@/lib/paletteStore";

// ─── Warmup burst ─────────────────────────────────────────────────────────────

/**
 * Number of simulation steps to run synchronously on the first frame.
 * This ensures patterns are visibly evolving immediately — without warmup,
 * the first several frames would show only the initial seed state with
 * no visible diffusion (because the seeds' V values are small and the
 * reaction needs some steps to create visible structure).
 *
 * 80 steps × dt=1.0 ≈ equivalent to ~80 biological time units.
 * At this point, seeds have begun diffusing and reacting, producing
 * visible concentration gradients that map to visible colors.
 *
 * Performance note: 80 GPU passes on a 512×512 float texture takes
 * ~2–4ms on modern hardware — negligible, and happens before first paint.
 */
const WARMUP_STEPS = 80;

// ─── Frame budget constants ───────────────────────────────────────────────────

/**
 * Target frame budget in milliseconds.
 * 20ms = 50 fps target. If a frame exceeds this, the adaptive governor
 * reduces stepsPerFrame to stay within budget.
 */
const FRAME_BUDGET_MS = 20;

/**
 * Minimum steps per frame regardless of frame budget pressure.
 * Keeps simulation visually alive even on very slow hardware.
 */
const MIN_STEPS_PER_FRAME = 1;

/**
 * Maximum adaptive steps per frame cap.
 * Prevents runaway on machines where each GPU pass is very cheap.
 * Individual presets set their target within this cap.
 */
const MAX_STEPS_PER_FRAME = 24;

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * GrayScottScene — Full-screen reaction-diffusion simulation.
 *
 * Orchestrates:
 * - WebGL2 canvas (Sub-AC 1) ✓
 * - Ping-pong GPU simulation (Sub-AC 2a) ✓
 * - Seeded initial state (Sub-AC 2b) ✓
 * - Render loop + first-frame liveness (Sub-AC 2c) ← THIS FILE
 * - Palette display (Sub-AC 3) ✓ (3 palettes, P key cycles)
 * - Mouse/touch interaction (Sub-AC 4) ✓ (drops V seeds at cursor)
 * - Microphone reactivity (Sub-AC 5) ✓ (mic amplitude modulates F)
 * - Keybindings (Sub-AC 6) ✓ (P=palette, R=reset, M=mic)
 *
 * Renders the CSS fallback if WebGL2 is not available.
 */
export function GrayScottScene() {
  const canvasHandleRef = useRef<GrayScottCanvasHandle>(null);
  const [unsupported, setUnsupported] = useState(false);

  /**
   * Canvas DOM element — set once the WebGL2 context is ready.
   * Used as the dependency for native touch event listener registration.
   * A React state (not a ref) so the two-finger tap useEffect fires
   * exactly once when the canvas becomes available.
   */
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);

  // ── GPU resource refs (never trigger re-renders) ───────────────────────────
  const glRef = useRef<WebGL2RenderingContext | null>(null);
  const pingPongRef = useRef<PingPongState | null>(null);
  const simProgRef = useRef<SimProgram | null>(null);
  const displayProgRef = useRef<DisplayProgram | null>(null);
  const quadRef = useRef<SimQuad | null>(null);

  // ── Render loop refs ───────────────────────────────────────────────────────
  const rafRef = useRef<number | null>(null);
  const canvasWidthRef = useRef<number>(0);
  const canvasHeightRef = useRef<number>(0);

  /**
   * Page-visibility pause flag.
   * Set true when `document.visibilityState === 'hidden'` to suspend the
   * rAF loop, saving GPU/battery when the tab is in the background.
   * The loop restarts automatically on `visibilitychange → visible`.
   */
  const pausedRef = useRef<boolean>(false);

  /**
   * Configurable N: steps-per-frame count used by the rAF loop.
   *
   * Initialized from the default preset. Updated when:
   *  - User cycles presets (P key) → preset.stepsPerFrame
   *  - Adaptive governor reduces it to stay within FRAME_BUDGET_MS
   *
   * This is a runtime-mutable ref — changes take effect immediately on
   * the next animation frame without a React re-render.
   */
  const stepsPerFrameRef = useRef<number>(DEFAULT_PRESET.stepsPerFrame);

  /**
   * Wall-clock timestamp of the last completed frame (performance.now()).
   * Used by the adaptive governor to measure frame duration and adjust N.
   */
  const lastFrameTimeRef = useRef<number>(0);

  // ── Simulation state refs (mutated in loop, not React state) ───────────────
  const presetRef = useRef<GrayScottPreset>(DEFAULT_PRESET);
  const paletteRef = useRef<PaletteIndex>(DEFAULT_PALETTE_INDEX);
  const firstFrameRef = useRef<boolean>(true);

  /**
   * Palette cross-fade state.
   *
   * On each P-key press, a snapshot of the current palette index is captured
   * before switching to the new target. The render loop advances
   * paletteBlendElapsedRef each frame, producing a normalised eased blend
   * progress [0→1] that drives the GPU mix() in the display shader.
   *
   * fromPaletteRef          — palette snapshot captured at P-press (FROM state)
   * paletteBlendElapsedRef  — ms elapsed since last P-press
   * PALETTE_BLEND_DURATION_MS — total cross-fade duration (matches param interpolator)
   *
   * Initialized settled (elapsed == duration) so first render shows a clean
   * single palette with no spurious blend.
   *
   * paletteBlendIdleRef — mirrors ParamInterpolator._isIdle:
   *   true  = transition complete; advance() is a no-op; fromPaletteRef === paletteRef.
   *   false = transition running; advance() progresses elapsed each frame.
   * Initialized true (settled) so the first render incurs no blend overhead.
   */
  const PALETTE_BLEND_DURATION_MS = 2000; // matches ParamInterpolator default
  const fromPaletteRef = useRef<PaletteIndex>(DEFAULT_PALETTE_INDEX);
  const paletteBlendElapsedRef = useRef<number>(PALETTE_BLEND_DURATION_MS); // settled
  /**
   * Idle flag for the palette cross-fade — set true when t reaches 1.
   * While idle, fromPaletteRef === paletteRef and paletteBlendT === 1.0,
   * making the GPU mix() call a free identity. Avoids per-frame state
   * accumulation or shader branching cost once the transition is complete.
   */
  const paletteBlendIdleRef = useRef<boolean>(true); // settled on mount

  /**
   * Parameter interpolation manager.
   * Initialized on canvas ready (needs the initial preset to be known).
   * Drives smooth F/k/diffA/diffB transitions when the user cycles presets.
   * The render loop reads params EXCLUSIVELY from getInterpolatedParams() —
   * never directly from presetRef — so all param changes are always smooth.
   */
  const interpolatorRef = useRef<ParamInterpolator | null>(null);

  /**
   * rAF-provided timestamp of the last frame (DOMHighResTimeStamp).
   * Used to compute deltaMs for interpolator.advance() — separate from
   * lastFrameTimeRef which is used by the adaptive governor.
   */
  const lastTimestampRef = useRef<number>(0);

  // ─── Microphone ────────────────────────────────────────────────────────────
  //
  // useMicrophone hook manages the full getUserMedia permission flow:
  //   - requestMic() MUST be called from within a user gesture (browser policy)
  //   - First pointer interaction auto-triggers the request (see handlePointerDown)
  //   - M key toggles on/off after initial request
  //   - All failures are silent — simulation continues without mic
  const mic = useMicrophone({
    onGrant: (analyser) => {
      if (process.env.NODE_ENV === 'development') {
        console.log('[GrayScott] Microphone granted — reactivity active.');
      }
      // analyserRef wired in via mic.analyserRef — no extra assignment needed
      void analyser; // suppress unused var warning; accessed via mic.analyserRef
    },
    onDeny: (reason, state) => {
      if (process.env.NODE_ENV === 'development') {
        console.log(`[GrayScott] Microphone ${state}: ${reason}`);
      }
    },
    onStop: () => {
      if (process.env.NODE_ENV === 'development') {
        console.log('[GrayScott] Microphone stopped.');
      }
    },
  });

  /**
   * Whether the mic has been requested yet (even once).
   * Prevents auto-requesting on every pointer interaction — we only
   * prompt ONCE on the first interaction, then the M key controls toggle.
   *
   * Initialized to true when wasGrantedPreviously — we auto-request on mount
   * in that case (browser typically grants silently without a dialog), so
   * pointer-triggered auto-request is suppressed to avoid double-requesting.
   */
  const micRequestedRef = useRef<boolean>(mic.wasGrantedPreviously);

  // ─── Auto-request mic on mount when previously granted ────────────────────
  //
  // If the user granted mic access in a prior session (stored in localStorage),
  // the browser has already remembered the permission for this origin. Calling
  // getUserMedia() here will silently grant without showing a permission dialog
  // on most browsers (Chrome, Edge, Firefox). Safari may still show it once.
  //
  // setTimeout(0) defers past React strict-mode double-invoke and ensures
  // AudioContext creation happens outside the synchronous render phase.
  // This path does NOT require a user gesture if the browser cached the grant.
  // If the browser revoked or forgot the grant, this silently fails.
  useEffect(() => {
    if (!mic.wasGrantedPreviously) return;
    const id = window.setTimeout(() => {
      if (
        mic.stateRef.current === "idle" ||
        mic.stateRef.current === "stopped"
      ) {
        if (process.env.NODE_ENV === "development") {
          console.log(
            "[GrayScottScene] Prior grant detected — silently re-requesting mic."
          );
        }
        mic.requestMic();
      }
    }, 0);
    return () => window.clearTimeout(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentionally mount-only — wasGrantedPreviously is stable after init

  // Legacy amplitude ref — kept for the render loop's micLevel calculation.
  // Updated each frame from mic.dataRef when mic is active.
  const micAmplitudeRef = useRef<number>(0);

  // ─── Mouse/touch feed coords ───────────────────────────────────────────────
  // These are read each frame — pointer events update them between frames.
  const pointerActiveRef = useRef<boolean>(false);
  const pointerURef = useRef<number>(0);  // normalized [0,1]
  const pointerVRef = useRef<number>(0);  // normalized [0,1]

  // ─── Mouse param bias — interpolation engine wiring ───────────────────────
  //
  // While the primary pointer is held down, cursor position and pressure
  // continuously modulate F (feed rate) and k (kill rate) around the current
  // preset's resting values. All shifts are routed through the ParamInterpolator
  // so they blend continuously rather than snapping.
  //
  // Biological rationale:
  //   X axis → F (feed rate): left = sparse/low-energy, right = lush/high-energy.
  //   Y axis → k (kill rate): top = more death/clearing, bottom = less death/persistence.
  //   pressure → amplitude: light touch = subtle modulation, hard press = full bias.
  //
  // The bias is anchored to the PRESET's resting F/k (not the current interpolated
  // value) so the effect is always relative to the preset's stable operating point.
  // Clamped to the biologically safe Pearson parameter plane boundaries.

  /** Max F bias from cursor X in each direction: preset.F ± MOUSE_F_BIAS */
  const MOUSE_F_BIAS = 0.006;
  /** Max k bias from cursor Y in each direction: preset.k ± MOUSE_K_BIAS */
  const MOUSE_K_BIAS = 0.004;
  /** Interpolation duration (ms) on mousedown — initial settle into biased state. */
  const MOUSE_BIAS_ONSET_MS = 400;
  /** Interpolation duration (ms) on mousemove — short chase keeps params responsive. */
  const MOUSE_BIAS_TRACK_MS = 150;
  /** Interpolation duration (ms) on mouseup/leave — slow organic return to preset. */
  const MOUSE_BIAS_RELEASE_MS = 800;

  /**
   * True while a primary pointer is held down and mouse-driven param bias is active.
   * Set false on mouseup/leave — triggers the slow organic return interpolation.
   */
  const mouseParamBiasActiveRef = useRef<boolean>(false);

  /**
   * True while 2+ simultaneous touches are active and driving multi-touch param bias.
   * When this flag is set, the primary pointer's param-bias updates (handlePointerMove)
   * are suppressed to prevent single-finger centroid conflicts with the multi-touch
   * centroid that the native touch handlers are computing.
   *
   * Lifecycle:
   *   - Set true  in native onTouchStart when e.touches.length >= 2
   *   - Set false in native onTouchEnd / onTouchCancel when e.touches drops below 2
   *   - On release: triggers organic return to preset (MOUSE_BIAS_RELEASE_MS)
   */
  const multiTouchParamBiasActiveRef = useRef<boolean>(false);

  // ─── Single-tap detection (mobile) ────────────────────────────────────────
  //
  // A "tap" is defined as a primary-pointer-down followed by pointer-up with:
  //   - No significant movement (< TAP_MOVE_THRESHOLD CSS pixels)
  //   - Within a short time window (< TAP_TIME_MS)
  //
  // On pointerdown we stamp immediately (fast visual feedback). On pointerup
  // we re-stamp at the lift position if it qualifies as a tap — this gives
  // the most accurate final injection point for precise finger placement.
  //
  // Multi-touch (pinch, two-finger scroll) is filtered via isPrimary: only
  // the primary pointer (first finger down) drives seed injection.
  const TAP_MOVE_THRESHOLD = 15; // CSS pixels — larger than accidental jitter
  const TAP_TIME_MS = 500;       // ms — generous for accessibility

  /**
   * Tap start state: set on primary pointerdown, cleared on pointerup/leave.
   * Stores CSS pixel coordinates and timestamp for gesture classification.
   */
  const tapStartRef = useRef<{
    x: number;
    y: number;
    time: number;
  } | null>(null);

  /**
   * Whether the primary pointer has moved enough to be classified as a drag.
   * Set true when cumulative movement exceeds TAP_MOVE_THRESHOLD.
   * Reset to false on each new pointerdown.
   */
  const tapMovedRef = useRef<boolean>(false);

  // ─── Two-finger tap gesture detection (touch events) ──────────────────────
  //
  // Detects exactly 2 simultaneous touches that:
  //   - Neither finger moves more than TWO_FINGER_TAP_MOVE_THRESHOLD px
  //   - Both fingers lift within TWO_FINGER_TAP_TIME_MS of the first contact
  //   - No 3rd finger lands during the gesture
  //
  // Distinguishes from:
  //   - Pinch-zoom: two-finger movement in opposite directions → moved flag set
  //   - Two-finger scroll: both fingers translate → moved flag set
  //   - Single-tap: only 1 touch → handled exclusively by pointer events
  //
  // Action: cycles the palette (P key equivalent) — mobile-accessible shortcut.
  // Registered as a native touch listener (not React synthetic event) so we can
  // observe all concurrent touches via TouchList.

  /** Max CSS px either finger may travel before the gesture is cancelled. */
  const TWO_FINGER_TAP_MOVE_THRESHOLD = 15;
  /** Total gesture window in ms: from first contact to last lift. */
  const TWO_FINGER_TAP_TIME_MS = 400;
  /**
   * Max ms between first and second finger making contact.
   * Allows rapidly successive (not perfectly simultaneous) taps while
   * rejecting deliberate one-finger-hold + second-tap gestures.
   */
  const TWO_FINGER_CONTACT_WINDOW_MS = 120;

  interface TwoFingerTapFinger {
    /** Touch.identifier from the TouchEvent */
    id: number;
    startX: number;
    startY: number;
    /** Most-recent tracked position in CSS pixels (updated on touchmove and at lift). */
    currentX: number;
    currentY: number;
    /** True once movement from start exceeds TWO_FINGER_TAP_MOVE_THRESHOLD. */
    moved: boolean;
  }

  interface TwoFingerTapState {
    /** performance.now() when the FIRST of the two fingers landed. */
    startTime: number;
    /** Exactly 2 finger records while tracking. */
    fingers: [TwoFingerTapFinger, TwoFingerTapFinger];
    /** Gesture cancelled: 3rd finger, too much movement, or timeout. */
    cancelled: boolean;
    /** How many of the 2 tracked fingers have been lifted. */
    liftCount: number;
  }

  /**
   * Two-finger tap state machine. null = IDLE.
   * IDLE → TRACKING (on 2nd finger contact) → SUCCESS | CANCELLED.
   */
  const twoFingerTapRef = useRef<TwoFingerTapState | null>(null);

  // ─── Render loop ───────────────────────────────────────────────────────────

  const startRenderLoop = useCallback(() => {
    /**
     * Core animation loop — called once per browser-rendered frame via rAF.
     *
     * Each invocation:
     *  1. Skips if paused (tab hidden) — saves GPU/battery.
     *  2. Builds simulation params (F, k, Du, Dv, dt) from current preset.
     *  3. Applies microphone modulation to F and micLevel if active.
     *  4. Determines N (steps this frame) from stepsPerFrameRef:
     *       - First frame adds WARMUP_STEPS for immediate visual liveness.
     *       - Adaptive governor halves N if last frame exceeded FRAME_BUDGET_MS.
     *  5. Runs N Gray-Scott compute passes via runSimSteps, which internally
     *     calls stepSim + swapPingPong after every single pass — ensuring the
     *     ping-pong read/write targets are correctly rotated between each step.
     *  6. Renders the current read target (post-swap result) to screen.
     *  7. Records frame duration for next frame's adaptive governor.
     *  8. Schedules the next frame.
     */
    const loop = (timestamp: number) => {
      // ── Paused: tab hidden — skip GPU work, stay scheduled ────────────────
      if (pausedRef.current) {
        // Don't advance interpolator while paused — keeps transitions
        // temporally accurate when tab regains focus.
        lastTimestampRef.current = 0;
        rafRef.current = requestAnimationFrame(loop);
        return;
      }

      const gl = glRef.current;
      const pp = pingPongRef.current;
      const sp = simProgRef.current;
      const dp = displayProgRef.current;
      const quad = quadRef.current;

      // Resources not yet ready (handles race on first frame) — reschedule
      if (!gl || !pp || !sp || !dp || !quad) {
        rafRef.current = requestAnimationFrame(loop);
        return;
      }

      // ── Frame start timestamp (wall clock, sub-ms precision) ──────────────
      const frameStart = performance.now();

      // ── Advance param interpolator + palette blend ────────────────────────
      //
      // Compute deltaMs from the rAF-provided DOMHighResTimeStamp, which is
      // more stable than performance.now() deltas across frames.
      // On first frame (lastTimestampRef === 0) use a nominal 16.67ms so the
      // interpolator starts in a clean state without a zero-length step.
      //
      // The interpolator is the EXCLUSIVE source of F/k/Du/Dv for this frame.
      // presetRef is still updated (for stepsPerFrame, dt, seedRadius) but its
      // reaction-diffusion params are always read via the interpolator snapshot.
      const interp = interpolatorRef.current;
      const deltaMs = lastTimestampRef.current > 0
        ? timestamp - lastTimestampRef.current
        : 16.67;
      if (interp) {
        interp.advance(deltaMs);
      }
      // ── Advance palette blend timer — mirrors ParamInterpolator.advance() ──
      //
      // No-op while idle: fromPaletteRef already snapped to paletteRef, so
      // the GPU mix() is already a free identity (mix(c, c, 1.0) = c).
      // When t reaches 1: snap fromPaletteRef to paletteRef (cleans up FROM
      // state) and mark idle so future frames skip this block entirely.
      if (!paletteBlendIdleRef.current) {
        paletteBlendElapsedRef.current += deltaMs;

        if (paletteBlendElapsedRef.current >= PALETTE_BLEND_DURATION_MS) {
          // Transition complete — clamp, snap, and mark idle.
          paletteBlendElapsedRef.current = PALETTE_BLEND_DURATION_MS;
          paletteBlendIdleRef.current = true;
          // Snap: from === to so subsequent renderDisplay calls pass a clean
          // prevPaletteIdx === paletteIdx with paletteBlendT === 1.0.
          fromPaletteRef.current = paletteRef.current;

          if (process.env.NODE_ENV === "development") {
            console.log(
              `[GrayScott] Palette blend complete — settled on palette ${paletteRef.current}`
            );
          }
        }
      }
      lastTimestampRef.current = timestamp;

      // ── Build simulation parameters from interpolated state ───────────────
      //
      // Read F, k, Du, Dv EXCLUSIVELY from the interpolator snapshot.
      // This ensures parameter changes always cross-fade smoothly and never
      // cause abrupt chemistry jumps — even when the user cycles presets rapidly.
      // dt and stepsPerFrame come from the target preset (non-interpolated) since
      // they are discrete/performance settings, not continuous chemistry.
      const preset = presetRef.current;
      const interpParams = interp?.getInterpolatedParams();
      const params: SimParams = {
        F:        interpParams?.F     ?? preset.F,
        k:        interpParams?.k     ?? preset.k,
        Du:       interpParams?.diffA ?? preset.Du,
        Dv:       interpParams?.diffB ?? preset.Dv,
        dt:       preset.dt,
        micLevel: 0.0,
      };

      // ── Mic modulation: raise F slightly + pass level to compute shader ──
      //
      // Modulation is layered ON TOP of the interpolated F value, so the
      // audio response scales correctly even mid-transition.
      // mic.stateRef / mic.analyserRef / mic.dataRef are all refs — safe to
      // read directly in the rAF loop without triggering re-renders.
      if (
        mic.stateRef.current === 'granted' &&
        mic.analyserRef.current &&
        mic.dataRef.current
      ) {
        mic.analyserRef.current.getByteFrequencyData(mic.dataRef.current);
        let sum = 0;
        for (let i = 0; i < mic.dataRef.current.length; i++) {
          sum += mic.dataRef.current[i];
        }
        const avg = sum / mic.dataRef.current.length / 255;
        micAmplitudeRef.current = avg;
        // F modulation: raise feed rate slightly when loud (base = interpolated F)
        params.F = Math.min(params.F + avg * 0.015, 0.10);
        // Pass level to shader for spatially-varied V injection (uMicLevel)
        params.micLevel = avg;
      }

      // ── Adaptive governor: measure last frame duration ────────────────────
      // If the previous frame took too long, reduce N to stay within budget.
      // We only govern after the first real frame (lastFrameTimeRef > 0).
      if (lastFrameTimeRef.current > 0) {
        const lastFrameMs = frameStart - lastFrameTimeRef.current;
        if (lastFrameMs > FRAME_BUDGET_MS && stepsPerFrameRef.current > MIN_STEPS_PER_FRAME) {
          // Frame was slow — halve N (floor, but never below MIN)
          stepsPerFrameRef.current = Math.max(
            MIN_STEPS_PER_FRAME,
            Math.floor(stepsPerFrameRef.current / 2)
          );
          if (process.env.NODE_ENV === "development") {
            console.warn(
              `[GrayScott] Frame took ${lastFrameMs.toFixed(1)}ms — ` +
              `reducing stepsPerFrame to ${stepsPerFrameRef.current}`
            );
          }
        } else if (
          lastFrameMs < FRAME_BUDGET_MS * 0.6 &&
          stepsPerFrameRef.current < preset.stepsPerFrame
        ) {
          // Frame has headroom — recover one step toward preset target
          stepsPerFrameRef.current = Math.min(
            preset.stepsPerFrame,
            stepsPerFrameRef.current + 1
          );
        }
      }

      // ── Determine N: steps to run this frame ──────────────────────────────
      //
      // On the very first frame (or after a preset/reset event):
      //   N = WARMUP_STEPS + configurable stepsPerFrame
      //   This gives the simulation a burst of integration steps so patterns
      //   are visibly evolved (not just empty seeds) on the very first render.
      //
      // Subsequent frames:
      //   N = stepsPerFrameRef.current (configurable, adaptive-governed)
      //
      // Each of the N steps runs one full Gray-Scott PDE integration pass:
      //   stepSim(read → write) then swapPingPong(pp)
      // After N steps, the simulation has advanced N biological time units.
      const stepsThisFrame: number = firstFrameRef.current
        ? WARMUP_STEPS + stepsPerFrameRef.current
        : stepsPerFrameRef.current;
      firstFrameRef.current = false;

      // ── Sim passes: N × (compute → ping-pong swap) ───────────────────────
      //
      // runSimSteps calls stepSim + swapPingPong for EACH of the N steps.
      // The ping-pong protocol within each step:
      //   - Bind write FBO (pp.targets[1 - readIndex])
      //   - Sample read texture (pp.targets[readIndex]) in the sim shader
      //   - Execute Gray-Scott GLSL: computes new U/V concentrations
      //   - Unbind FBO
      //   - swapPingPong(pp): flip readIndex (0→1 or 1→0)
      // After all N steps, pp.targets[readIndex] holds the latest state.
      runSimSteps(gl, sp, quad, pp, params, stepsThisFrame);

      // ── Display pass: blit current sim state to screen ────────────────────
      //
      // getReadTarget(pp) returns the texture that was LAST written to —
      // i.e. the result of the final sim step's output, already swapped in.
      //
      // Palette cross-fade: compute eased blend T from elapsed ms.
      // Cubic ease-in-out matches the param interpolator's easing curve so
      // chemistry params and palette colors evolve in perfect visual sync.
      //
      // When idle (transition complete), skip the division and easing math:
      // fromPaletteRef was already snapped to paletteRef, so passing 1.0
      // is a GPU no-op (mix(color, color, 1.0) == color).
      let paletteBlendT: number;
      if (paletteBlendIdleRef.current) {
        paletteBlendT = 1.0; // settled — no blend; GPU mix is free identity
      } else {
        // Active transition: map elapsed → normalised t → eased t.
        // Cubic ease-in-out: t<0.5 → 4t³, t≥0.5 → (t-1)(2t-2)² + 1
        const rawBlendT = paletteBlendElapsedRef.current / PALETTE_BLEND_DURATION_MS;
        paletteBlendT = rawBlendT < 0.5
          ? 4 * rawBlendT * rawBlendT * rawBlendT
          : (rawBlendT - 1) * (2 * rawBlendT - 2) * (2 * rawBlendT - 2) + 1;
      }

      renderDisplay(
        gl,
        dp,
        quad,
        getReadTarget(pp).texture,
        paletteRef.current,
        canvasWidthRef.current,
        canvasHeightRef.current,
        fromPaletteRef.current,
        paletteBlendT,
      );

      // ── Record frame end timestamp for next frame's governor ──────────────
      lastFrameTimeRef.current = performance.now();

      // ── Schedule next frame ───────────────────────────────────────────────
      rafRef.current = requestAnimationFrame(loop);
    };

    rafRef.current = requestAnimationFrame(loop);
  }, []);

  // ─── Canvas ready — initialize everything and immediately start loop ────────

  const handleReady = useCallback(
    (handle: GrayScottCanvasHandle) => {
      const { gl } = handle;
      if (!gl) return;

      glRef.current = gl;
      canvasWidthRef.current = handle.width;
      canvasHeightRef.current = handle.height;

      // ── Ping-pong buffers ──────────────────────────────────────────────────
      const pp = createPingPong(gl, SIM_WIDTH, SIM_HEIGHT);
      if (!pp) {
        setUnsupported(true);
        return;
      }
      pingPongRef.current = pp;

      // ── Simulation shader ──────────────────────────────────────────────────
      const sp = createSimProgram(gl);
      if (!sp) {
        setUnsupported(true);
        return;
      }
      simProgRef.current = sp;

      // ── Full-screen quad (shared between sim + display) ────────────────────
      // Both shaders use the same vertex layout — reuse a single VAO.
      const quad = createFullScreenQuad(gl, sp.aPos);
      if (!quad) {
        setUnsupported(true);
        return;
      }
      quadRef.current = quad;

      // ── Display shader ─────────────────────────────────────────────────────
      const dp = createDisplayProgram(gl);
      if (!dp) {
        setUnsupported(true);
        return;
      }
      displayProgRef.current = dp;

      // ── Param interpolator — initialized from default preset ──────────────
      // Must be created here (not at module/component init) so we have the
      // canonical initial preset. The render loop will read exclusively from
      // interpolatorRef.current.getInterpolatedParams() each frame.
      interpolatorRef.current = new ParamInterpolator({
        initial: presetToParams(presetRef.current),
      });

      if (process.env.NODE_ENV === "development") {
        console.log(
          "[GrayScott] All GPU resources ready. Starting render loop.",
          `Canvas: ${handle.width}×${handle.height} @ DPR ${handle.dpr}`,
          `Sim: ${SIM_WIDTH}×${SIM_HEIGHT}`,
          `Preset: ${presetRef.current.id}`,
          `Warmup: ${WARMUP_STEPS} steps on first frame`
        );
      }

      // ── Start render loop immediately — no deferred callback ──────────────
      // The loop starts within the same microtask tick as canvas mount.
      // On the first rAF callback, WARMUP_STEPS extra sim steps run to
      // ensure patterns are visibly evolving from the very first render.
      startRenderLoop();

      // ── Expose canvas DOM element for native touch listener registration ──
      // The two-finger tap useEffect depends on this value — setting it here
      // triggers that effect after React commits, safely after GPU init.
      setCanvasEl(handle.canvas);
    },
    [startRenderLoop, setCanvasEl]
  );

  const handleResize = useCallback((width: number, height: number, _dpr: number) => {
    canvasWidthRef.current = width;
    canvasHeightRef.current = height;
  }, []);

  const handleUnsupported = useCallback(() => {
    setUnsupported(true);
  }, []);

  // ─── Palette cycle — shared by P-key and two-finger tap ────────────────────

  /**
   * Advance to the next color palette and Gray-Scott preset.
   *
   * Extracted from the "p" keydown handler so it can also be called by the
   * two-finger tap gesture on mobile (same visual effect, different trigger).
   *
   * Steps:
   *  1. Snapshot current interpolated params + palette as FROM state.
   *  2. Resolve next preset + palette index.
   *  3. Hand snapshot + target to the param interpolator (smooth blend).
   *  4. Begin palette color cross-fade (fromPalette → nextPalette).
   *  5. Update preset metadata + adaptive governor state.
   */
  const cyclePalette = useCallback(() => {
    const interp = interpolatorRef.current;
    const paramSnapshot = interp?.getInterpolatedParams() ?? presetToParams(presetRef.current);
    const paletteSnapshot = paletteRef.current;

    const nextPreset = getNextPreset(presetRef.current);
    const nextPalette = ((paletteSnapshot + 1) % PALETTE_COUNT) as PaletteIndex;

    if (process.env.NODE_ENV === "development") {
      console.log(
        `[GrayScott] cyclePalette:`,
        `palette ${paletteSnapshot} → ${nextPalette}`,
        `| F ${paramSnapshot.F.toFixed(4)} → ${nextPreset.F}`,
        `| k ${paramSnapshot.k.toFixed(4)} → ${nextPreset.k}`,
        `| diffA ${paramSnapshot.diffA.toFixed(4)} → ${nextPreset.Du}`,
        `| diffB ${paramSnapshot.diffB.toFixed(4)} → ${nextPreset.Dv}`,
      );
    }

    if (interp) {
      interp.setTarget(presetToParams(nextPreset));
    }

    fromPaletteRef.current = paletteSnapshot;
    paletteRef.current = nextPalette;
    paletteBlendElapsedRef.current = 0;
    paletteBlendIdleRef.current = false;

    notifyPaletteChange(nextPalette);

    presetRef.current = nextPreset;
    stepsPerFrameRef.current = Math.min(nextPreset.stepsPerFrame, MAX_STEPS_PER_FRAME);
    lastFrameTimeRef.current = 0;
    firstFrameRef.current = true;

    if (process.env.NODE_ENV === "development") {
      console.log(
        `[GrayScott] Blend started: palette ${paletteSnapshot}→${nextPalette}`,
        `| Preset ${presetRef.current.id} → ${nextPreset.id}`,
        `| N=${stepsPerFrameRef.current}`,
        `| Duration: ${interp?.durationMs ?? PALETTE_BLEND_DURATION_MS}ms`,
      );
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Keybindings ────────────────────────────────────────────────────────────

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ignore when typing in an input
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return;

      switch (e.key.toLowerCase()) {
        // P — cycle to next color palette
        case "p": {
          cyclePalette();
          break;
        }

        // R — reset simulation to initial seed state
        case "r": {
          const interp = interpolatorRef.current;

          // ── Guard: skip texture reset while param blend is in progress ────
          //
          // Resetting the ping-pong texture state mid-transition would wipe
          // the evolved chemistry while the simulation parameters are still
          // cross-fading between presets. This produces a jarring discontinuity
          // (the new seeds react with half-way params that don't match either
          // preset's stable behaviour). The guard defers the reset until the
          // interpolation reaches its target.
          //
          // Implementation note: we do NOT abort the transition — the blend
          // continues normally; the user must press R again once it completes.
          if (interp && !interp.isIdle) {
            if (process.env.NODE_ENV === "development") {
              console.log(
                `[GrayScott] Reset skipped — param transition in progress ` +
                `(progress=${(interp.progress * 100).toFixed(0)}%). ` +
                `Press R again once transition completes.`
              );
            }
            break;
          }

          const gl = glRef.current;
          const pp = pingPongRef.current;
          if (gl && pp) {
            // Re-import reset lazily to avoid circular dependency
            import("./pingPong").then(({ resetPingPong }) => {
              resetPingPong(gl, pp);
              firstFrameRef.current = true; // warmup burst after reset
              // Restore preset's target stepsPerFrame — reset clears any
              // governor-imposed reductions from prior heavy frames
              stepsPerFrameRef.current = Math.min(
                presetRef.current.stepsPerFrame,
                MAX_STEPS_PER_FRAME
              );
              lastFrameTimeRef.current = 0;
              // Snap interpolator to current preset params — the reset starts
              // fresh chemistry, so params should be at their exact target
              // (no lingering partial blend state from a prior transition).
              if (interpolatorRef.current) {
                interpolatorRef.current.snapToTarget();
              }
              if (process.env.NODE_ENV === "development") {
                console.log(
                  `[GrayScott] Simulation reset. N restored to ${stepsPerFrameRef.current}`
                );
              }
            });
          }
          break;
        }

        // M — toggle microphone reactivity
        case "m": {
          // M key is a user gesture — safe to call requestMic() here.
          // toggleMic() will call requestMic() if not yet granted,
          // or stopMic() if currently active.
          micRequestedRef.current = true; // suppress auto-request on next pointer
          mic.toggleMic();
          break;
        }
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cyclePalette]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Mouse / Touch seed injection ──────────────────────────────────────────
  // Each pointer event stamps V=1, U=0 into the simulation at the pointer position.
  // We do this by uploading a small texSubImage2D patch to the current read texture.

  /**
   * Compute Gray-Scott params biased by cursor position and pointer pressure.
   *
   * Maps cursor X → F bias (feed rate modulation) and Y → k bias (kill rate
   * modulation) around the current preset's resting operating point.
   * Pressure (from PointerEvent.pressure) scales the amplitude:
   *   mouse (always 0.5) → full effect
   *   light touch (0.25) → half effect
   *   hard press  (1.0)  → full effect (capped)
   *
   * diffA / diffB are passed through from the current interpolated state —
   * diffusion is a physical material property that pointer pressure would
   * not realistically influence.
   *
   * @param normX    Normalized cursor X [0,1] (0=left, 1=right)
   * @param normY    Normalized cursor Y [0,1] (0=top, 1=bottom)
   * @param pressure PointerEvent.pressure [0,1] (default 0.5 on mouse)
   */
  const computeMouseBiasedParams = useCallback(
    (normX: number, normY: number, pressure: number): GrayScottParams => {
      const preset = presetRef.current;
      const interp = interpolatorRef.current;

      // Carry current diffA/diffB from interpolated state (preserves any
      // in-progress preset transition rather than snapping diffusion back).
      const currentSnap = interp?.getInterpolatedParams();
      const diffA = currentSnap?.diffA ?? preset.Du;
      const diffB = currentSnap?.diffB ?? preset.Dv;

      // Pressure: mouse browsers report 0.5 → normalize to [0,1].
      // touch: 0→0, 0.5→1.0, 1.0→1.0 (capped). Light finger = subtle effect.
      const pressureNorm = Math.min(1.0, pressure * 2.0);

      // Map cursor to centered [-1, +1] range, scale by bias amplitude + pressure.
      const fBias = (normX - 0.5) * 2.0 * MOUSE_F_BIAS * pressureNorm;
      const kBias = (normY - 0.5) * 2.0 * MOUSE_K_BIAS * pressureNorm;

      // Anchor bias to preset's resting chemistry, not the current interpolated
      // value. This ensures the bias magnitude is consistent regardless of which
      // transitional state the system is in (e.g. mid-P-key blend).
      const targetF = preset.F + fBias;
      const targetK = preset.k + kBias;

      // Clamp to Pearson safe boundaries (from presets.ts parameter map comments).
      // Beyond these edges patterns collapse or diverge rather than shift morphology.
      const F = Math.max(0.010, Math.min(0.100, targetF));
      const k = Math.max(0.040, Math.min(0.072, targetK));

      return { F, k, diffA, diffB };
    },
    [] // presetRef / interpolatorRef are refs — stable across renders
  ); // eslint-disable-line react-hooks/exhaustive-deps

  const stampSeed = useCallback(
    (normX: number, normY: number) => {
      const gl = glRef.current;
      const pp = pingPongRef.current;
      if (!gl || !pp) return;

      // Seed radius in simulation pixels
      const seedRadius = presetRef.current.seedRadius;
      const cx = Math.round(normX * pp.width);
      // Y-axis: CSS normY=0 is TOP of screen. WebGL texture row 0 is the BOTTOM
      // (OpenGL convention — texImage2D row 0 ↔ UV v=0 ↔ bottom of screen).
      // Invert Y so a click/tap at the top of the screen stamps near the top
      // of the rendered image (i.e. near the top of the screen).
      const cy = Math.round((1.0 - normY) * pp.height);
      const r = seedRadius;

      // Stamp a small filled circle of V=1, U=0 into the read texture
      const diameter = r * 2 + 1;
      const patch = new Float32Array(diameter * diameter * 4);

      for (let py = 0; py < diameter; py++) {
        for (let px = 0; px < diameter; px++) {
          const dx = px - r;
          const dy = py - r;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist <= r) {
            const idx = (py * diameter + px) * 4;
            // V=1 (catalyst), U=0 (depleted food), B=0, A=1
            patch[idx + 0] = 0.0;  // U
            patch[idx + 1] = 1.0;  // V
            patch[idx + 2] = 0.0;
            patch[idx + 3] = 1.0;
          } else {
            // Outside circle: keep original (but we don't know original values here,
            // so we leave U=0 outside patch area — only the circle region is uploaded)
            const idx = (py * diameter + px) * 4;
            // Fill with equilibrium so non-circle pixels don't corrupt state
            // Note: texSubImage2D uploads the WHOLE patch rectangle, so we must
            // fill non-circle pixels with a safe value.
            // Since we can't read back the texture efficiently, we use a
            // "transparent" approach: write only U=1,V=0 for pixels outside circle
            // (this is the equilibrium state — no effect on ongoing reaction outside seed)
            patch[idx + 0] = 1.0;  // U = equilibrium
            patch[idx + 1] = 0.0;  // V = 0
            patch[idx + 2] = 0.0;
            patch[idx + 3] = 1.0;
          }
        }
      }

      // Upload patch to BOTH ping-pong targets to prevent ghosting
      // (the next sim step will read from the current read target,
      // but the write target also needs to be updated or it will
      // overwrite our seed on the next swap)
      const xOff = Math.max(0, cx - r);
      const yOff = Math.max(0, cy - r);
      const patchW = Math.min(diameter, pp.width - xOff);
      const patchH = Math.min(diameter, pp.height - yOff);

      for (const target of pp.targets) {
        gl.bindTexture(gl.TEXTURE_2D, target.texture);
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          xOff,
          yOff,
          patchW,
          patchH,
          gl.RGBA,
          gl.FLOAT,
          patch
        );
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    },
    []
  );

  // ─── Pointer event handlers ─────────────────────────────────────────────────

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      // Left-click (button === 0) injects chemical V — seeds new pattern growth.
      // Right-click (button === 2) is reserved for erase/disturb (handled separately).
      if (e.button !== 0) return;

      // ── Multi-touch guard ─────────────────────────────────────────────────
      // On mobile, each finger down fires a separate pointer event.
      // Only the primary pointer (first finger) drives seed injection.
      // This prevents pinch-to-zoom or two-finger scroll from accidentally
      // creating seeds at two simultaneous locations.
      if (!e.isPrimary) return;

      // Record tap start for gesture classification in handlePointerUp.
      tapStartRef.current = { x: e.clientX, y: e.clientY, time: performance.now() };
      tapMovedRef.current = false;

      pointerActiveRef.current = true;
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      pointerURef.current = nx;
      pointerVRef.current = ny;

      // ── First-interaction mic request ─────────────────────────────────────────
      //
      // getUserMedia MUST be called from within a user gesture context (browser
      // autoplay + media capture policy). The first pointer-down is the earliest
      // safe point to request mic access — it satisfies the gesture requirement
      // on all major browsers (Chrome, Firefox, Safari, Edge).
      //
      // We only request ONCE (micRequestedRef prevents repeated dialogs).
      // After the initial prompt, the M key handles toggle on/off.
      // If denied or unavailable, the simulation continues silently.
      if (!micRequestedRef.current) {
        micRequestedRef.current = true;
        mic.requestMic();
      }

      // ── Mouse param bias — onset ──────────────────────────────────────────
      //
      // On pointer-down, begin blending simulation params toward the
      // cursor-position-biased target. The interpolator starts from wherever
      // it currently sits (no jump) and eases toward the biased params
      // over MOUSE_BIAS_ONSET_MS. This gives the chemical system a moment to
      // "feel" the user's presence before shifting into the new local chemistry.
      mouseParamBiasActiveRef.current = true;
      const interp = interpolatorRef.current;
      if (interp) {
        const biasedParams = computeMouseBiasedParams(nx, ny, e.pressure);
        interp.setTarget(biasedParams, MOUSE_BIAS_ONSET_MS);
        if (process.env.NODE_ENV === "development") {
          console.log(
            `[GrayScott] Mouse bias onset: pos=(${nx.toFixed(3)}, ${ny.toFixed(3)}) ` +
            `pressure=${e.pressure.toFixed(2)} ` +
            `→ F=${biasedParams.F.toFixed(4)}, k=${biasedParams.k.toFixed(4)}`
          );
        }
      }

      // Stamp immediately — gives instant visual feedback on both mouse and touch.
      // For a tap gesture, we re-stamp on pointerup at the final lift position
      // to correct for any sub-pixel drift during finger contact.
      stampSeed(nx, ny);
    },
    [stampSeed, mic, computeMouseBiasedParams]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      // Only track the primary pointer — ignore secondary touch points.
      if (!e.isPrimary) return;

      // Only paint while left button is held (buttons bitmask bit 0).
      // Prevents accidental injection during right-drag or two-finger gestures.
      if (!pointerActiveRef.current) return;
      if ((e.buttons & 1) === 0) {
        // Left button released mid-move (e.g. pointer left canvas and re-entered)
        pointerActiveRef.current = false;
        tapStartRef.current = null;
        return;
      }

      // Track cumulative movement for tap-vs-drag classification.
      // Once tapMovedRef is true it stays true until the next pointerdown.
      if (!tapMovedRef.current && tapStartRef.current) {
        const dx = e.clientX - tapStartRef.current.x;
        const dy = e.clientY - tapStartRef.current.y;
        if (dx * dx + dy * dy > TAP_MOVE_THRESHOLD * TAP_MOVE_THRESHOLD) {
          tapMovedRef.current = true;
        }
      }

      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      pointerURef.current = nx;
      pointerVRef.current = ny;

      // ── Mouse param bias — continuous tracking ────────────────────────────
      //
      // Each mousemove while held updates the interpolation target so params
      // continuously chase the cursor. MOUSE_BIAS_TRACK_MS (150ms) is short
      // enough to feel responsive but long enough that rapid micro-movements
      // don't cause visible flicker — the interpolator always starts from the
      // current live value (no jump), producing a smooth trailing effect.
      //
      // Suppressed when multiTouchParamBiasActiveRef is true — multi-touch
      // centroid tracking in the native touch handlers takes priority in that
      // case to avoid single-finger coords overwriting the centroid.
      if (mouseParamBiasActiveRef.current && !multiTouchParamBiasActiveRef.current) {
        const interp = interpolatorRef.current;
        if (interp) {
          const biasedParams = computeMouseBiasedParams(nx, ny, e.pressure);
          interp.setTarget(biasedParams, MOUSE_BIAS_TRACK_MS);
        }
      }

      stampSeed(nx, ny);
    },
    [stampSeed, computeMouseBiasedParams]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      // Only clear active flag when left button is released.
      if (e.button !== 0) return;
      // Only handle the primary pointer — ignore secondary touch lifts.
      if (!e.isPrimary) return;

      pointerActiveRef.current = false;

      // ── Mouse param bias — release: organic return to preset chemistry ─────
      //
      // When the pointer lifts, begin blending back to the preset's resting
      // parameters over MOUSE_BIAS_RELEASE_MS (800ms). The slow return gives
      // the chemical system time to "settle" back to its natural operating
      // point — a fast snap-back would feel jarring and unbiological.
      // We start from current interpolated position (no jump) via setTarget().
      if (mouseParamBiasActiveRef.current) {
        mouseParamBiasActiveRef.current = false;
        const interp = interpolatorRef.current;
        if (interp) {
          interp.setTarget(presetToParams(presetRef.current), MOUSE_BIAS_RELEASE_MS);
          if (process.env.NODE_ENV === "development") {
            const preset = presetRef.current;
            console.log(
              `[GrayScott] Mouse bias release: returning to preset '${preset.id}' ` +
              `F=${preset.F}, k=${preset.k} over ${MOUSE_BIAS_RELEASE_MS}ms`
            );
          }
        }
      }

      // ── Tap confirmation stamp ─────────────────────────────────────────────
      //
      // If this pointer-up completes a single-tap gesture (primary pointer,
      // no significant movement, within time window), re-stamp at the exact
      // lift coordinates. This corrects any micro-drift between contact and
      // lift on touchscreens, giving sub-pixel accurate placement at the
      // intended tap position.
      //
      // Why re-stamp on up (not just on down)?
      //   - Fingers can drift slightly between press and lift (~5–12px typical)
      //   - The lift position is the "intended" target — it's where the user's
      //     mental model says they tapped
      //   - Re-stamping is cheap (one texSubImage2D call) and ensures the
      //     reaction front grows from precisely where the user expected
      const tapStart = tapStartRef.current;
      if (tapStart && !tapMovedRef.current) {
        const elapsed = performance.now() - tapStart.time;
        if (elapsed < TAP_TIME_MS) {
          const canvas = e.currentTarget;
          const rect = canvas.getBoundingClientRect();
          const nx = (e.clientX - rect.left) / rect.width;
          const ny = (e.clientY - rect.top) / rect.height;
          stampSeed(nx, ny);
          if (process.env.NODE_ENV === "development") {
            console.log(
              `[GrayScott] Single-tap confirmed at (${nx.toFixed(3)}, ${ny.toFixed(3)}) ` +
              `| elapsed=${elapsed.toFixed(0)}ms`
            );
          }
        }
      }

      tapStartRef.current = null;
      tapMovedRef.current = false;
    },
    [stampSeed]
  );

  /**
   * Pointer-leave: always clear the left-button active flag and tap state.
   * pointerleave may fire with button=-1 (no button state changed),
   * so we can't rely on the button check used in handlePointerUp.
   * Clearing tapStartRef here prevents a stale tap-start from persisting
   * after the pointer has left the canvas (e.g. swipe off-screen).
   *
   * Also releases any active mouse param bias so the chemistry returns to
   * the preset's resting state when the pointer exits the canvas boundary.
   */
  const handlePointerLeave = useCallback(() => {
    pointerActiveRef.current = false;
    tapStartRef.current = null;
    tapMovedRef.current = false;

    // ── Mouse param bias — release on canvas exit ──────────────────────────
    // Same slow organic return as handlePointerUp — the chemistry should
    // drift back to its natural preset operating point after the finger leaves.
    if (mouseParamBiasActiveRef.current) {
      mouseParamBiasActiveRef.current = false;
      const interp = interpolatorRef.current;
      if (interp) {
        interp.setTarget(presetToParams(presetRef.current), MOUSE_BIAS_RELEASE_MS);
      }
    }
  }, []);

  // ─── Erase region (right-click / context-menu) ──────────────────────────────
  // Writes equilibrium state (U=1, V=0) to a circular region at the cursor,
  // dissolving evolved patterns and resetting that area to blank chemistry.
  // The erase radius is larger than the seed radius so it feels satisfying
  // and creates a clearly visible "hole" in the reaction field.

  const eraseRegion = useCallback(
    (normX: number, normY: number) => {
      const gl = glRef.current;
      const pp = pingPongRef.current;
      if (!gl || !pp) return;

      // Erase radius: 2.5× seed radius, minimum 12 sim-pixels
      const eraseRadius = Math.max(Math.round(presetRef.current.seedRadius * 2.5), 12);
      const cx = Math.round(normX * pp.width);
      // Y-axis inversion: same convention as stampSeed (CSS top=0 → texture bottom=0)
      const cy = Math.round((1.0 - normY) * pp.height);
      const r = eraseRadius;
      const diameter = r * 2 + 1;

      // Fill entire patch with equilibrium: U=1, V=0 (no reaction, no product).
      // Uniform fill avoids per-pixel branching and makes the upload simple.
      // Equilibrium values have no effect on chemistry outside the intended circle.
      const patch = new Float32Array(diameter * diameter * 4);
      for (let i = 0; i < diameter * diameter; i++) {
        const idx = i * 4;
        patch[idx + 0] = 1.0;  // U = full food (equilibrium)
        patch[idx + 1] = 0.0;  // V = no catalyst
        patch[idx + 2] = 0.0;
        patch[idx + 3] = 1.0;
      }

      const xOff = Math.max(0, cx - r);
      const yOff = Math.max(0, cy - r);
      const patchW = Math.min(diameter, pp.width - xOff);
      const patchH = Math.min(diameter, pp.height - yOff);

      // Upload to both ping-pong targets — prevents ghosting on next swap
      for (const target of pp.targets) {
        gl.bindTexture(gl.TEXTURE_2D, target.texture);
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          xOff,
          yOff,
          patchW,
          patchH,
          gl.RGBA,
          gl.FLOAT,
          patch
        );
      }
      gl.bindTexture(gl.TEXTURE_2D, null);

      if (process.env.NODE_ENV === "development") {
        console.log(
          `[GrayScott] Erased region at (${normX.toFixed(2)}, ${normY.toFixed(2)}) r=${r}px`
        );
      }
    },
    []
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      // Suppress browser context menu — right-click disturbs the field
      e.preventDefault();
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      eraseRegion(nx, ny);
    },
    [eraseRegion]
  );

  // ─── Page Visibility API — pause/resume rAF loop ────────────────────────────
  //
  // When the user switches tabs or minimizes the window, the browser fires
  // a `visibilitychange` event with document.visibilityState === 'hidden'.
  // We set pausedRef=true so the rAF callback is a no-op (no GPU work),
  // and reset it on 'visible' to resume. The rAF loop itself stays scheduled
  // throughout — this avoids the overhead of cancel+restart and ensures the
  // loop is always in a predictable running state.
  //
  // Battery/CPU savings: on 'hidden', the browser often throttles rAF to
  // ~1 fps anyway, but pausedRef ensures we skip GPU work entirely.

  useEffect(() => {
    const onVisibilityChange = () => {
      const hidden = document.visibilityState === "hidden";
      pausedRef.current = hidden;

      if (!hidden) {
        // Resuming — reset frame-timing so the governor doesn't penalize
        // the first resumed frame (which may appear to take very long due
        // to the gap while hidden).
        lastFrameTimeRef.current = 0;
        // Also reset interpolator timestamp — the rAF clock was frozen while
        // hidden, so the next deltaMs would be enormous and cause the
        // interpolator to jump straight to its target. Reset ensures the
        // transition continues smoothly from where it left off.
        lastTimestampRef.current = 0;

        if (process.env.NODE_ENV === "development") {
          console.log("[GrayScott] Tab visible — render loop resumed.");
        }
      } else {
        if (process.env.NODE_ENV === "development") {
          console.log("[GrayScott] Tab hidden — render loop paused.");
        }
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    // Set initial pause state in case component mounts while tab is hidden
    pausedRef.current = document.visibilityState === "hidden";

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  // ─── Two-finger tap: native touch event listeners ───────────────────────────
  //
  // Runs once when the canvas DOM element becomes available (after WebGL2 init).
  // Uses native TouchEvent listeners rather than React synthetic pointer events
  // because we need to observe ALL simultaneous touches (not just isPrimary),
  // and we need access to the full TouchList to count concurrent contacts.
  //
  // The gesture is isolated from the existing pointer-event seed injection:
  //   - Pointer events (primary only) handle single-finger seed stamping.
  //   - Touch events (all fingers) handle the two-finger tap palette cycle.
  // Both systems run in parallel — a single-finger tap triggers seed injection
  // via pointer events regardless of whether the two-finger tap logic is active.
  //
  // touchAction: "none" on the canvas prevents browser defaults (scroll, zoom),
  // ensuring our touch events fire reliably and are not eaten by the browser.

  useEffect(() => {
    if (!canvasEl) return;

    // ── State machine helpers ────────────────────────────────────────────────

    /** Build a finger record from a Touch object. */
    const makeFinger = (t: Touch): TwoFingerTapFinger => ({
      id: t.identifier,
      startX: t.clientX,
      startY: t.clientY,
      currentX: t.clientX,
      currentY: t.clientY,
      moved: false,
    });

    /**
     * Find a tracked finger by Touch.identifier.
     * Returns undefined if the touch is not one we're tracking
     * (e.g. a 3rd finger that landed after we cancelled).
     */
    const findFinger = (
      state: TwoFingerTapState,
      id: number
    ): TwoFingerTapFinger | undefined =>
      state.fingers.find((f) => f.id === id);

    // ── Multi-touch centroid helper ──────────────────────────────────────────

    /**
     * Compute the normalized [0,1] centroid of all active touches.
     * Converts each touch's clientX/Y to canvas-local coords then averages.
     * Returns null when no touches are present (shouldn't happen in practice).
     */
    const getTouchCentroid = (
      touches: TouchList,
      rect: DOMRect
    ): { nx: number; ny: number } | null => {
      if (touches.length === 0) return null;
      let sumX = 0;
      let sumY = 0;
      for (let i = 0; i < touches.length; i++) {
        sumX += (touches[i].clientX - rect.left) / rect.width;
        sumY += (touches[i].clientY - rect.top) / rect.height;
      }
      return {
        nx: Math.max(0, Math.min(1, sumX / touches.length)),
        ny: Math.max(0, Math.min(1, sumY / touches.length)),
      };
    };

    // ── touchstart ──────────────────────────────────────────────────────────

    const onTouchStart = (e: TouchEvent) => {
      const touchCount = e.touches.length;

      // ── Multi-touch param bias — onset ────────────────────────────────────
      //
      // When a second finger lands (or more), switch from single-touch primary-
      // pointer bias to multi-touch centroid bias. All active touch positions
      // are averaged into a centroid that drives F/k modulation via the same
      // computeMouseBiasedParams function used by mouse/single-touch, giving
      // a coherent, biologically motivated response to multi-finger input.
      //
      // We begin the transition with MOUSE_BIAS_ONSET_MS so the interpolator
      // eases into the centroid-derived params rather than snapping, matching
      // the organic feel of single-touch onset.
      if (touchCount >= 2) {
        if (!multiTouchParamBiasActiveRef.current) {
          multiTouchParamBiasActiveRef.current = true;
        }
        const rect = canvasEl.getBoundingClientRect();
        const centroid = getTouchCentroid(e.touches, rect);
        if (centroid) {
          const interp = interpolatorRef.current;
          if (interp) {
            // Use 0.5 pressure (equivalent to mouse default) — touch pressure
            // from TouchEvent is not reliable across devices so we use a constant.
            const biasedParams = computeMouseBiasedParams(centroid.nx, centroid.ny, 0.5);
            interp.setTarget(biasedParams, MOUSE_BIAS_ONSET_MS);
            if (process.env.NODE_ENV === "development") {
              console.log(
                `[GrayScott] Multi-touch bias onset: ${touchCount} fingers ` +
                `centroid=(${centroid.nx.toFixed(3)}, ${centroid.ny.toFixed(3)}) ` +
                `→ F=${biasedParams.F.toFixed(4)}, k=${biasedParams.k.toFixed(4)}`
              );
            }
          }
        }
      }

      if (touchCount === 2 && !twoFingerTapRef.current) {
        // Second finger just landed — start tracking.
        // changedTouches contains only the newly added touch;
        // e.touches contains ALL current touches (both fingers).
        const t0 = e.touches[0];
        const t1 = e.touches[1];

        // Reject if the fingers landed too far apart in time —
        // check against TWO_FINGER_CONTACT_WINDOW_MS by inspecting
        // whether a prior single-finger pointerdown timestamp suggests
        // the first finger has been held a long time.
        // We approximate via tapStartRef: if first finger's down-time
        // exceeds the window, it's a hold-then-tap (not a 2-finger tap).
        const now = performance.now();
        if (tapStartRef.current) {
          const firstFingerAge = now - tapStartRef.current.time;
          if (firstFingerAge > TWO_FINGER_CONTACT_WINDOW_MS) {
            // First finger was held too long before second arrived → not a tap.
            if (process.env.NODE_ENV === "development") {
              console.log(
                `[GrayScott] 2-finger tap rejected: first finger held ${firstFingerAge.toFixed(0)}ms ` +
                `(threshold ${TWO_FINGER_CONTACT_WINDOW_MS}ms)`
              );
            }
            return;
          }
        }

        twoFingerTapRef.current = {
          startTime: now,
          fingers: [makeFinger(t0), makeFinger(t1)],
          cancelled: false,
          liftCount: 0,
        };

        if (process.env.NODE_ENV === "development") {
          console.log("[GrayScott] 2-finger tap: TRACKING started");
        }
      } else if (touchCount > 2 && twoFingerTapRef.current) {
        // 3rd (or more) finger landed while we were tracking → cancel.
        twoFingerTapRef.current.cancelled = true;
        if (process.env.NODE_ENV === "development") {
          console.log("[GrayScott] 2-finger tap: CANCELLED (3+ fingers)");
        }
      }
    };

    // ── touchmove ───────────────────────────────────────────────────────────

    const onTouchMove = (e: TouchEvent) => {
      // ── Multi-touch param bias — continuous centroid tracking ─────────────
      //
      // While 2+ fingers are active, continuously chase the centroid of all
      // active touches through the interpolation engine using MOUSE_BIAS_TRACK_MS.
      // This mirrors handlePointerMove's single-touch tracking: each move event
      // kicks off a short (150ms) interpolation so the chemistry responsively
      // follows the evolving hand position without visible flicker.
      //
      // This runs regardless of whether the two-finger tap gesture is active
      // or cancelled — param modulation and gesture recognition are independent.
      if (multiTouchParamBiasActiveRef.current && e.touches.length >= 2) {
        const rect = canvasEl.getBoundingClientRect();
        const centroid = getTouchCentroid(e.touches, rect);
        if (centroid) {
          const interp = interpolatorRef.current;
          if (interp) {
            const biasedParams = computeMouseBiasedParams(centroid.nx, centroid.ny, 0.5);
            interp.setTarget(biasedParams, MOUSE_BIAS_TRACK_MS);
          }
        }
      }

      const state = twoFingerTapRef.current;
      if (!state || state.cancelled) return;

      // Check each changed touch against its recorded start position.
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        const finger = findFinger(state, t.identifier);
        if (!finger) continue;

        // Always update current position so centroid is accurate at lift time.
        finger.currentX = t.clientX;
        finger.currentY = t.clientY;

        if (!finger.moved) {
          const dx = t.clientX - finger.startX;
          const dy = t.clientY - finger.startY;
          if (dx * dx + dy * dy > TWO_FINGER_TAP_MOVE_THRESHOLD * TWO_FINGER_TAP_MOVE_THRESHOLD) {
            finger.moved = true;
            state.cancelled = true; // any movement cancels the gesture
            if (process.env.NODE_ENV === "development") {
              console.log(
                `[GrayScott] 2-finger tap: CANCELLED (finger ${t.identifier} moved ` +
                `${Math.sqrt(dx * dx + dy * dy).toFixed(1)}px)`
              );
            }
            break;
          }
        }
      }
    };

    // ── touchend ────────────────────────────────────────────────────────────

    const onTouchEnd = (e: TouchEvent) => {
      const state = twoFingerTapRef.current;
      if (!state) return;

      // Update current positions for lifting fingers and count lifts.
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        const finger = findFinger(state, t.identifier);
        if (finger) {
          // Capture final position at the moment of lift — most accurate centroid.
          finger.currentX = t.clientX;
          finger.currentY = t.clientY;
          state.liftCount++;
        }
      }

      // Both fingers lifted?
      if (state.liftCount >= 2) {
        const elapsed = performance.now() - state.startTime;

        if (!state.cancelled && elapsed < TWO_FINGER_TAP_TIME_MS) {
          // ── SUCCESS: erase simulation state at tap centroid ─────────────
          //
          // Compute the centroid of both fingers' final lift positions
          // (in CSS pixels), then convert to normalized canvas coordinates
          // [0,1] and forward to eraseRegion() which writes U=1, V=0
          // in a radius around that point via WebGL texSubImage2D.
          const rect = canvasEl.getBoundingClientRect();
          const [f0, f1] = state.fingers;
          const centroidCssX = (f0.currentX + f1.currentX) / 2;
          const centroidCssY = (f0.currentY + f1.currentY) / 2;
          const normCx = (centroidCssX - rect.left) / rect.width;
          const normCy = (centroidCssY - rect.top) / rect.height;

          // Clamp to [0,1] in case the lift occurs at the very edge
          const normCxClamped = Math.max(0, Math.min(1, normCx));
          const normCyClamped = Math.max(0, Math.min(1, normCy));

          eraseRegion(normCxClamped, normCyClamped);

          if (process.env.NODE_ENV === "development") {
            console.log(
              `[GrayScott] 2-finger tap: SUCCESS → erase at centroid ` +
              `(${normCxClamped.toFixed(3)}, ${normCyClamped.toFixed(3)}) ` +
              `elapsed=${elapsed.toFixed(0)}ms`
            );
          }
        } else if (process.env.NODE_ENV === "development") {
          console.log(
            `[GrayScott] 2-finger tap: rejected at liftoff ` +
            `(cancelled=${state.cancelled}, elapsed=${elapsed.toFixed(0)}ms, ` +
            `threshold=${TWO_FINGER_TAP_TIME_MS}ms)`
          );
        }

        // Reset state machine to IDLE.
        twoFingerTapRef.current = null;
      }
    };

    // ── touchcancel ─────────────────────────────────────────────────────────
    // Browser cancels the touch sequence (e.g. incoming call, swipe-to-home).
    // Always abort the gesture — we can't verify a clean lift.

    const onTouchCancel = () => {
      if (twoFingerTapRef.current) {
        twoFingerTapRef.current = null;
        if (process.env.NODE_ENV === "development") {
          console.log("[GrayScott] 2-finger tap: CANCELLED (touchcancel)");
        }
      }
    };

    // ── Register listeners ───────────────────────────────────────────────────
    //
    // passive: false — needed so future preventDefault() calls are valid
    // (even though we currently don't prevent default, keeping this option
    // open prevents console warnings if we add it later).
    // The canvas already has touchAction: "none" which suppresses browser
    // pan/zoom — this just ensures our handlers can also cancel if needed.
    const opts: AddEventListenerOptions = { passive: true };

    canvasEl.addEventListener("touchstart", onTouchStart, opts);
    canvasEl.addEventListener("touchmove", onTouchMove, opts);
    canvasEl.addEventListener("touchend", onTouchEnd, opts);
    canvasEl.addEventListener("touchcancel", onTouchCancel, opts);

    return () => {
      canvasEl.removeEventListener("touchstart", onTouchStart);
      canvasEl.removeEventListener("touchmove", onTouchMove);
      canvasEl.removeEventListener("touchend", onTouchEnd);
      canvasEl.removeEventListener("touchcancel", onTouchCancel);
      // Reset gesture state so a remount starts clean.
      twoFingerTapRef.current = null;
    };
  }, [canvasEl, eraseRegion]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Cleanup ────────────────────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      // Cancel render loop
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }

      // Note: mic stream cleanup is handled by useMicrophone hook's own
      // useEffect cleanup — no manual stream.stop() needed here.

      // Destroy GPU resources
      const gl = glRef.current;
      if (gl) {
        const pp = pingPongRef.current;
        const sp = simProgRef.current;
        const dp = displayProgRef.current;
        const quad = quadRef.current;

        if (pp) destroyPingPong(gl, pp);
        if (sp && quad) destroySimProgram(gl, sp, quad);
        if (dp) destroyDisplayProgram(gl, dp);
      }
    };
  }, []);

  // ─── Render ─────────────────────────────────────────────────────────────────

  if (unsupported) {
    return <GrayScottFallback />;
  }

  return (
    <>
      <GrayScottCanvas
        ref={canvasHandleRef}
        onReady={handleReady}
        onResize={handleResize}
        onUnsupported={handleUnsupported}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContextMenu}
      />
      {/* Mic-active badge — visible only when stream is live */}
      <MicIndicator micState={mic.state} />
    </>
  );
}

// Re-export ping-pong utilities for use by simulation sub-ACs
export { getReadTarget };
