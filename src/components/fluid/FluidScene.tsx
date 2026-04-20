"use client";

import { useRef, useState, useCallback, useEffect, forwardRef, useImperativeHandle } from "react";
import { FluidCanvas, FluidCanvasHandle } from "./FluidCanvas";
import { MicIndicator } from "@/components/ui/MicIndicator";
import { MobileHUD } from "./MobileHUD";
import { RocketOverlay } from "./RocketOverlay";
import { WarpCanvas, WarpCanvasHandle } from "./WarpCanvas";
import { LandmarkBlob } from "./LandmarkBlob";
import { RadarOverlay } from "./RadarOverlay";
import { OverlayGLCanvas, OverlayGLCanvasHandle } from "./OverlayGLCanvas";
import { VirtualJoystick } from "./VirtualJoystick";
import {
  setJoystickInput,
  clearJoystickInput,
  rocketState,
  DENSITY_SAMPLE_INTERVAL,
  getThrusterInjectionUV,
  getRocketBoundingSamples,
  BOUNDING_SAMPLE_COUNT,
  pressureSamples,
} from "./rocketStore";
import { physicsConstants, togglePhysicsPanel } from "@/lib/physicsStore";
import { PhysicsPanel } from "./PhysicsPanel";
import { useMicrophone } from "@/hooks/useMicrophone";
import {
  notifyPaletteChange,
  getPaletteIndex,
  subscribePalette,
  PALETTE_COUNT,
  PALETTE_ACCENTS,
} from "@/lib/paletteStore";
import type { PaletteIndex } from "@/lib/paletteStore";
import {
  notifyDriftSpeedChange,
  getDriftSpeedIndex,
  DRIFT_SPEED_COUNT,
  DRIFT_SPEED_MULTIPLIERS,
  type DriftSpeedIndex,
} from "@/lib/driftSpeedStore";
import {
  VERT_SRC,
  ADVECT_VELOCITY_FRAG,
  MACRO_DRIFT_FRAG,
  ADD_FORCES_FRAG,
  BODY_FORCE_FRAG,
  ANCHOR_SITES_FRAG,
  VORTICITY_FRAG,
  CONFINEMENT_FRAG,
  DIFFUSE_VELOCITY_FRAG,
  DIVERGENCE_FRAG,
  PRESSURE_FRAG,
  GRAD_SUBTRACT_FRAG,
  ADVECT_DYE_FRAG,
  DYE_INJECT_FRAG,
  DYE_BAND_INJECT_FRAG,
  VEL_DAMP_FRAG,
  VEL_RADIAL_INJECT_FRAG,
  VEL_RADIAL_SUCK_FRAG,
  DISPLAY_FRAG,
} from "./shaders";
import {
  createFluidState,
  destroyFluidState,
  getReadTarget,
  getWriteTarget,
  swapPingPong,
  getSimResolution,
  type FluidState as FluidGPUState,
} from "./fluidPingPong";
import { sectorPaletteFromCoords } from "@/lib/sectorPalette";
import { HOME_SECTOR, sectorSeed, contentSectorKey } from "@/lib/sectorSeed";
import type { ContentSectorKey } from "@/lib/sectorSeed";
import {
  notifySectorAccentChange,
  notifyGlobalPaletteAccent,
  getSectorAccent,
  subscribeSectorAccent,
} from "@/lib/sectorAccentStore";
import {
  subscribeWarpSectorAdvance,
  subscribeWarpStart,
  subscribeWarpComplete,
  getActiveWarpContext,
  warpTraversalVector,
  getCurrentWarpPhase,
  getWarpPhaseProgress,
  isWarpActive,
  type WarpSectorContext,
} from "@/lib/warpGridNav";
import { WarpPhase, WARP_PEAK_INTENSITY } from "@/lib/warpPhase";
import { warpAnimator } from "@/lib/warpAnimator";
import { freezeGameLoop, unfreezeGameLoop, isGameFrozen } from "@/lib/gameLoopStore";
import { getSectorInfo } from "@/lib/sectorData";
import { FLUID_PARAM_RANGES } from "@/lib/fluidParams";
import { easeInOut, lerp } from "@/lib/easing";
import {
  createWormholeRenderer,
  type WormholeRenderer,
} from "@/lib/wormholeRenderer";
import { SectorLabel } from "./SectorLabel";
import { DockOverlay } from "./DockOverlay";
import type { DockPhase } from "./DockOverlay";
import { WarpEntryDistortion } from "./WarpEntryDistortion";
import { WarpExitMaterialize } from "./WarpExitMaterialize";
import {
  RADIAL_BLUR_FRAG_SRC,
  CHROMATIC_ABERRATION_FRAG_SRC,
  createPostProcessTarget,
  createPostProcessCompositeProgram,
  createPostProcessQuad,
  resizePostProcessTarget,
  renderPostProcessToFbo,
  renderPostProcessComposite,
  destroyPostProcessTarget,
  destroyPostProcessCompositeProgram,
  destroyPostProcessQuad,
  type PostProcessTarget,
  type PostProcessCompositeProgram,
  type PostProcessQuad,
} from "./postProcess";
import {
  buildDissolveProgram,
  type DissolveProgramHandle,
  buildFluidDissolveProgram,
  type FluidDissolveProgramHandle,
} from "./overlayShaders";
import { subscribeDockReady, suppressDockReady } from "@/lib/proximityStore";
import dynamic from "next/dynamic";
import { AboutText } from "@/components/content/AboutText";
import { ContactList } from "@/components/content/ContactList";

// Dynamically import BlobDockScene to keep Three.js out of the main FluidScene chunk.
const BlobDockScene = dynamic(
  () => import("@/components/blob/BlobDockScene").then((m) => ({ default: m.BlobDockScene })),
  { ssr: false }
);

// ─── WebGL utilities ──────────────────────────────────────────────────────────

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error(
      `[FluidSim] Shader compile error (${
        type === gl.VERTEX_SHADER ? "vert" : "frag"
      }):\n`,
      gl.getShaderInfoLog(shader)
    );
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string,
  name?: string
): WebGLProgram | null {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vert || !frag) {
    if (name) console.error(`[FluidSim] Shader compile failed: ${name}`);
    return null;
  }

  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);

  gl.deleteShader(vert);
  gl.deleteShader(frag);

  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.error("[FluidSim] Program link error:\n", gl.getProgramInfoLog(prog));
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function createQuad(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram
): WebGLVertexArrayObject | null {
  const vao = gl.createVertexArray();
  if (!vao) return null;
  gl.bindVertexArray(vao);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW
  );

  const loc = gl.getAttribLocation(prog, "a_position");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return vao;
}

// ─── Simulation constants ──────────────────────────────────────────────────────

/**
 * Duration of the dissolve overlay animation (dock/undock).
 * Matches the DockOverlay CSS opacity transition (650 ms) so both layers
 * complete simultaneously — the WebGL wave front and the CSS veil arrive
 * at their final states in lockstep.
 */
const DISSOLVE_DURATION_MS = 650;

/** Detect mobile once at module load for iteration count tuning. */
const IS_MOBILE_DEVICE =
  typeof window !== "undefined" &&
  (window.innerWidth <= 768 ||
    (typeof navigator !== "undefined" && navigator.maxTouchPoints > 1));

const PRESSURE_ITERATIONS = IS_MOBILE_DEVICE ? 15 : 30;

// ─── Sub-AC 2b-iii-C: NaN / blow-up detection and recovery ───────────────────
//
// At edge-case speed settings (min 0.25× or max 4×) the explicit Euler
// confinement step is the primary instability risk.  Two complementary
// mechanisms work together to prevent and recover from numerical blow-up:
//
//   1. GPU-side (GLSL):
//      CONFINEMENT_FRAG, ADVECT_VELOCITY_FRAG and GRAD_SUBTRACT_FRAG each
//      contain isnan()/isinf() guards and a 50 grid-cell/step magnitude clamp.
//      These fire per-fragment and stop NaN propagation at the source texel.
//
//   2. CPU-side (this file):
//      Every NAN_CHECK_INTERVAL frames, readPixels samples 4 pixels from the
//      velocity texture FBO.  If any value is NaN, Inf, or exceeds
//      VEL_BLOW_UP_THRESHOLD the full velocity field is zeroed by clearing both
//      ping-pong FBOs.  This is a last-resort recovery — the GPU guards should
//      normally prevent the state ever reaching this check.
//
// Why both?
//   - GPU guards are cheap (per-fragment, no sync) but limited to the shaders
//     that include them.  A NaN could theoretically enter via a shader without
//     a guard (e.g. body-force shader with extreme mic amplitude).
//   - CPU readPixels is expensive (GPU sync) but is only called every 60 frames
//     and samples just 4 texels (16 floats) — negligible bandwidth.

/** How many frames between CPU-side NaN checks. 60 ≈ 1 s at 60 fps. */
const NAN_CHECK_INTERVAL = 60;

/**
 * Velocity magnitude threshold for CPU-side blow-up detection.
 * Equilibrium velocity at 4× speed ≈ 1.76 grid-cells/step.
 * Any component > 200 indicates numerical blow-up, not ordinary fast flow.
 */
const VEL_BLOW_UP_THRESHOLD = 200.0;

/**
 * Timestep scalar (simulation time units / frame).
 * Sub-AC 3a: DT=1.0 gives visible fluid drift at ~0.001 UV/frame.
 * Previous DT=0.016 was essentially frozen (0.00003 UV/frame).
 */
const DT = 1.0;

// ─── Sub-AC 2b-iii-A: Safe Timestep Bounds for Aesthetic Mode 1 ──────────────
//
// Aesthetic mode 1 = Jupiter-storm / horizontal banding regime.
//
// UPPER BOUND — vorticity confinement (explicit Euler) stability:
//   Confinement shader applies: vel += ε · ω · (N.y, -N.x) · dt
//   At peak shear-layer vorticity |ω|_peak ≈ 1.5 (band boundaries, ε=0.38),
//   the velocity increment per step is: |f| = ε · |ω|_peak · dt = 0.57 · dt.
//   For the velocity field to remain bounded, |f| must stay < 1 grid-cell/step:
//     dt < 1 / (CONFINEMENT_EPSILON · |ω|_peak) = 1 / (0.38 · 1.5) ≈ 1.754.
//   Safety margin 0.80 applied:
//     DT_MAX_FACTOR = 0.80 / 1.5   (margin × inverse peak-|ω| estimate)
//     DT_MAX = DT_MAX_FACTOR / CONFINEMENT_EPSILON ≈ 1.40 at ε=0.38.
//
//   Background: semi-Lagrangian advection and implicit Jacobi pressure/viscosity
//   solvers are unconditionally stable for any dt > 0; only the explicit confinement
//   force introduces a practical upper bound. Viscosity diffusion Jacobi has
//   α = 1/(ν·dt) > 0 for any finite dt — no lower bound from viscosity.
//
// LOWER BOUND — grid-resolution floor:
//   Minimum dt such that a unit-velocity fluid parcel moves ≥ DT_MIN_GRID_FACTOR
//   grid cells per step.  Below DT_MIN, body forces and anchor site impulses
//   produce sub-texel displacements invisible at the simulation resolution.
//   Computed per-frame: DT_MIN_GRID_FACTOR / max(simW, simH).
//   An absolute floor DT_MIN_ABS = 0.05 prevents effectively-frozen simulation
//   at any grid size (even 192×192 mobile: 2/192 ≈ 0.010 < 0.05).

/** Numerator for DT_MAX: 0.80 safety margin ÷ |ω|_peak=1.5. */
const DT_MAX_FACTOR = 0.80 / 1.5;

/** Grid-cells of displacement at unit velocity that define DT_MIN per frame. */
const DT_MIN_GRID_FACTOR = 2.0;

/** Absolute DT lower bound — prevents sub-texel freeze at any grid resolution. */
const DT_MIN_ABS = 0.05;

// ─── Sub-AC 2b-iii-B: Safe Timestep Bounds for Aesthetic Mode 2 ──────────────
//
// Aesthetic mode 2 = Lava-lamp / buoyancy-driven blob regime.
//   Parameters: ε=0.18 (confinement), ν=2.5e-4 (viscosity), buoyancy=1.2.
//
// TWO EXPLICIT FORCES must be analysed for upper-bound stability:
//
// (A) VORTICITY CONFINEMENT (explicit Euler):
//   Confinement: vel += ε · ω · (N.y, -N.x) · dt
//   Peak shear vorticity in lava-lamp regime ≈ 1.5 (same estimate as mode 1;
//   blob-boundary shear is comparable to band-boundary shear).
//   dt_max_conf = 0.80 / (ε · |ω|_peak) = 0.80 / (0.18 · 1.5) = 2.963.
//
// (B) BUOYANCY FORCE (explicit Euler):
//   Buoyancy applies a vertical body force each frame:
//     vel.y += buoyancy · (warmDye - coolDye) · dt
//   Maximum dye differential: Δρ_max ≈ 1.0 (fully saturated dye channels).
//   Velocity increment magnitude: |f_buoy| = buoyancy · Δρ_max · dt = 1.2 · dt.
//   For stability |f_buoy| < 1 grid-cell/step:
//     dt < 1 / buoyancy = 1 / 1.2 ≈ 0.833.
//   Safety margin 0.80 applied:
//     dt_max_buoy = 0.80 / buoyancy = 0.80 / 1.2 ≈ 0.667.
//
// The tighter bound governs: min(2.963, 0.667) = 0.667.
// This is BELOW DT=1.0 — mode 2 requires a stricter clamp than mode 1.
//
// LOWER BOUND — same grid-resolution floor as mode 1:
//   DT_MIN_GRID_FACTOR / max(simW, simH), floored at DT_MIN_ABS=0.05.
//
// VISCOSITY JACOBI STABILITY (implicit solver):
//   α = 1/(ν·dt) = 1/(2.5e-4 · 0.667) = 5998 >> 4 → unconditionally convergent.
//   Jacobi diffusion remains stable at any dt > 0; no upper bound from viscosity.

/**
 * Vorticity confinement strength for aesthetic mode 2 (lava-lamp regime).
 * ε=0.18 → gentle blob rotation; weaker than Jupiter mode 1 (ε=0.38).
 */
const M2_CONFINEMENT_EPSILON = 0.18;

/**
 * Buoyancy force coefficient for aesthetic mode 2 (lava-lamp regime).
 * 1.2 → warm dye rises, cool dye sinks at ≈1.2 grid-cells/step per dye unit.
 */
const M2_BUOYANCY = 1.2;

/**
 * Upper bound for dt under mode 2 buoyancy force stability constraint.
 *
 * Derived: safety_margin / max_buoyancy_force_magnitude
 *   = 0.80 / (M2_BUOYANCY · Δρ_max)
 *   = 0.80 / (1.2 · 1.0)
 *   ≈ 0.667
 *
 * This is the tighter of the two mode-2 upper bounds (confinement gives 2.963).
 * Enforced in renderFrame to prevent buoyancy-driven velocity blow-up.
 */
const M2_DT_MAX_BUOYANCY = 0.80 / M2_BUOYANCY; // ≈ 0.667

/**
 * Upper bound for dt under mode 2 confinement force stability constraint.
 *
 * Derived: DT_MAX_FACTOR / M2_CONFINEMENT_EPSILON
 *   = (0.80/1.5) / 0.18
 *   ≈ 2.963
 *
 * Looser than the buoyancy bound; not the limiting constraint for mode 2.
 * Documented here for completeness and to mirror the mode-1 pattern.
 */
const M2_DT_MAX_CONFINEMENT = DT_MAX_FACTOR / M2_CONFINEMENT_EPSILON; // ≈ 2.963

/**
 * Effective dt upper bound for aesthetic mode 2 — the minimum of the two
 * explicit-force stability bounds (buoyancy dominates over confinement).
 *
 *   M2_DT_MAX = min(M2_DT_MAX_BUOYANCY, M2_DT_MAX_CONFINEMENT)
 *             = min(0.667, 2.963)
 *             = 0.667
 *
 * Applied in renderFrame when AESTHETIC_MODE === 2.
 */
const M2_DT_MAX = Math.min(M2_DT_MAX_BUOYANCY, M2_DT_MAX_CONFINEMENT); // ≈ 0.667

/**
 * Active aesthetic mode index.
 *
 *   1 = Jupiter-storm / horizontal banding (current default)
 *       dt_max ≈ 1.40  (confinement-limited, ε=0.38)
 *   2 = Lava-lamp / buoyancy-driven blobs
 *       dt_max ≈ 0.667 (buoyancy-limited, β=1.2)
 *
 * Changing this constant switches the timestep clamp applied in renderFrame.
 * When mode 2 shader parameters (buoyancy, reduced ε) are activated, set to 2.
 */
// eslint-disable-next-line @typescript-eslint/no-inferrable-types
const AESTHETIC_MODE: number = 1; // 1 = default; 2 = lava-lamp/buoyancy mode

/**
 * Velocity dissipation — Jupiter-band momentum retention.
 *
 * Sub-AC 2b-ii: 0.9975 → ~86% momentum after 1 s at 60 fps.
 * Increased from 0.997 so zonal jets coast horizontally across full screen
 * without stalling mid-band. Jupiter's atmospheric winds persist for years;
 * longer momentum retention creates the characteristic steady banding look.
 *
 * At 60 fps: 0.9975^60 ≈ 0.861 → 74% after 2 s → 64% after 3 s.
 * Equilibrium velocity = BODY_FORCE_SCALE / (1 - 0.9975) = 0.0011 / 0.0025 = 0.44 cells/step.
 */
const VEL_DISSIPATION = 0.9975;

/**
 * Dye dissipation — lava-lamp blob visibility persistence.
 *
 * Sub-AC 2b-i: 0.9995 → 81% dye remaining after 7 s at 60 fps.
 * Increased from 0.9992 (72%) so rising blobs stay brightly visible
 * throughout their full ascent/descent cycle rather than fading mid-rise.
 *
 * At 60 fps: 0.9995^420 ≈ 0.81 → blob colour persists ~10 s at half-brightness.
 */
const DYE_DISSIPATION = 0.9995;

/**
 * Vorticity confinement strength (ε).
 *
 * Sub-AC 2b-ii: 0.38 — increased from 0.18 for Jupiter-storm vortex retention.
 *
 * Physical effect: confinement amplifies curl in the velocity field, counteracting
 * numerical dissipation that erodes vortex structures each frame.
 * At ε=0.38, shear-layer vortices at band boundaries are actively maintained —
 * analogous to Jupiter's long-lived cyclonic/anticyclonic ovals that persist for
 * months between the stable zonal jets.
 *
 * The horizontal banding (from near-zonal Mode 0 and strong ANCHOR_FORCES) naturally
 * limits confinement amplification to band-scale features rather than grid noise,
 * because large-scale shear dominates the curl field at this ε value.
 *
 * Calibration rationale (Jupiter-storm regime):
 *   ε < 0.10 : vortices decay too fast — fluid becomes laminar, bands slide past
 *   ε = 0.18 : gentle blob rotation — lava-lamp regime (previous value)
 *   ε = 0.38 : stable band-boundary vortices; GRS-scale eddies retained ← TARGET
 *   ε = 0.55 : aggressive; may cause vortex–vortex merging and instability
 */
const CONFINEMENT_EPSILON = 0.38;

/**
 * Body force amplitude. Equilibrium velocity = SCALE / (1 - VEL_DISSIPATION).
 * Sub-AC 2b-ii: 0.0011 / 0.0025 = 0.44 grid-cells/step — strong horizontal band forcing.
 * Increased from 0.0008 to produce clearly differentiated shear layers between latitude bands.
 * The near-zonal Mode 0 stream function ensures this force creates horizontal band structure
 * rather than isotropic turbulence.
 */
const BODY_FORCE_SCALE = 0.0011;

/** Spatial frequency of stream-function body force. 2π = one full wave per UV unit. */
const BODY_FORCE_FREQ = 6.2832;

/**
 * Velocity magnitude clamp passed to the advection and vorticity-confinement
 * shaders as the `u_velMax` uniform.
 *
 * Replaces the former compile-time constant `VEL_MAX = 50.0` baked into the
 * GLSL source.  Keeping it as a CPU-side constant allows per-sector turbulence
 * params to adjust the ceiling without recompiling shader programs.
 *
 * 50.0 grid-cells/step is far above the realistic equilibrium speed (~1.76 at
 * 4× drift multiplier) but provides a reliable NaN propagation firewall at
 * extreme dt × ε × |ω| combinations.
 */
const VEL_MAX_GPU = 50.0;

/**
 * Noise curl spatial scale for the body-force turbulence shader.
 *
 * Passed as `u_noiseSpatialScale` to BODY_FORCE_FRAG each frame.
 * Replaces the former compile-time constant NOISE_SPATIAL_SCALE = 4.5.
 * One noise cell ≈ 1/4.5 ≈ 0.22 UV wide — secondary cloud-band eddies.
 */
const NOISE_SPATIAL_SCALE = 4.5;

/**
 * Noise temporal drift rate for the body-force turbulence shader.
 *
 * Passed as `u_noiseTimeScale` to BODY_FORCE_FRAG each frame.
 * Replaces the former compile-time constant NOISE_TIME_SCALE = 0.07.
 * The noise field drifts ~1 full feature width in ~14 s at this rate.
 */
const NOISE_TIME_SCALE = 0.07;

/**
 * Sub-AC 7c-iii-c: Duration (ms) for smooth fluid-parameter tweens.
 *
 * When a sector-entry event delivers new viscosity / turbulence targets,
 * the live values interpolate from their current position to the target
 * over this fixed wall-clock window.  Mid-transition re-triggers cancel
 * and restart from the current interpolated value, so rapid sector hops
 * never produce discontinuities or value overshoots.
 *
 * 600 ms is long enough to feel like a deliberate transition rather than
 * a snap, yet short enough that parameter drift does not outlast the
 * hyperspace warp visual (~400–800 ms).
 */
const FLUID_PARAM_TWEEN_MS = 600;

// ─── Sub-AC 2a: Macro Drift Parameters ───────────────────────────────────────
//
// Macro drift injects slow, large-scale sweeping flow each frame.
// Equilibrium peak speed = MACRO_DRIFT_SCALE / (1 − VEL_DISSIPATION)
//                        = 0.00025 / 0.005 = 0.05 grid-cells/step.
// This is ~30% of body force equilibrium (0.16) — visible sweeping that
// complements rather than overwhelms the smaller-scale body forces.
//
// On mobile the scale is reduced slightly to stay within the coarser grid.

/**
 * Amplitude multiplier for macro drift force.
 * Scales all three drift components (zonal, meridional, global rotation).
 */
const MACRO_DRIFT_SCALE = IS_MOBILE_DEVICE ? 0.00018 : 0.00025;

// ─── Sub-AC 2b-i / 3.2: Viscous Diffusion Parameters ────────────────────────
//
// Solves (I − ν·dt·∇²) u_new = u_old via Jacobi relaxation.
//
// Sub-AC 2b-i lava-lamp calibration:
//   ν = 2.5e-4 → α = 1/(ν·dt) = 4000.  Still very large (α >> 4), so the
//   Jacobi iterate barely deviates from the source — large-scale blobs are
//   preserved intact.  The slight increase from 1e-4 provides just enough
//   sub-grid damping to prevent micro-turbulence at blob boundaries, which
//   was the main source of premature breakup at ν = 1e-4.
//
//   Physical analogy: lava-lamp wax is slightly viscous relative to the
//   carrier fluid.  ν ≈ 2.5e-4 is closer to that wax-in-oil regime than
//   the previous near-zero value.
//
// Set VISCOSITY = 0 to disable diffusion entirely (inviscid, no GPU cost).

/**
 * Kinematic viscosity ν for velocity diffusion.
 *
 * Sub-AC 2b-ii: 8e-5 — gas-giant inviscid regime (down from lava-lamp 2.5e-4).
 * Jupiter's atmosphere has extremely low viscosity; adjacent bands slide past each
 * other with sharp, long-lived velocity gradients. Higher viscosity diffused these
 * sharp shear layers into the sluggish blob boundaries needed for lava-lamp, but
 * that conflicts with the Jupiter banding target where sharpness is the key feature.
 *
 * At ν = 8e-5: α = 1/(8e-5·1.0) = 12500 >> 4 → diffusion solver converges in 2–3
 * iterations. Diffusion effect is nearly imperceptible — it only removes sub-pixel
 * grid-scale noise (aliasing) without damping the large-scale shear structures.
 *
 *   0      = inviscid; skip entirely (best performance, no diffusion stage)
 *   8e-5   = gas-giant; shear layers stay sharp ← TARGET (Jupiter banding)
 *   2.5e-4 = lava-lamp; damps micro-turbulence (previous value)
 *   1e-3   = moderately viscous; visible diffusion of sharp gradients
 */
const VISCOSITY = 8e-5;

/**
 * Number of Jacobi iterations for the viscous diffusion solver (Sub-AC 3.2).
 *
 * At VISCOSITY = 2.5e-4: α = 4000 >> 4 → convergence is still extremely fast.
 * Even 5 iterations gives < 0.1% residual error at this low viscosity.
 * 20 gives near-exact solution with negligible extra cost.
 *
 * For mobile performance, reduce to 10.
 */
const DIFFUSION_ITERATIONS = IS_MOBILE_DEVICE ? 10 : 20;

// ─── Sub-AC 2b-iii-A: Forcing Injection Sites ────────────────────────────────
//
// 6 screen-region anchor points representing atmospheric/planetary zones.
// Each anchor is a persistent Gaussian velocity impulse source that creates
// localised stirring in a specific region of the simulation domain.
//
// Zone layout (UV coordinates, origin bottom-left):
//   0. North polar cap       y≈0.88  westward    — polar vortex
//   1. North temperate jet   y≈0.73  eastward    — jet stream
//   2. North subtropical     y≈0.61  westward    — Hadley cell return flow
//   3. Equatorial zone       y≈0.50  eastward    — equatorial superrotation
//   4. South subtropical     y≈0.37  westward    — mirrors zone 2
//   5. South temperate/polar y≈0.15  eastward    — south polar jet
//
// x-positions are staggered to break bilateral symmetry and seed vortex asymmetry.
// Force magnitudes: equatorial zone ~1.5×, polar zones ~0.6×, others ~1×.
// Force direction includes a small meridional (y) component to seed lateral mixing.

/** UV centres of the 6 injection sites. Flat [x0,y0, x1,y1, ...] for gl.uniform2fv. */
/** Randomised anchor positions — unique layout every page load. */
const ANCHOR_POSITIONS: Float32Array = (() => {
  // 6 latitude bands (north→south); x is fully random in [0.08, 0.92]
  const baseY = [0.88, 0.73, 0.61, 0.50, 0.37, 0.15];
  const out: number[] = [];
  for (let i = 0; i < 6; i++) {
    const x = 0.08 + Math.random() * 0.84;
    const y = baseY[i] + (Math.random() - 0.5) * 0.08;
    out.push(x, y);
  }
  return new Float32Array(out);
})();

/**
 * Force vectors for the 6 injection sites.
 * Units: grid-cells / step at the Gaussian centre (before u_anchorScale).
 *
 * Sub-AC 2b-ii: Forces are now strongly zonal (east-west), with meridional
 * components reduced to ≤3% of zonal magnitude. This produces clean horizontal
 * shear layers between adjacent bands — the Jupiter banding signature.
 *
 * Meridional components are kept non-zero (rather than exactly zero) to seed
 * Kelvin-Helmholtz roll-up at band boundaries, which forms the stable vortices.
 * A purely zonal field cannot spontaneously create vortices; the tiny meridional
 * perturbation allows shear instability to develop into persistent eddies.
 *
 * Flat [fx0,fy0, fx1,fy1, ...] for gl.uniform2fv.
 */
/** Randomised anchor forces — alternating east/west with varied magnitudes per load. */
const ANCHOR_FORCES: Float32Array = (() => {
  const out: number[] = [];
  for (let i = 0; i < 6; i++) {
    // Alternate base direction then randomly flip ~40% of sites
    const baseDir = i % 2 === 0 ? -1 : 1;
    const dir = Math.random() < 0.4 ? -baseDir : baseDir;
    const mag = 0.65 + Math.random() * 1.20;   // [0.65, 1.85]
    const meridional = (Math.random() - 0.5) * 0.08;
    out.push(dir * mag, meridional);
  }
  return new Float32Array(out);
})();

/**
 * Gaussian radius of each injection site in UV units.
 * 0.13 ≈ 1/8 of screen width — creates broad "band" coverage.
 * Large enough that adjacent sites partially overlap, blending into smooth bands.
 */
const ANCHOR_RADIUS = 0.13;

/**
 * Global scale for anchor site impulses (multiplies all ANCHOR_FORCES).
 *
 * Sub-AC 2b-ii: 0.00048 (up from 0.00035) — stronger zonal jets create clear
 * shear layers between latitude bands. The near-zero meridional components ensure
 * this additional force stays horizontal rather than driving vertical convection.
 *
 * Equilibrium contribution at equatorial site (force_mag = 1.65):
 *   = 0.00048 × 1.65 / 0.0025 = 0.317 grid-cells/step peak at site centre.
 * Combined with body force equilibrium (0.44), total zonal speed ≈ 0.75 cells/step
 * at equatorial band — produces visible east-west streaming motion.
 */
const ANCHOR_SCALE = 0.00048;

// ─── Sub-AC 3b: Dye Injection Parameters ─────────────────────────────────────
//
// Design target: soft, dense cloud-like blobs rather than thin transparent streaks.
//
// Auto-injection (band dye):
//   Injects dye at 6 anchor-site positions each frame.
//   Large radius (0.10 UV) → each blob covers ~10% of domain (atmospheric band).
//   Moderate strength (0.45) → dense core but allows mixing between adjacent bands.
//   Continuous injection replenishes dye advected away by the velocity field.
//
// User-pointer injection:
//   Radius 0.065 UV → leaves a thick visible trail when dragging (food-colouring feel).
//   Strength 0.78 → near-saturated core instantly visible on first touch.
//
// Relationship: large radius + moderate strength = blob; small radius + high strength = streak.
// These values deliberately sit in "blob" territory for both auto and user injection.

/**
 * Gaussian radius for auto-band dye injection (UV units).
 * 0.10 = each site injects a blob covering ~10% of domain width — atmosphere-band scale.
 */
const AUTO_DYE_RADIUS = 0.10;

/**
 * Blend weight at centre for auto-band injection.
 * 0.45 → moderate density; adjacent warm/cool bands naturally mix at overlapping edges.
 * Equilibrium dye level at site centre ≈ 0.45 / (0.45 + 0.0008) ≈ 0.998 → near-saturated.
 */
const AUTO_DYE_STRENGTH = 0.45;

/**
 * Gaussian radius for user pointer dye injection (UV units).
 * 0.065 → leaves a bold, clearly visible thick stroke when dragging.
 */
const USER_DYE_RADIUS = 0.065;

/**
 * Blend weight at centre for user pointer injection.
 * 0.78 → strongly saturated core; colour immediately visible on first touch.
 */
const USER_DYE_STRENGTH = 0.78;

// ─── Sub-AC 6a: Permanent fluid injection ────────────────────────────────────
//
// When left-click is held (even without movement), continuously inject a small
// upward velocity impulse at the cursor position — no cap on amount.
//
// Physical analogy: a dye injector nozzle pressed against a glass of glycerin
// and slowly releasing fluid upward.  The user sees a fountain/rising jet from
// wherever they click-hold, with no throttle on how long it can flow.
//
// Implementation:
//   The existing Stage 3 force already handles drag-velocity injection via the
//   pointer delta (ptr.dx, ptr.dy).  We ADD a constant upward component on top
//   so the force is never zero while the button is held.
//
//   STATIC_INJECT_FORCE is chosen ~0.07 UV/step — visible fountain that does
//   not overwhelm the drag-velocity signal when the user is also dragging.
//   At 60 fps this adds 0.07 / (1 − VEL_DISSIPATION) ≈ 14 grid-cells/step
//   equilibrium velocity at the injection point — a clear, smooth rising jet.

/** Constant upward velocity impulse per frame while left button is held. */
const STATIC_INJECT_FORCE = 0.07;

/**
 * Gaussian radius for the radial velocity injection burst (Sub-AC 6c-i).
 * 0.035 UV ≈ half the user dye radius (0.065) — spreads velocity slightly wider
 * than the dye blob but stays localised to the injection region.
 * At 2× this radius (~0.07 UV) the radial contribution drops to <4% of peak.
 */
const RADIAL_INJECT_RADIUS = 0.035;

/**
 * Gaussian radius for the radial velocity suction burst (Sub-AC 6c-ii).
 * 0.08 UV matches the erase brush radius — suction field covers the same
 * spatial extent as the velocity damping and dye erase, so fluid is pulled
 * inward from across the entire removal region rather than just the core.
 * At 2× this radius (~0.16 UV) the inward contribution drops to <4% of peak.
 */
const RADIAL_SUCK_RADIUS = 0.08;

/**
 * Peak inward velocity magnitude for the suction burst (Sub-AC 6c-ii).
 * 0.05 UV/step — visible convergence that draws nearby fluid toward the
 * removal point without overwhelming the body-force equilibrium (~0.44 cells/step).
 * Kept smaller than STATIC_INJECT_FORCE (0.07) so suction is a gentle pull
 * rather than a violent vortex, matching the physical feel of a slow drain.
 */
const STATIC_SUCK_FORCE = 0.05;

/**
 * Dye colors for the 6 anchor injection sites.
 * Chosen to hit specific palette output ranges via luma = dot(rgb, vec3(0.299, 0.587, 0.114)):
 *
 *   Warm zone color [0.75, 0.65, 0.30]:  luma ≈ 0.610 → Jovian ochre → cream range
 *   Cool belt color [0.22, 0.08, 0.05]:  luma ≈ 0.116 → Jovian deep mahogany range
 *   GRS storm color [0.75, 0.38, 0.10]:  luma ≈ 0.458 → Jovian warm amber range
 *
 * Flat [r0,g0,b0, r1,g1,b1, ...] for gl.uniform3fv.
 */
const ANCHOR_DYE_COLORS = new Float32Array([
  0.22, 0.08, 0.05,   // 0 — north polar cap:       cool belt (deep mahogany)
  0.75, 0.65, 0.30,   // 1 — north temperate jet:   warm zone (cream-ochre)
  0.22, 0.08, 0.05,   // 2 — north subtropical:     cool belt (deep mahogany)
  0.75, 0.38, 0.10,   // 3 — equatorial GRS zone:   warm storm (amber-ochre)
  0.22, 0.08, 0.05,   // 4 — south subtropical:     cool belt (deep mahogany)
  0.75, 0.65, 0.30,   // 5 — south temperate/polar: warm zone (cream-ochre)
]);

/**
 * Dye color injected at the user's pointer (palette-0 accent warm amber).
 * Matches the GRS storm color for visual consistency with the Jovian theme.
 * At ~1.0 UV radius from center, it fades to transparent — creates a visible brush.
 */
const USER_DYE_COLOR: [number, number, number] = [0.90, 0.55, 0.14];

// ─── Sub-AC 2b-iii-B: Per-site amplitude/frequency calibration ────────────────
//
// Each injection site oscillates independently at a different rate, matching the
// differential rotation observed in Jupiter's atmospheric belt system:
//   • Equatorial zones rotate ~6% faster than mid-latitudes (superrotation)
//   • Polar regions rotate slowest (viscous coupling to interior)
//   • Amplitude asymmetry creates shear layers → Kelvin-Helmholtz roll-up → vortices
//
// The oscillation periods (55–120 s) are chosen so that:
//   • Adjacent sites have incommensurable frequencies (no synchronisation)
//   • One full cycle is short enough to see pulsation, long enough for hypnosis
//   • Phase offsets distribute peaks in time → no "all sites max simultaneously"

/**
 * Per-site amplitude multipliers (relative to ANCHOR_SCALE).
 *
 * Equatorial zone (site 3) is strongest — drives the main shear that creates
 * belt/zone vortices. Polar caps are weakest but still persistent.
 *
 * These multiply the oscillating envelope:
 *   actual_amp = ANCHOR_AMPLITUDES[i] × (0.70 + 0.30 × sin(freq×t + phase))
 *              → range [40%, 100%] of peak, never silent
 */
const ANCHOR_AMPLITUDES = new Float32Array([
  0.65,  // 0 — north polar cap:       stable polar vortex, steady westward flow
  1.10,  // 1 — north temperate jet:   strong eastward jet (N. equatorial belt boundary)
  0.90,  // 2 — north subtropical:     strong return flow creates shear with zone above
  1.70,  // 3 — equatorial zone:       dominant superrotation — drives primary shear layers
  0.90,  // 4 — south subtropical:     mirrors zone 2 — shear south of equatorial band
  0.75,  // 5 — south temperate/polar: slightly weaker; south polar asymmetry
]);

/**
 * Per-site oscillation frequencies (radians/second).
 *
 * Period = 2π / freq.  Equatorial fastest, polar slowest:
 *   site 3 (equatorial): 55 s period — fastest (differential rotation)
 *   site 0 (north polar): 120 s period — slowest (stable vortex)
 *
 * Adjacent site frequency ratios are irrational (non-harmonic) to prevent
 * locking and produce complex quasi-periodic beating patterns.
 */
const _TWO_PI = Math.PI * 2;
const ANCHOR_FREQUENCIES = new Float32Array([
  _TWO_PI / 120.0,  // 0 — north polar:       120 s period (slowest)
  _TWO_PI /  75.0,  // 1 — north temperate:    75 s period
  _TWO_PI /  90.0,  // 2 — north subtropical:  90 s period
  _TWO_PI /  55.0,  // 3 — equatorial:         55 s period (fastest)
  _TWO_PI /  85.0,  // 4 — south subtropical:  85 s period
  _TWO_PI / 100.0,  // 5 — south polar:       100 s period
]);

/**
 * Per-site initial phase offsets (radians).
 *
 * Chosen to distribute amplitude peaks across time so the simulation avoids
 * global surges (all sites at max simultaneously → unphysical momentum spike).
 *
 * Pattern: roughly 2π/6 = π/3 apart, with equatorial (site 3) shifted to
 * π/6 so its peak is offset from the strongest adjacent sites.
 */
const ANCHOR_PHASES = new Float32Array([
  0.00,  // 0 — north polar:       reference (0°)
  1.05,  // 1 — north temperate:   60° (π/3)
  2.09,  // 2 — north subtropical: 120° (2π/3)
  0.52,  // 3 — equatorial:        30° (π/6) — advanced slightly for early peak
  3.14,  // 4 — south subtropical: 180° (π)
  4.19,  // 5 — south polar:       240° (4π/3)
]);

// ─── Simulation programs ──────────────────────────────────────────────────────

/**
 * Pipeline order each frame:
 *  1. advectVel     — semi-Lagrangian velocity advection
 *  1b. macroDrift   — Sub-AC 2a: slow large-scale sweeping flow (zonal + meridional + global)
 *  2. bodyForce     — divergence-free stream-function force (always-on autonomous driver)
 *  3. anchorSites   — Sub-AC 2b-iii-A: 6 localised Gaussian impulse injection sites
 *  4. addForces     — user Gaussian splat (pointer active only)
 *  5. vorticity     — compute curl ω into scratch texture
 *  6. confinement   — apply curl-confinement force into velocity
 *  7. divergence    — compute ∇·u
 *  8. pressure ×30  — Jacobi pressure solve
 *  9. gradSubtract  — project velocity to divergence-free
 * 10. advectDye     — semi-Lagrangian dye advection
 * 11. display       — palette tonemapping + velocity shimmer → screen
 */
interface FluidPrograms {
  advectVel: WebGLProgram;
  /**
   * Sub-AC 2a: Macro drift — slow large-scale sweeping velocity field.
   * Injects divergence-free zonal/meridional/global drift each frame.
   */
  macroDrift: WebGLProgram;
  bodyForce: WebGLProgram;
  anchorSites: WebGLProgram;
  addForces: WebGLProgram;
  vorticity: WebGLProgram;
  confinement: WebGLProgram;
  /** Sub-AC 3.2: Viscous diffusion Jacobi solver for (I−ν·dt·∇²)u=u_old. */
  diffuseVelocity: WebGLProgram;
  divergence: WebGLProgram;
  pressure: WebGLProgram;
  gradSubtract: WebGLProgram;
  advectDye: WebGLProgram;
  /**
   * Sub-AC 3b: Single-point dye injection (user pointer).
   * Injects a Gaussian dye blob at a UV position — large radius for cloud-like blobs.
   */
  dyeInject: WebGLProgram;
  /**
   * Sub-AC 3b: 6-point auto-band dye injection (all anchor sites in one pass).
   * Maintains continuous Jupiter-band colored blobs at atmospheric zone positions.
   */
  dyeBandInject: WebGLProgram;
  /**
   * Sub-AC 6b: Gaussian velocity damping at erase cursor.
   * Called each frame while right-click is held to zero fluid momentum in region.
   */
  velDamp: WebGLProgram;
  /**
   * Sub-AC 6c-i: Outward radial velocity injection at left-click injection point.
   * Applies radial velocity vectors pointing away from the injection center,
   * weighted by a Gaussian falloff and scaled by the injection rate.
   */
  velRadialInject: WebGLProgram;
  /**
   * Sub-AC 6c-ii: Inward radial velocity suction at right-click removal point.
   * Applies radial velocity vectors pointing toward the removal center,
   * weighted by a Gaussian falloff and scaled by the removal rate.
   * Paired with velDamp to create a physically plausible vacuum-sink effect.
   */
  velRadialSuck: WebGLProgram;
  display: WebGLProgram;
}

interface SimState {
  gl: WebGL2RenderingContext;
  programs: FluidPrograms;
  quad: WebGLVertexArrayObject;
  gpu: FluidGPUState;
}

// ─── Double-tap sink constants ────────────────────────────────────────────────

/** How many frames a double-tap vacuum sink persists (~1.5 s at 60 fps). */
const SINK_DURATION_FRAMES = 90;
/** Radius of inward-force ring in UV units (20% of UV space). */
const SINK_RADIUS = 0.20;

// ─── Sub-AC 7a-ii: Short-tap injection constants ──────────────────────────────
//
// A "short tap" is any touch whose duration from touchstart to touchend is
// strictly less than TAP_DURATION_THRESHOLD_MS (200 ms).  On detection the
// render loop injects a burst of dye and outward radial velocity at the mapped
// grid position for TAP_BURST_FRAMES frames (~8 frames ≈ 133 ms at 60 fps).
//
// Why 8 frames?  The burst should be clearly visible but not dominate the
// simulation.  8 × 0.07 (STATIC_INJECT_FORCE) ≈ 0.56 velocity units — enough
// to create a noticeable puff without permanently disrupting the flow field.

/** Maximum touch-hold duration (ms) that is classified as a short tap. */
const TAP_DURATION_THRESHOLD_MS = 200;

/** Number of frames the tap injection burst lasts (~133 ms at 60 fps). */
const TAP_BURST_FRAMES = 8;

// ─── Sub-AC 7b: Long-press erase constants ────────────────────────────────────
//
// A "long press" is a touch that holds for >= LONG_PRESS_DURATION_MS without
// moving more than LONG_PRESS_MOVE_THRESHOLD UV units.  On detection the erase
// cursor (eraseRef) is activated at the held position — identical to the
// right-click erase on desktop.  The timer is cancelled on any movement that
// exceeds the threshold or on any touchend/touchcancel before the timer fires.
//
// 600 ms is the iOS / Android default long-press time for context menus.
// Using the same value means the gesture feels native and predictable.
// 0.035 UV threshold ≈ 3.5% of screen width — filters micro hand tremor
// (~2–3 mm) without requiring the user to be perfectly still.

/** Minimum hold duration (ms) to trigger a long-press erase. */
const LONG_PRESS_DURATION_MS = 600;

/**
 * Maximum finger displacement (UV units) allowed during the hold window.
 * Movements below this are ignored (hand tremor); above it cancels the timer.
 * UV space is [0,1]², so 0.035 ≈ 3.5% of the shorter screen dimension.
 */
const LONG_PRESS_MOVE_THRESHOLD = 0.035;

// ─── Sub-AC 7b-ii-A: Active sector palette (module-level singleton) ──────────
//
// Tracks the sector currently rendered by the fluid simulation.
// Updated by the sector transition system (Sub-AC 7c+) when the rocket crosses
// a grid boundary — the render loop picks up the new coords on the next frame.
//
// Module-level (not React state) so the rAF loop reads the current value on
// every call without closure capture issues or React re-render overhead.

/** Active sector column.  Initialised to HOME_SECTOR[0]. */
let _fluidActiveSectorCol: number = HOME_SECTOR[0];

/** Active sector row.  Initialised to HOME_SECTOR[1]. */
let _fluidActiveSectorRow: number = HOME_SECTOR[1];

/**
 * Update the fluid simulation's active sector for palette rendering.
 *
 * Call this when the rocket crosses a grid boundary.  The display shader
 * will switch to the new sector's procedural palette on the next frame.
 *
 * Coordinates are wrapped modulo the grid size by sectorSeed() internally,
 * so raw (possibly negative / out-of-range) warp coordinates are safe.
 *
 * @param col  Target sector column (will be wrapped to [0, GRID_COLS)).
 * @param row  Target sector row   (will be wrapped to [0, GRID_ROWS)).
 */
export function setFluidActiveSector(col: number, row: number): void {
  _fluidActiveSectorCol = col;
  _fluidActiveSectorRow = row;
}

/**
 * Get the current active sector coordinates.
 * @returns `[col, row]` — the sector currently driving palette rendering.
 */
export function getFluidActiveSector(): readonly [number, number] {
  return [_fluidActiveSectorCol, _fluidActiveSectorRow] as const;
}

// ─── Sub-AC 2b: UV warp displacement field (module-level singleton) ───────────
//
// Module-level mutable state for the UV-displacement warp effect applied inside
// the display fragment shader (Stage 10).  The render loop reads these on every
// rAF tick — no React re-renders or GPU reallocation required.
//
// Animation contract (caller — typically the warp controller in RocketOverlay):
//   1. Set _fluidWarpOrigin to the rocket's normalised UV position.
//   2. Animate _fluidWarpIntensity from 0 → peak → 0 over the warp duration
//      by calling setFluidWarpIntensity() each frame (or via rAF tween).
//   3. When intensity returns to 0 the fast-path branch in the shader is taken
//      and there is no per-fragment cost.

/** UV-space focal point of the displacement field — rocket position at warp. */
let _fluidWarpOriginX: number = 0.5;
let _fluidWarpOriginY: number = 0.5;

/**
 * Peak displacement magnitude — 0 = no warp (fast path), > 0 = active warp.
 * Typical animation envelope: 0 → 0.25 (build) → 0.6 (peak) → 0 (decay).
 */
let _fluidWarpIntensity: number = 0.0;

/**
 * Gaussian falloff width σ in UV space.
 * Controls the spatial extent of the warp cone:
 *   0.1 = tight pinhole   0.35 = medium cone (default)   0.7 = wide field
 */
let _fluidWarpSigma: number = 0.35;

/**
 * Set the UV focal point of the displacement warp field.
 *
 * Call this before starting a warp animation to lock the focal point to the
 * rocket's current screen position.  The value persists between frames so it
 * only needs to be set once per warp event (not every tick).
 *
 * @param x  Normalised horizontal position ∈ [0, 1] (left = 0, right = 1).
 * @param y  Normalised vertical   position ∈ [0, 1] (bottom = 0, top = 1,
 *           WebGL UV convention — flip if your CSS coord system puts 0 at top).
 */
export function setFluidWarpOrigin(x: number, y: number): void {
  _fluidWarpOriginX = x;
  _fluidWarpOriginY = y;
}

/**
 * Set the displacement magnitude for the UV warp effect.
 *
 * Animate this value from 0 → peak → 0 across the sector-crossing duration to
 * produce the hyperspace tunnel-vision distortion of the fluid display layer.
 * The display shader takes a zero-cost fast path when intensity ≤ 1e-5.
 *
 * @param intensity  Peak displacement magnitude.
 *                   0.0        = disabled / no visual effect (default).
 *                   0.1–0.3    = subtle lens distortion.
 *                   0.4–0.8    = strong hyperspace tunnel effect (recommended).
 *                   > 1.0      = extreme — may wrap the entire fluid image.
 */
export function setFluidWarpIntensity(intensity: number): void {
  _fluidWarpIntensity = intensity;
}

/**
 * Set the Gaussian falloff width σ for the warp field.
 *
 * Larger values spread the displacement across a wider area of the screen.
 * Typically set once per warp session; defaults to 0.35.
 *
 * @param sigma  σ in UV space.  0.1 = tight pinhole, 0.35 = medium, 0.7 = wide.
 */
export function setFluidWarpSigma(sigma: number): void {
  _fluidWarpSigma = sigma;
}

/**
 * Read-back — current warp intensity (for animation loops that need the value).
 */
export function getFluidWarpIntensity(): number {
  return _fluidWarpIntensity;
}

// ─── Sub-AC 2c-iii: Wormhole tunnel progress (module-level singleton) ─────────
//
// Normalized progress value t ∈ [0, 1] that scales the wormhole canvas renderer
// (streaking stars + vortex mesh) drawn on the WarpCanvas overlay.
//
//   0.0 = warp idle — renderer is paused, canvas stays clear
//   0.5 = mid-ramp — moderate streak length, vortex spin, overlay opacity
//   1.0 = peak tunnel — maximum visual intensity
//
// Designed to be driven by the three-phase warp sequencer (ENTRY → TUNNEL → EXIT):
//   • ENTRY phase:  progress ramps 0 → 1 as the rocket crosses the boundary
//   • TUNNEL phase: progress held at 1 while sector params cross-fade
//   • EXIT phase:   progress ramps 1 → 0 as the rocket arrives in the new sector
//
// Module-level (not React state) so the rAF render loop reads it each tick
// without closure staleness or re-render overhead.

/** Normalized wormhole visual intensity t ∈ [0, 1]. 0 = idle. */
let _wormholeTunnelProgress: number = 0.0;

/**
 * Update the wormhole canvas renderer's tunnel progress.
 *
 * Call from the warp phase sequencer each rAF tick while a transition is active.
 * Set to 0 when the transition completes to stop rendering and clear the canvas.
 *
 * @param progress  Normalized intensity t ∈ [0, 1].  Values outside this range
 *                  are clamped.  0 = inactive (canvas clear), 1 = peak effect.
 */
export function setWormholeTunnelProgress(progress: number): void {
  _wormholeTunnelProgress = Math.max(0, Math.min(1, progress));
}

/**
 * Read-back — current wormhole tunnel progress (0 = idle, 1 = peak).
 */
export function getWormholeTunnelProgress(): number {
  return _wormholeTunnelProgress;
}

// ─── Runtime simulation controller handle ────────────────────────────────────

/**
 * FluidSceneHandle — imperative API exposed to parent components via ref.
 *
 * All setters update internal mutable refs that the render loop reads on the
 * next rAF tick.  No GPU state (textures, framebuffers, programs) is
 * reallocated or reinitialized — changes take effect seamlessly mid-simulation
 * with no discontinuities, restarts, or frame-visible artifacts.
 *
 * Sub-AC 7c-ii-B:
 *   setViscosity  — updates the kinematic viscosity ν used to compute the
 *                   Jacobi diffusion coefficients α = 1/(ν·dt) and
 *                   rBeta = 1/(4+α) passed to DIFFUSE_VELOCITY_FRAG.
 *   setTurbulence — updates the baseline noiseMix ∈ [0,1] passed as
 *                   u_noiseMix to BODY_FORCE_FRAG (0 = pure sinusoidal
 *                   Jupiter bands, 1 = full noise-curl chaos).
 */
export interface FluidSceneHandle {
  /**
   * Set kinematic viscosity ν for the velocity diffusion stage.
   * @param value  ν ≥ 0.  0 = inviscid (diffusion stage skipped entirely).
   *               Typical range: 0 (inviscid) – 1e-2 (glycerin-like).
   *               Default: 8e-5 (gas-giant / Jupiter regime).
   */
  setViscosity: (value: number) => void;
  /**
   * Set turbulence baseline — the floor noiseMix value passed to the body-force shader.
   * @param value  ∈ [0, 1].  0 = smooth sinusoidal band forcing only.
   *               1 = full noise-curl turbulence dominates.
   *               Default: 0.12 (clean Jupiter bands with organic micro-texture).
   *               Mic input adds on top of this baseline when microphone is active.
   */
  setTurbulence: (value: number) => void;

  // ── Sub-AC 2b: UV warp displacement ──────────────────────────────────────────

  /**
   * Set the UV focal point of the display-layer warp displacement field.
   *
   * Lock this to the rocket's normalised screen position before triggering a
   * warp.  The warp visually "pulls" the fluid toward this point as the
   * displacement intensity ramps up.
   *
   * @param x  Normalised horizontal position ∈ [0, 1] (0 = left, 1 = right).
   * @param y  Normalised vertical   position ∈ [0, 1] (0 = bottom, 1 = top —
   *           WebGL UV origin is bottom-left; flip from CSS if needed).
   */
  setWarpOrigin: (x: number, y: number) => void;

  /**
   * Animate the UV displacement intensity of the warp effect.
   *
   * Drive from 0 → peak → 0 over the sector-crossing transition duration to
   * distort the fluid texture lookup and produce a hyperspace lens effect.
   * The display shader fast-paths when intensity ≤ 1e-5 (zero GPU cost).
   *
   * @param intensity  Displacement magnitude.
   *                   0.0   = no effect (default / idle state).
   *                   0.25  = subtle lens distortion.
   *                   0.5   = strong tunnel effect (recommended peak).
   *                   > 1.0 = extreme — wraps entire fluid image.
   */
  setWarpIntensity: (intensity: number) => void;

  /**
   * Set the Gaussian falloff width for the warp displacement cone.
   *
   * Only needs to be called if you want a tighter or wider cone than the
   * default (σ = 0.35).  Can be set once per warp event before the animation.
   *
   * @param sigma  σ in UV space.  0.1 = pinhole, 0.35 = medium, 0.7 = wide.
   */
  setWarpSigma: (sigma: number) => void;
}

// ─── AC 10: Content placeholder shells ───────────────────────────────────────

/**
 * ContentShell — Minimal placeholder content for each content sector.
 *
 * Per spec: "Content at merge = structural placeholder shells only."
 * Each sector renders its title and a sparse ellipsis indicator.
 * Full content arrives in post-launch iterations.
 */
function AboutContent() {
  return (
    <div style={{ display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", height:"100%", minHeight:"60vh", gap:"2rem" }}>
      <div style={{ width:"clamp(160px,32vmin,280px)", height:"clamp(160px,32vmin,280px)", flexShrink:0 }}>
        <BlobDockScene />
      </div>
      <AboutText />
    </div>
  );
}

function ContactContent() {
  const [accent, setAccent] = useState(() => {
    const a = getSectorAccent();
    return { r: Math.round(a.r * 255), g: Math.round(a.g * 255), b: Math.round(a.b * 255) };
  });

  useEffect(() => {
    return subscribeSectorAccent(({ accent: a }) =>
      setAccent({ r: Math.round(a.r * 255), g: Math.round(a.g * 255), b: Math.round(a.b * 255) })
    );
  }, []);

  return (
    <div style={{ display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", height:"100%", minHeight:"60vh", gap:"1.5rem", padding:"1rem" }}>
      <h1 style={{ fontSize:"0.65rem", fontWeight:600, letterSpacing:"0.4em", textTransform:"uppercase", opacity:0.45, margin:0 }}>
        Contact
      </h1>
      <div style={{ width:"100%", maxWidth:420 }}>
        <ContactList accent={accent} />
      </div>
    </div>
  );
}

function ContentShell({ contentKey }: { contentKey: ContentSectorKey | null }) {
  if (!contentKey) return null;

  if (contentKey === "about") return <AboutContent />;
  if (contentKey === "contact") return <ContactContent />;

  const TITLES: Record<ContentSectorKey, string> = {
    about:   "ABOUT",
    work:    "WORK",
    contact: "CONTACT",
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        height: "100%",
        minHeight: "60vh",
        gap: "2rem",
      }}
    >
      <div style={{ width: "clamp(200px, 40vmin, 360px)", height: "clamp(200px, 40vmin, 360px)", flexShrink: 0 }}>
        <BlobDockScene />
      </div>

      <h1
        style={{
          fontSize: "0.65rem",
          fontWeight: 600,
          letterSpacing: "0.4em",
          textTransform: "uppercase",
          opacity: 0.6,
          margin: 0,
        }}
      >
        {TITLES[contentKey]}
      </h1>

      <p style={{ opacity: 0.3, fontSize: "0.7rem", letterSpacing: "0.15em", margin: 0 }}>
        · · ·
      </p>
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export const FluidScene = forwardRef<FluidSceneHandle, Record<string, never>>(
  function FluidScene(_props, ref) {
  const canvasHandleRef = useRef<FluidCanvasHandle>(null);
  /** Warp canvas handle — imperative access for hyperspace transition drawing. */
  const warpCanvasRef   = useRef<WarpCanvasHandle>(null);
  /** Overlay GL canvas handle — full-screen WebGL overlay for shader effects (warp, dock). */
  const overlayGLRef    = useRef<OverlayGLCanvasHandle>(null);
  /**
   * Sub-AC 2c-iii: Wormhole geometry renderer — draws streaking stars + vortex mesh
   * on the WarpCanvas 2D overlay.  Initialized lazily on first render; persists
   * across frames so particle state is continuous across the tunnel animation.
   *
   * Config is updated per-frame via setConfig() to map _wormholeTunnelProgress → params.
   */
  const wormholeRendererRef = useRef<WormholeRenderer | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  // ── AC 10: Content sector state ───────────────────────────────────────────
  // Tracks which content sector the rocket is currently in (null = home/empty).
  // Updated at the TUNNEL→EXIT boundary via subscribeWarpSectorAdvance.
  const [currentContentKey, setCurrentContentKey] = useState<ContentSectorKey | null>(
    () => contentSectorKey(HOME_SECTOR[0], HOME_SECTOR[1])
  );

  // ── Sub-AC 3c-i: Warp sector context ─────────────────────────────────────
  // Tracks origin/destination sector pair for the active warp transition.
  // Set synchronously at warp-start (IDLE→ENTRY) via subscribeWarpStart.
  // Cleared at warp-complete (EXIT→IDLE).
  // Passed as `sectorContext` prop to WarpEntryDistortion and WarpExitMaterialize
  // so those components have the traversal vector available for direction-dependent
  // visual effects (streak angle, iris offset, palette gradient).
  const [warpSectorContext, setWarpSectorContext] = useState<WarpSectorContext | null>(null);

  // Dock/undock phase for the content overlay.
  // 'idle'     → no overlay (fluid sim visible, rocket flying)
  // 'docking'  → overlay fading in
  // 'docked'   → full-screen content view active
  // 'undocking'→ overlay fading out, rocket re-enters scene
  const [dockPhase, setDockPhase] = useState<DockPhase>("idle");

  // ── Sub-AC 2a-ii: Dissolve shader state ─────────────────────────────────────
  //
  // The dissolve overlay renders a radial wave-front on the OverlayGLCanvas that
  // expands outward from the rocket's dock position during docking, and collapses
  // back during undocking.  Progress is driven by wall-clock ramps so the effect
  // stays locked to the DockOverlay CSS opacity transition (DISSOLVE_DURATION_MS).
  //
  // Resources live in refs (not state) so the rAF loop can read/write them
  // without triggering React re-renders on every frame.

  /** Compiled dissolve shader program for the dock/undock transition. */
  const dissolveProgramRef  = useRef<DissolveProgramHandle | null>(null);
  /** Fullscreen quad VBO used by the dissolve pass (clip-space [-1,1]² strip). */
  const dissolveQuadVboRef  = useRef<WebGLBuffer | null>(null);
  /** Overlay GL context reference, stored for cleanup on unmount. */
  const overlayGLCtxRef     = useRef<WebGL2RenderingContext | WebGLRenderingContext | null>(null);
  /** Current dissolve progress ∈ [0,1] — 0 = clear, 1 = full-screen. */
  const dissolveProgressRef = useRef<number>(0);
  /** Rocket UV position captured at dock-trigger time — wave-front origin. */
  const dissolveOriginRef   = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  /**
   * Active animation ramp — null when idle.
   * The rAF loop advances this each tick and clears it when t ≥ 1.
   */
  const dissolveAnimRef     = useRef<{
    startTime:      number;
    startProgress:  number;
    targetProgress: number;
    durationMs:     number;
  } | null>(null);
  /**
   * Stable ref mirror of dockPhase — used inside callbacks that would otherwise
   * capture a stale closure over the React state value.
   */
  const dockPhaseRef = useRef<DockPhase>("idle");
  dockPhaseRef.current = dockPhase;

  // ── Sub-AC 2a-iii-B: Fluid-dissolve composite pipeline resources ─────────────
  //
  // The composite shader (FLUID_DISSOLVE_FRAG_SRC_300) reads the live fluid
  // simulation dye texture as u_dye and renders an alpha-masked dispersal layer
  // to an offscreen framebuffer sized to the content panel (full viewport).
  //
  // This pass runs in the MAIN FluidCanvas GL context — the only context that
  // has direct access to the fluid simulation's dye texture.  The output FBO is
  // then composited to the screen as Pass 4 with premultiplied-alpha blending,
  // adding organic ink-driven patterns to the dock/undock transition.
  //
  // Resources live in refs (not state) to avoid React re-renders on the hot path.

  /**
   * Compiled fluid-dissolve composite shader program (reads fluid dye as u_dye).
   * Built once in handleReady against the main FluidCanvas WebGL2 context.
   */
  const fluidDispersalProgRef = useRef<FluidDissolveProgramHandle | null>(null);
  /**
   * Offscreen RGBA8 framebuffer sized to the content panel (= full viewport).
   * The fluid-dissolve composite renders here; the result is alpha-blended to
   * the screen as a final pass each dock/undock frame.
   */
  const dispersalTargetRef = useRef<PostProcessTarget | null>(null);
  /**
   * Fullscreen quad VBO for the dispersal pass.
   * Uses the a_position attribute convention (overlay shader vertex contract),
   * distinct from the simulation quad (a_position) and the post-process quad (a_pos).
   * Four vertices in TRIANGLE_STRIP order: BL(-1,-1), BR(1,-1), TL(-1,1), TR(1,1).
   */
  const dispersalQuadVboRef = useRef<WebGLBuffer | null>(null);

  const stateRef = useRef<SimState | null>(null);
  const rafRef = useRef<number>(0);
  const timeRef = useRef<number>(0);

  // ── AC 203 — Three-pass post-process pipeline ─────────────────────────────
  //
  //   Pass 1: fluid display shader → sceneTarget FBO
  //   Pass 2: radial blur           → blurTarget FBO  (RADIAL_BLUR_FRAG_SRC)
  //   Pass 3: chromatic aberration  → screen           (CHROMATIC_ABERRATION_FRAG_SRC)
  //
  // All three passes collapse to passthrough when _fluidWarpIntensity = 0,
  // so the pipeline adds zero visual change during normal (non-warp) flight.
  //
  // Initialised in handleReady; resized in handleResize; destroyed on unmount.
  /** Offscreen RGBA8 target for Pass 1 (scene capture). */
  const ppSceneTargetRef  = useRef<PostProcessTarget | null>(null);
  /** Offscreen RGBA8 target for Pass 2 (radial blur output). */
  const ppBlurTargetRef   = useRef<PostProcessTarget | null>(null);
  /** Compiled radial blur composite program (Pass 2). */
  const ppBlurProgRef     = useRef<PostProcessCompositeProgram | null>(null);
  /** Compiled chromatic aberration composite program (Pass 3). */
  const ppChromaProgRef   = useRef<PostProcessCompositeProgram | null>(null);
  /**
   * Dedicated fullscreen quad VAO for post-process passes.
   * Uses `a_pos` attribute name (COMPOSITE_VERT_SRC) — distinct from the
   * simulation quad which uses `a_position`.  Created once in handleReady.
   */
  const ppQuadRef         = useRef<PostProcessQuad | null>(null);
  const paletteRef = useRef<PaletteIndex>(getPaletteIndex());
  const fromPaletteRef = useRef<PaletteIndex>(getPaletteIndex());
  const paletteBlendRef = useRef<number>(1);

  // ── Sub-AC 7b-ii-A: Sector palette GPU data ───────────────────────────────
  // Pre-flattened stop data for gl.uniform3fv — avoids per-frame allocation.
  // Layout: [r0, g0, b0,  r1, g1, b1, ... r4, g4, b4] — 5 stops × 3 channels.
  // Unused stop slots remain zeroed (GPU reads them but palette_sector() never
  // indexes beyond u_sectorPaletteStopCount-1).
  /** Flat RGB stop data for the active sector, uploaded each display frame. */
  const sectorPaletteStopsRef = useRef<Float32Array>(new Float32Array(15));
  /** Number of valid stops in sectorPaletteStopsRef (3, 4, or 5). */
  const sectorPaletteStopCountRef = useRef<number>(0);
  /**
   * Sector seed last written to sectorPaletteStopsRef.
   * -1 on first frame → forces initial computation for HOME_SECTOR.
   * Avoids recomputing sectorPaletteFromCoords() on every rAF tick.
   */
  const sectorPaletteUploadedSeedRef = useRef<number>(-1);

  // ── Sub-AC 7b-ii-B: Sector palette dye tint ───────────────────────────────
  // Normalised [0,1] RGB accent used for exhaust contrail + pointer/tap dye.
  // Updated whenever the active sector changes (same lazy cache as stop data).
  /** Accent (mid-bright) color of the active sector palette, [r, g, b] ∈ [0,1]. */
  const sectorDyeAccentRef = useRef<[number, number, number]>([0.90, 0.55, 0.14]);
  /**
   * 6 × 3 flat RGB array for the auto-band anchor dye injection sites.
   * Pattern (dark/light/dark/accent/dark/light) mirrors the existing Jovian
   * band structure but uses sector palette stops so every sector looks distinct.
   * Updated alongside sectorDyeAccentRef on sector change.
   */
  const sectorAnchorDyeColorsRef = useRef<Float32Array>(
    new Float32Array(ANCHOR_DYE_COLORS),
  );

  /**
   * Macro drift speed index (AC-3).
   * 0–4 mapping to DRIFT_SPEED_MULTIPLIERS (0.25×, 0.5×, 1×, 2×, 4×).
   * Default = 2 (1.0× normal speed).
   * F key → increase, S key → decrease.
   */
  const speedIndexRef = useRef<DriftSpeedIndex>(getDriftSpeedIndex());

  /**
   * Sub-AC 2b-iii-C: Frame counter for CPU-side NaN / blow-up detection.
   * Incremented each frame; check fires every NAN_CHECK_INTERVAL frames.
   * Stored as a ref to avoid triggering re-renders.
   */
  const nanFrameCounterRef = useRef<number>(0);

  /**
   * Sub-AC 2b-iii-C: Reusable 4-float buffer for readPixels NaN sampling.
   * Allocated once at first check to avoid GC pressure in the render loop.
   */
  const nanPixelBufRef = useRef<Float32Array | null>(null);

  /**
   * Sub-AC 4a: Frame counter for rocket fluid-density sampling.
   * Incremented each frame; density readPixels fires every DENSITY_SAMPLE_INTERVAL
   * frames (≈ 4 frames = 15 Hz at 60 fps) to limit GPU→CPU sync stalls.
   */
  const densityFrameCounterRef = useRef<number>(0);

  /**
   * Sub-AC 4a: Reusable 1-pixel (4-float RGBA) readPixels buffer.
   * Allocated once on first density sample; reused every frame to avoid GC churn.
   * 4 floats × 4 bytes = 16 bytes — minimal allocation.
   */
  const densityPixBufRef = useRef<Float32Array | null>(null);

  /**
   * Sub-AC 1: Reusable 5-pixel readPixels buffer for pressure gradient sampling.
   *
   * Layout (floats): [center×4, right×4, left×4, up×4, down×4] = 20 floats.
   * Only the R channel (indices 0, 4, 8, 12, 16) is used — pressure is packed
   * in R of the RGBA32F pressure texture (see fluidPingPong.ts).
   *
   * Sampled from the pressure FBO inside the density-sample interval block so
   * both density and pressure gradients are updated at the same 15 Hz rate —
   * no additional GPU→CPU sync stalls beyond what density sampling already costs.
   *
   * Memory: 5 × 4 × 4 bytes = 80 bytes — negligible.
   */
  const pressureGradPixBufRef = useRef<Float32Array | null>(null);

  /**
   * Sub-AC 9a-ii: Reusable pressure readback pixel buffer.
   *
   * Size: BOUNDING_SAMPLE_COUNT × 4 floats (one RGBA texel per sample point).
   * Only the R component of each texel is used — the pressure field packs its
   * scalar value in the R channel of the RGBA16F texture (see framebuffers.ts).
   *
   * Allocated lazily on first pressure readback; reused every subsequent tick
   * to avoid GC churn on the hot render-loop path.
   *
   * Memory: 13 × 4 × 4 bytes = 208 bytes — negligible.
   */
  const pressurePixBufRef = useRef<Float32Array | null>(null);

  // ── Sub-AC 7c-ii-B: Runtime uniform setters — mutable refs ──────────────────
  //
  // These refs are written by setViscosity / setTurbulence (the imperative handle
  // methods below) and READ by the render loop on every rAF tick.  No GPU state
  // is touched on write — the new value propagates to the shader uniforms on the
  // very next frame, producing seamless mid-simulation parameter changes with
  // zero restart artifacts.

  /**
   * Runtime kinematic viscosity ν — the live value the render loop reads.
   * Initialised to the module-level VISCOSITY constant.
   * Normally advanced frame-by-frame by the tween layer (Sub-AC 7c-iii-c).
   * Render loop reads this ref each frame.
   */
  const viscosityRef = useRef<number>(VISCOSITY);

  /**
   * Runtime turbulence baseline — the floor noiseMix value.
   * Initialised to 0.12 (clean Jupiter bands with organic micro-texture).
   * Render loop adds micRms * 0.73 on top of this each frame.
   * Normally advanced frame-by-frame by the tween layer (Sub-AC 7c-iii-c).
   */
  const turbulenceBaseRef = useRef<number>(0.12);

  // ── Sub-AC 7c-iii-c: Smooth parameter tween state ───────────────────────────
  //
  // Each tween tracks:  { from, to, startMs, durationMs }
  //
  // The render loop calls stepParamTweens() at the top of every frame to
  // advance viscosityRef / turbulenceBaseRef toward their targets.  Using
  // wall-clock ms (performance.now()) rather than the rAF simulation
  // timestamp ensures the 600 ms window is a real-world duration that does
  // not stretch if the tab is backgrounded and the sim freezes.
  //
  // Mid-transition re-trigger: startParamTween() always captures the CURRENT
  // live value as `from`, so an in-progress tween is seamlessly restarted
  // from wherever it was when the new sector event fired — no snap, no skip.

  interface ParamTween {
    from: number;
    to: number;
    startMs: number;
    durationMs: number;
  }

  /** Active tween for kinematic viscosity ν, or null when at rest. */
  const viscosityTweenRef = useRef<ParamTween | null>(null);
  /** Active tween for turbulence baseline (noiseMix floor), or null when at rest. */
  const turbulenceTweenRef = useRef<ParamTween | null>(null);

  // ── Sub-AC 7c-iii-c: Tween helpers ──────────────────────────────────────────

  /**
   * Start (or restart) a smooth parameter tween toward `target`.
   *
   * Always captures the current live value as `from` so an in-progress tween
   * is cancelled and restarted from its current interpolated position —
   * preventing value discontinuities on rapid sector transitions.
   *
   * @param liveRef   Ref holding the live value the render loop reads.
   * @param tweenRef  Ref holding the active tween state (mutated here).
   * @param target    Desired end value.
   */
  function startParamTween(
    liveRef: React.MutableRefObject<number>,
    tweenRef: React.MutableRefObject<ParamTween | null>,
    target: number,
  ): void {
    tweenRef.current = {
      from:       liveRef.current,   // current interpolated position → new start
      to:         target,
      startMs:    performance.now(),
      durationMs: FLUID_PARAM_TWEEN_MS,
    };
  }

  /**
   * Advance all active parameter tweens by one frame.
   *
   * Called at the very top of every rAF tick (before any GPU work reads the
   * live refs).  Uses wall-clock ms so the 600 ms window tracks real time
   * rather than simulation time.
   *
   * When a tween completes (t ≥ 1), the live ref is snapped to `to` and the
   * tween is cleared to avoid accumulating tiny floating-point errors.
   */
  function stepParamTweens(): void {
    const nowMs = performance.now();

    if (viscosityTweenRef.current) {
      const tw = viscosityTweenRef.current;
      const rawT = (nowMs - tw.startMs) / tw.durationMs;
      if (rawT >= 1) {
        viscosityRef.current = tw.to;
        viscosityTweenRef.current = null;
      } else {
        viscosityRef.current = tw.from + (tw.to - tw.from) * easeInOut(rawT);
      }
    }

    if (turbulenceTweenRef.current) {
      const tw = turbulenceTweenRef.current;
      const rawT = (nowMs - tw.startMs) / tw.durationMs;
      if (rawT >= 1) {
        turbulenceBaseRef.current = tw.to;
        turbulenceTweenRef.current = null;
      } else {
        turbulenceBaseRef.current = tw.from + (tw.to - tw.from) * easeInOut(rawT);
      }
    }
  }

  // ── Sub-AC 7c-ii-B: Expose setters via imperative handle ─────────────────
  useImperativeHandle(
    ref,
    () => ({
      setViscosity(value: number) {
        // Clamp to [0, Infinity) — negative viscosity is unphysical.
        // Route through the tween layer so external callers also get smooth
        // interpolation rather than a snap (Sub-AC 7c-iii-c).
        startParamTween(viscosityRef, viscosityTweenRef, Math.max(0, value));
      },
      setTurbulence(value: number) {
        // Clamp to [0, 1] — noiseMix is a blend weight in the shader.
        // Route through the tween layer (Sub-AC 7c-iii-c).
        startParamTween(turbulenceBaseRef, turbulenceTweenRef, Math.max(0, Math.min(1, value)));
      },

      // ── Sub-AC 2b: UV warp displacement setters ────────────────────────────
      // These delegate directly to the module-level singleton variables so the
      // rAF loop picks up the new values on the very next frame without any
      // React re-render overhead or tween latency.

      setWarpOrigin(x: number, y: number) {
        setFluidWarpOrigin(x, y);
      },
      setWarpIntensity(intensity: number) {
        setFluidWarpIntensity(Math.max(0, intensity));
      },
      setWarpSigma(sigma: number) {
        setFluidWarpSigma(Math.max(0.01, sigma));
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ── Sub-AC 7c-iii-b/c: Wire sector-entry events to fluid param updates ──────
  //
  // Sub-AC 2d-iii: Sector param tweens and palette advance at the TUNNEL→EXIT
  // boundary, not at physical crossing time.
  //
  // subscribeWarpSectorAdvance fires after ENTRY + TUNNEL duration has elapsed —
  // the exact moment the WarpExitMaterialize iris-open begins.  This ensures:
  //   a. Fluid params transition UNDER the warp tunnel (covered) and materialise
  //      WITH the new sector, not before it.
  //   b. SectorLabel and sector palette update in sync with the EXIT flash.
  //   c. No visual discontinuity — the new sim state is revealed, not snapped.
  //
  // Note: WarpEntryDistortion subscribes to subscribeSectorEntry directly
  // (fires at crossing time, which is correct for the ENTRY-phase CSS effects).
  //
  // Parameter tweening logic (Sub-AC 7c-iii-c):
  //   startParamTween captures the CURRENT live value as `from` so rapid sector
  //   hops restart from the in-progress interpolated value — no discontinuities.
  //
  // Parameter mapping:
  //   FluidParams.viscosity  → viscosityRef (direct — same physical domain, ν)
  //   FluidParams.turbulence → turbulenceBaseRef (re-mapped to noiseMix ∈ [0,1])
  //
  // noiseMix re-mapping:
  //   FluidParams.turbulence ∈ [FLUID_PARAM_RANGES.turbulence.min, .max]
  //   → linearly scaled to [0, 1] for turbulenceBaseRef (body-force noiseMix).
  useEffect(() => {
    const unsub = subscribeWarpSectorAdvance((col, row) => {
      // 1. Retrieve seed-derived fluid params for the destination sector.
      const { fluidParams } = getSectorInfo(col, row);

      // 2. Start viscosity tween toward the sector's ν target.
      startParamTween(viscosityRef, viscosityTweenRef, Math.max(0, fluidParams.viscosity));

      // 3. Re-map FluidParams.turbulence (vorticity confinement ε) → noiseMix [0,1].
      const tMin = FLUID_PARAM_RANGES.turbulence.min;
      const tMax = FLUID_PARAM_RANGES.turbulence.max;
      const noiseMixTarget = Math.max(0, Math.min(1,
        (fluidParams.turbulence - tMin) / (tMax - tMin),
      ));

      // 4. Start turbulence tween toward the mapped noiseMix target.
      startParamTween(turbulenceBaseRef, turbulenceTweenRef, noiseMixTarget);

      // 5. Sync the active-sector palette to the new sector.
      setFluidActiveSector(col, row);

      // 6. Update content sector key so SectorLabel renders correctly.
      setCurrentContentKey(contentSectorKey(col, row));
    });

    return unsub;
  // viscosityRef, turbulenceBaseRef, viscosityTweenRef, turbulenceTweenRef are
  // stable refs; startParamTween is a local function defined in the same render
  // scope — no additional deps needed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Sub-AC 3b: Game-loop freeze / unfreeze on warp events ─────────────────
  //
  // On warp TRIGGER  (IDLE→ENTRY): freeze physics + rocket input + fluid sim.
  //   The rAF loops keep running so warp visual effects (WarpCanvas wormhole,
  //   OverlayGLCanvas barrel distortion, WarpExitMaterialize flash) can render.
  //   Only the simulation UPDATE passes (advection, pressure, dye injection) and
  //   rocket physics integration are suppressed.
  //
  // On warp COMPLETE (EXIT→IDLE): unfreeze — normal simulation resumes.
  //
  // Both freeze / unfreeze calls are idempotent (safe if called redundantly).
  useEffect(() => {
    const unsubFreeze   = subscribeWarpStart(freezeGameLoop);
    const unsubUnfreeze = subscribeWarpComplete(unfreezeGameLoop);
    return () => {
      unsubFreeze();
      unsubUnfreeze();
      // Safety: always unfreeze on component unmount so a mid-warp unmount
      // doesn't leave the singleton in a permanently frozen state.
      unfreezeGameLoop();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sub-AC 3c-i: Track warp sector context for prop passing ───────────────
  //
  // Subscribes to the warp lifecycle to maintain a React state copy of the
  // current WarpSectorContext.  This is passed as a prop to WarpEntryDistortion
  // and WarpExitMaterialize so those components have the origin/destination
  // traversal vector available for direction-dependent visual effects.
  //
  // Note: the components also capture context synchronously from their own
  // subscriptions (subscribeWarpStart / getActiveWarpContext) so they are never
  // dependent on this React state for first-frame correctness.  The prop is
  // the canonical data path for future reactive effects (e.g. Framer Motion
  // variants keyed to direction).
  useEffect(() => {
    const unsubStart = subscribeWarpStart((fromCol, fromRow, toCol, toRow) => {
      setWarpSectorContext({ fromCol, fromRow, toCol, toRow });
    });
    const unsubComplete = subscribeWarpComplete(() => {
      setWarpSectorContext(null);
    });
    return () => {
      unsubStart();
      unsubComplete();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sub-AC 3c-iii: Warp intensity driving + onWarpComplete cleanup ───────────
  //
  // This effect wires the warp phase-state machine to the visual effect pipeline:
  //
  //   subscribeWarpStart
  //     → Launches the warpAnimator entrance ramp so _fluidWarpIntensity ramps
  //       from 0 → WARP_PEAK_INTENSITY over ENTRY_MS, driving the display-shader
  //       warp displacement, radial-blur pass, and chromatic-aberration pass.
  //     → Origin locked to the rocket's current UV position at crossing time.
  //
  //   onWarpComplete (subscribeWarpComplete)
  //     → Snaps _fluidWarpIntensity back to 0 (no residual distortion after warp).
  //     → Snaps _wormholeTunnelProgress back to 0 (stops wormhole canvas rendering).
  //     → Explicitly clears the WarpCanvas 2D overlay (prevents visual bleed into
  //       the next sector while the canvas buffer settles).
  //     → Calls warpAnimator.cancel() to abort any in-flight intensity ramp that
  //       hasn't yet reached zero (guards against rounding errors and timer skew).
  //
  // The param tweens for viscosity/turbulence are started at the TUNNEL→EXIT
  // boundary (subscribeWarpSectorAdvance, above) and run until they converge.
  // They are NOT snapped here — snapping while tweening would introduce a visual
  // discontinuity.  Convergence (~300 ms after complete) is imperceptible since
  // the EXIT flash from WarpExitMaterialize covers the transition window.
  //
  // _wormholeTunnelProgress is driven each rAF tick in the renderFrame loop
  // (see the wormhole canvas block below) using getCurrentWarpPhase() /
  // getWarpPhaseProgress() — no subscription overhead needed for per-frame updates.
  useEffect(() => {
    const unsubStart = subscribeWarpStart(() => {
      // Lock origin to rocket's current UV position at crossing time.
      // rocketState.x/y are in UV [0,1]² but Y is bottom-up (UV convention),
      // and the warp origin uses the same UV space — no flip needed.
      const originX = rocketState.x;
      const originY = rocketState.y;
      warpAnimator.animateOpen(
        { x: originX, y: originY },
        { peakIntensity: WARP_PEAK_INTENSITY },
      );
    });

    const unsubComplete = subscribeWarpComplete(() => {
      // ── 1. Cancel any in-flight intensity ramp ──────────────────────────────
      warpAnimator.cancel();

      // ── 2. Snap warp distortion shader uniforms to idle ─────────────────────
      // setFluidWarpIntensity(0) zeros u_warp_intensity in the display fragment
      // shader and the u_effect uniforms in the radial-blur and chromatic-
      // aberration post-process passes — all three collapse to passthrough.
      setFluidWarpIntensity(0.0);

      // ── 3. Snap wormhole tunnel progress to idle ─────────────────────────────
      // The renderFrame loop reads _wormholeTunnelProgress each tick; setting
      // it to 0 here causes the very next frame to skip the wormhole draw path
      // and hit the clear-canvas branch instead (tunnelT <= 0.005).
      setWormholeTunnelProgress(0.0);

      // ── 4. Explicitly clear the WarpCanvas ──────────────────────────────────
      // Belt-and-suspenders: the renderFrame will also clear it on the next tick
      // when it sees tunnelT = 0, but an explicit clear here guarantees there is
      // no single-frame bleed of residual wormhole geometry into the new sector.
      warpCanvasRef.current?.clear();
    });

    return () => {
      unsubStart();
      unsubComplete();
      // Safety: cancel any in-flight animator on unmount to prevent runaway rAF.
      warpAnimator.cancel();
    };
  // rocketState is a module-level singleton (not a React dep); warpCanvasRef is
  // a stable ref; all other deps are module-level singletons.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Global palette → dye accent sync ─────────────────────────────────────────
  //
  // When the P key cycles the global palette, update the dye injection accent
  // refs so exhaust contrail + pointer/tap dye colors match the new palette.
  // All sectors share the same global palette — no per-sector color variation.
  useEffect(() => {
    const updateDyeFromPalette = (index: PaletteIndex) => {
      const pa = PALETTE_ACCENTS[index];
      const r = pa.r / 255, g = pa.g / 255, b = pa.b / 255;
      sectorDyeAccentRef.current = [r, g, b];
      // All 6 anchor dye sites get the same global accent color.
      const adc = sectorAnchorDyeColorsRef.current;
      for (let i = 0; i < 6; i++) {
        adc[i * 3] = r; adc[i * 3 + 1] = g; adc[i * 3 + 2] = b;
      }
    };
    updateDyeFromPalette(getPaletteIndex()); // initialize on mount
    return subscribePalette(updateDyeFromPalette);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Sub-AC 2a-ii: Proximity dock trigger → docking phase ───────────────────
  //
  // subscribeDockReady fires exactly once each time the rocket enters the dock
  // threshold of a content-sector landmark (edge transition, not every tick).
  // On that event we:
  //   1. Capture the rocket's current UV position as the dissolve wave origin.
  //   2. Advance the dock phase state machine from 'idle' to 'docking'.
  //
  // The dockPhaseRef guard prevents re-triggering if the rocket lingers in the
  // threshold zone while docking is already in progress.
  useEffect(() => {
    const unsub = subscribeDockReady(() => {
      // Only trigger from idle — ignore re-fires while already docking/docked.
      if (dockPhaseRef.current !== "idle") return;
      // Lock the wave-front origin to the rocket's UV position at this instant.
      dissolveOriginRef.current = { x: rocketState.x, y: rocketState.y };
      setDockPhase("docking");
    });
    return unsub;
  // rocketState is a module-level singleton; dockPhaseRef is a stable ref.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Sub-AC 2a-ii: Drive dissolve animation from dock phase ─────────────────
  //
  // Maps dock phase transitions to ramp targets for the dissolve progress ref:
  //
  //   idle      → snap to 0   (no overlay)
  //   docking   → ramp 0→1   (wave expands from dock origin to full screen)
  //   docked    → snap to 1   (wave fully covers screen, content view is open)
  //   undocking → ramp 1→0   (wave collapses back to dock origin)
  //
  // Animation timing matches DISSOLVE_DURATION_MS so the WebGL wave and the
  // CSS opacity veil (DockOverlay) complete simultaneously.
  useEffect(() => {
    let phaseTimer: ReturnType<typeof setTimeout> | null = null;
    if (dockPhase === "docking") {
      dissolveAnimRef.current = {
        startTime:      performance.now(),
        startProgress:  dissolveProgressRef.current,
        targetProgress: 1.0,
        durationMs:     DISSOLVE_DURATION_MS,
      };
      // Advance to 'docked' after the dissolve wave completes so the
      // DockOverlay CSS opacity transition (0→1) can play.
      phaseTimer = setTimeout(() => setDockPhase("docked"), DISSOLVE_DURATION_MS);
    } else if (dockPhase === "undocking") {
      dissolveAnimRef.current = {
        startTime:      performance.now(),
        startProgress:  dissolveProgressRef.current,
        targetProgress: 0.0,
        durationMs:     DISSOLVE_DURATION_MS,
      };
    } else if (dockPhase === "docked") {
      // Snap dissolve to 1 — content is fully visible.
      dissolveProgressRef.current = 1.0;
      dissolveAnimRef.current     = null;
    } else {
      // idle — snap dissolve to 0; no wave visible.
      dissolveProgressRef.current = 0.0;
      dissolveAnimRef.current     = null;
    }
    return () => { if (phaseTimer !== null) clearTimeout(phaseTimer); };
  }, [dockPhase]);

  // ── Freeze rocket + input while docked ─────────────────────────────────────
  //
  // Immobilise the rocket during the entire dock sequence (docking → docked →
  // undocking).  Only unfreeze when the phase returns to idle.
  //
  // Compatible with warp's use of the same freeze mechanism: proximity checks
  // (tickProximity) are already gated by isGameFrozen(), so dock entry cannot
  // trigger a warp while frozen.  Warp always completes before dock starts.
  useEffect(() => {
    if (dockPhase === "docking" || dockPhase === "docked" || dockPhase === "undocking") {
      freezeGameLoop();
    } else {
      // idle — restore normal movement
      unfreezeGameLoop();
    }
  }, [dockPhase]);

  const pointerRef = useRef({
    active: false,
    x: 0,
    y: 0,
    dx: 0,
    dy: 0,
  });

  /** Right-click / long-press erase cursor state. */
  const eraseRef = useRef({
    active: false,
    x: 0.5,
    y: 0.5,
  });

  /**
   * Canvas element on which native touch listeners are registered.
   * Stored so the unmount cleanup effect can remove them by reference.
   */
  const nativeTouchCanvasRef = useRef<HTMLCanvasElement | null>(null);

  /**
   * Stable refs to the native touch handler functions.
   * Stored so addEventListener/removeEventListener use the exact same function
   * object (required for removeEventListener to find and remove the listener).
   */
  const touchHandlersRef = useRef<{
    start: (e: TouchEvent) => void;
    move: (e: TouchEvent) => void;
    end: (e: TouchEvent) => void;
  } | null>(null);

  /**
   * Double-tap vacuum sink state.
   * framesLeft counts down from SINK_DURATION_FRAMES to 0 each frame.
   * While active, 8 inward-pointing splats create a radial sink effect.
   */
  const sinkRef = useRef({
    active: false,
    x: 0.5,
    y: 0.5,
    framesLeft: 0,
  });

  /** Timestamp of last tap (for double-tap detection, ms). */
  const lastTapTimeRef = useRef<number>(0);
  /** Position of last tap (for double-tap midpoint computation). */
  const lastTapPosRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });

  /**
   * Sub-AC 7a-ii: Short-tap detection — stores the touchstart timestamp and
   * UV position so onTouchEnd can measure duration and map the tap to the grid.
   * Reset to null after each lift so stale data cannot trigger spurious injections.
   */
  const tapStartRef = useRef<{ time: number; x: number; y: number } | null>(null);

  /**
   * Sub-AC 7a-ii: Short-tap fluid injection burst state.
   * When a short tap (< 200 ms) is detected, framesLeft is set to TAP_BURST_FRAMES
   * and the render loop injects dye + radial velocity at (x, y) for that many frames,
   * then clears active.  This gives a brief, physically visible injection without
   * requiring the user to hold their finger on the screen.
   */
  const tapInjectRef = useRef<{
    active: boolean;
    x: number;
    y: number;
    framesLeft: number;
  }>({ active: false, x: 0.5, y: 0.5, framesLeft: 0 });

  /**
   * Sub-AC 7b: Long-press detection timer.
   * A setTimeout handle is stored here when the finger goes down.
   * If the finger holds still for >= LONG_PRESS_DURATION_MS (600 ms) the callback
   * fires and activates eraseRef (fluid removal) at the held UV position.
   * The timer is cancelled (clearTimeout) on any touchmove that exceeds
   * LONG_PRESS_MOVE_THRESHOLD (normalised UV distance) or on early touchend.
   */
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * UV position where the long-press finger originally landed.
   * Used to measure movement during the hold to cancel if finger drifts.
   */
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);

  const mic = useMicrophone();

  /**
   * Mic amplitude tracking.
   * Updated each frame from the AnalyserNode FFT data (if mic is granted).
   * Stored as a ref to avoid re-renders in the rAF loop.
   */
  const micAmplitudeRef = useRef<number>(0);
  /** Spike detection: previous frame RMS for delta comparison. */
  const micPrevRmsRef = useRef<number>(0);
  /** Reusable FFT buffer — allocated once on mic grant, reused every frame. */
  const micFftBuf = useRef<Uint8Array<ArrayBuffer> | null>(null);

  // ─── Render loop ─────────────────────────────────────────────────────────

  const renderFrame = useCallback(
    (timestamp: number) => {
      const state = stateRef.current;
      if (!state) return;

      // ── Sub-AC 7c-iii-c: Advance fluid-parameter tweens ──────────────────────
      //
      // stepParamTweens() uses wall-clock ms (performance.now()) to advance the
      // viscosityRef and turbulenceBaseRef live values toward their tween targets.
      // Must run before any code that reads these refs (viscosity diffusion at
      // Stage 5.5, turbulence body-force at Stage 2b-ii) so every GPU stage sees
      // the freshest interpolated value on this frame.
      //
      // If no tween is active the call is a near-zero-cost branch (null check).
      stepParamTweens();

      const { gl, programs, quad, gpu } = state;
      const { velocity, pressure, dye, divergence, vorticity } = gpu;
      const simW = gpu.width;
      const simH = gpu.height;

      // ── Sub-AC 2b-iii-A/B: Enforce safe timestep clamp per active aesthetic mode ──
      //
      // Mode 1 (Jupiter-storm): confinement-limited upper bound.
      //   dtMax₁ = DT_MAX_FACTOR / CONFINEMENT_EPSILON ≈ 1.40  (ε=0.38, |ω|_peak=1.5)
      //
      // Mode 2 (Lava-lamp): buoyancy-limited upper bound (tighter than confinement).
      //   dtMax₂ = M2_DT_MAX ≈ 0.667  (buoyancy=1.2, Δρ_max=1.0, safety=0.80)
      //   Confinement bound for mode 2 = M2_DT_MAX_CONFINEMENT ≈ 2.963 (looser, not binding).
      //
      // Lower bound (both modes): grid-resolution floor prevents sub-texel freeze.
      //   dtMin = max(DT_MIN_ABS=0.05, DT_MIN_GRID_FACTOR/max(simW,simH))
      //   At 512-grid: max(0.05, 2/512)=0.05; at 192-grid: max(0.05, 2/192)=0.05.
      const dtMaxSafe =
        AESTHETIC_MODE === 2
          ? M2_DT_MAX                                  // ≈ 0.667 — buoyancy-limited (Sub-AC 2b-iii-B)
          : DT_MAX_FACTOR / CONFINEMENT_EPSILON;       // ≈ 1.40  — confinement-limited (Sub-AC 2b-iii-A)
      const dtMinSafe = Math.max(DT_MIN_ABS, DT_MIN_GRID_FACTOR / Math.max(simW, simH));
      const dt = Math.max(dtMinSafe, Math.min(dtMaxSafe, DT));
      const t = timestamp * 0.001;
      timeRef.current = t;

      const texelX = 1.0 / simW;
      const texelY = 1.0 / simH;
      const dx = 1.0;
      const rdx = 1.0 / dx;

      function drawQuad(prog: WebGLProgram) {
        gl.useProgram(prog);
        gl.bindVertexArray(quad);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindVertexArray(null);
      }

      function bindTex(prog: WebGLProgram, name: string, tex: WebGLTexture, slot: number) {
        gl.activeTexture(gl.TEXTURE0 + slot);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(gl.getUniformLocation(prog, name), slot);
      }

      gl.viewport(0, 0, simW, simH);

      // ── Mic amplitude sampling ────────────────────────────────────────────
      // Use peak-bin amplitude instead of mean — far more sensitive to voice.
      // micRms ∈ [0, 1] where 1 = any frequency bin at maximum.
      let micRms = 0;
      if (mic.stateRef.current === "granted" && mic.analyserRef.current) {
        const analyser = mic.analyserRef.current;
        if (!micFftBuf.current) {
          micFftBuf.current = new Uint8Array(analyser.frequencyBinCount) as Uint8Array<ArrayBuffer>;
        }
        analyser.getByteFrequencyData(micFftBuf.current);
        const buf = micFftBuf.current;
        // Peak across voice-range bins (roughly 85–4000 Hz out of ~22kHz Nyquist).
        // At 44100 Hz sample rate, FFT size 256 → bin width ≈ 344 Hz.
        // Voice fundamentals: bins 0–11; harmonics/consonants: 12–50.
        let peak = 0;
        const voiceEnd = Math.min(50, buf.length);
        for (let k = 0; k < voiceEnd; k++) {
          if (buf[k] > peak) peak = buf[k];
        }
        micRms = peak / 255;
        micAmplitudeRef.current = micRms;

        // Smooth the raw peak value so sudden transients don't cause jarring jumps.
        // Time-constant: ~8 frames to rise, ~40 frames to fall (asymmetric envelope).
        const prev = micPrevRmsRef.current;
        const smoothed = micRms > prev
          ? prev + (micRms - prev) * 0.12   // fast attack
          : prev + (micRms - prev) * 0.025;  // slow release
        micPrevRmsRef.current = smoothed;
        micRms = smoothed;
      }

      // ── Sub-AC 3b: Freeze guard — skip simulation passes during warp ─────────
      // isGameFrozen() is true between warpStart (IDLE→ENTRY) and warpComplete
      // (EXIT→IDLE).  The rAF loop keeps running so warp visual effects (Stage 10
      // display, wormhole canvas, post-process pipeline) continue uninterrupted.
      // Only the simulation UPDATE passes (Stages 1–9) are suppressed — the GPU
      // textures hold their last state and are still sampled by Stage 10.
      if (!isGameFrozen()) {

      // ── Stage 1: Advect velocity ──────────────────────────────────────────
      // Sub-AC 3a: DT=1.0, VEL_DISSIPATION=0.995 → thick gas momentum retention
      {
        const prog = programs.advectVel;
        const src = getReadTarget(velocity);
        const dst = getWriteTarget(velocity);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", src.texture, 0);
        gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
        gl.uniform1f(gl.getUniformLocation(prog, "u_dt"), dt);
        gl.uniform1f(gl.getUniformLocation(prog, "u_rdx"), rdx);
        gl.uniform1f(gl.getUniformLocation(prog, "u_dissipation"), VEL_DISSIPATION);
        // u_velMax: velocity magnitude clamp — replaces the former compile-time
        // constant VEL_MAX=50.0 in the advection shader.  Passed as a uniform so
        // per-sector fluid params can tune the stability ceiling in the future.
        gl.uniform1f(gl.getUniformLocation(prog, "u_velMax"), VEL_MAX_GPU);
        drawQuad(prog);
        swapPingPong(velocity);
      }


      // ── AC-3: Macro drift speed multiplier ───────────────────────────────
      // Read the current speed multiplier from ref (updated by F/S keyboard handler).
      // Applied to body force and anchor site scales to uniformly control drift tempo.
      const driftMultiplier = DRIFT_SPEED_MULTIPLIERS[speedIndexRef.current];

      // ── Stage 1b: Macro drift (Sub-AC 2a) ────────────────────────────────
      // Injects slow large-scale sweeping flow — zonal jet stream variation,
      // meridional circulation, and a slowly rotating global drift component.
      // All three components are divergence-free by construction; pressure
      // projection (Stage 8) reinforces incompressibility globally.
      {
        const prog = programs.macroDrift;
        const src = getReadTarget(velocity);
        const dst = getWriteTarget(velocity);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", src.texture, 0);
        gl.uniform1f(gl.getUniformLocation(prog, "u_time"), t);
        gl.uniform1f(gl.getUniformLocation(prog, "u_driftScale"), MACRO_DRIFT_SCALE * driftMultiplier);
        drawQuad(prog);
        swapPingPong(velocity);
      }

      // ── Stage 2: Body force (autonomous, always-on) ───────────────────────
      // ∇×ψ(x,y,t) = exactly divergence-free. 4 stream-function modes drive
      // Jupiter banding, Great Red Spot vortex, secondary eddies, lava-lamp texture.
      {
        const prog = programs.bodyForce;
        const src = getReadTarget(velocity);
        const dst = getWriteTarget(velocity);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", src.texture, 0);
        // micRms ∈ [0,1]; quiet ≈ 0, speech ≈ 0.3–0.6, loud ≈ 0.8+.
        // Force scale rises 1×→7× so louder voice visibly accelerates all bands globally.
        const micForceScale = BODY_FORCE_SCALE * driftMultiplier * (1.0 + micRms * 6.0);
        gl.uniform1f(gl.getUniformLocation(prog, "u_time"), t);
        gl.uniform1f(gl.getUniformLocation(prog, "u_forceScale"), micForceScale);
        gl.uniform1f(gl.getUniformLocation(prog, "u_forceFreq"), BODY_FORCE_FREQ);
        // u_noiseMix: blends smooth sinusoidal banding (0.0) → chaotic noise curl (1.0).
        // Sub-AC 7c-ii-B: base is now turbulenceBaseRef.current (runtime-settable via
        // setTurbulence()) instead of the former hardcoded 0.12 constant.
        // At silence + default baseline: 0.12 (clean Jupiter bands + organic micro-texture).
        // At peak voice + default baseline: 0.85 (full turbulent chaos).
        // micRms ∈ [0,1]; typical speech 0.3–0.6 → noiseMix ≈ baseline + 0.22–0.44.
        const noiseMix = turbulenceBaseRef.current + micRms * 0.73;
        gl.uniform1f(gl.getUniformLocation(prog, "u_noiseMix"), noiseMix);
        // u_noiseSpatialScale / u_noiseTimeScale: formerly compile-time constants
        // NOISE_SPATIAL_SCALE=4.5 and NOISE_TIME_SCALE=0.07 inside the shader.
        // Now CPU uniforms so per-sector turbulence params can vary noise character.
        gl.uniform1f(gl.getUniformLocation(prog, "u_noiseSpatialScale"), NOISE_SPATIAL_SCALE);
        gl.uniform1f(gl.getUniformLocation(prog, "u_noiseTimeScale"), NOISE_TIME_SCALE);
        drawQuad(prog);
        swapPingPong(velocity);
      }

      // ── Stage 2b-iii-A/B: Anchor site injection ──────────────────────────
      // Sub-AC 2b-iii-A: 6 screen-region Gaussian impulse sources.
      // Sub-AC 2b-iii-B: Per-site time-varying amplitude and angular wobble.
      //
      // Each site pulsates at its own frequency and phase (see ANCHOR_FREQUENCIES
      // and ANCHOR_PHASES above).  The shader modulates both amplitude and
      // force direction, seeding persistent vorticity at shear boundaries.
      // Pressure projection in stages 7-9 enforces ∇·u=0 globally.
      {
        const prog = programs.anchorSites;
        const src = getReadTarget(velocity);
        const dst = getWriteTarget(velocity);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", src.texture, 0);
        // Static site geometry
        gl.uniform2fv(gl.getUniformLocation(prog, "u_anchorPos"),   ANCHOR_POSITIONS);
        gl.uniform2fv(gl.getUniformLocation(prog, "u_anchorForce"), ANCHOR_FORCES);
        gl.uniform1f(gl.getUniformLocation(prog, "u_anchorRadius"), ANCHOR_RADIUS);
        // AC-3: Scale anchor impulses by drift speed multiplier
        gl.uniform1f(gl.getUniformLocation(prog, "u_anchorScale"),  ANCHOR_SCALE * driftMultiplier);
        // Sub-AC 2b-iii-B: per-site time-varying calibration uniforms
        gl.uniform1f(gl.getUniformLocation(prog, "u_time"),           t);
        gl.uniform1fv(gl.getUniformLocation(prog, "u_anchorAmp"),   ANCHOR_AMPLITUDES);
        gl.uniform1fv(gl.getUniformLocation(prog, "u_anchorFreq"),  ANCHOR_FREQUENCIES);
        gl.uniform1fv(gl.getUniformLocation(prog, "u_anchorPhase"), ANCHOR_PHASES);
        drawQuad(prog);
        swapPingPong(velocity);
      }

      // ── Stage 3: User splat force (pointer only) ──────────────────────────
      // Sub-AC 3a:  splatRadius=0.025 (broad gas touch), 0.3× delta scale.
      // Sub-AC 6a:  STATIC_INJECT_FORCE adds a constant upward impulse each
      //             frame while the left button is held — so fluid is injected
      //             continuously even when the cursor is stationary.  No cap.
      {
        const prog = programs.addForces;
        const src = getReadTarget(velocity);
        const dst = getWriteTarget(velocity);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", src.texture, 0);

        const ptr = pointerRef.current;
        if (ptr.active) {
          // Movement-based drag force (existing) + constant upward injection (6a).
          // The static component ensures non-zero injection even when held still.
          const fx = ptr.dx * 0.3;
          const fy = ptr.dy * 0.3 + STATIC_INJECT_FORCE;
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatPos"), ptr.x, ptr.y);
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatForce"), fx, fy);
          gl.uniform1f(gl.getUniformLocation(prog, "u_splatRadius"), 0.025);
          gl.uniform1f(gl.getUniformLocation(prog, "u_enabled"), 1.0);
        } else {
          gl.uniform1f(gl.getUniformLocation(prog, "u_enabled"), 0.0);
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatPos"), 0.5, 0.5);
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatForce"), 0.0, 0.0);
          gl.uniform1f(gl.getUniformLocation(prog, "u_splatRadius"), 0.025);
        }
        drawQuad(prog);
        swapPingPong(velocity);
      }

      // ── Stage 3b: Radial velocity injection (Sub-AC 6c-i) ───────────────────
      // When left-click is held, apply outward radial velocity vectors around the
      // injection point.  Each fragment receives a force pointing away from the
      // injection center, scaled by a Gaussian falloff and the injection rate.
      //
      // Magnitude = STATIC_INJECT_FORCE — same constant that drives the upward
      // impulse in Stage 3, so radial spread and upward lift scale together.
      // RADIAL_INJECT_RADIUS = 0.035 UV — slightly tighter than the dye blob
      // (0.065 UV) so the velocity burst feels centred on the visible dye spot.
      //
      // Physical effect: creates a diverging pressure wave from the injection point
      // that pushes surrounding fluid outward in all directions, producing a
      // realistic "fountain" spreading pattern around the user's injection site.
      {
        const ptr = pointerRef.current;
        if (ptr.active) {
          const prog = programs.velRadialInject;
          const velSrc = getReadTarget(velocity);
          const velDst = getWriteTarget(velocity);
          gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
          gl.useProgram(prog);
          bindTex(prog, "u_velocity", velSrc.texture, 0);
          gl.uniform2f(gl.getUniformLocation(prog, "u_center"),    ptr.x, ptr.y);
          gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),    RADIAL_INJECT_RADIUS);
          gl.uniform1f(gl.getUniformLocation(prog, "u_magnitude"), STATIC_INJECT_FORCE);
          drawQuad(prog);
          swapPingPong(velocity);
        }
      }

      // ── Stage 4: Vorticity (curl) computation ─────────────────────────────
      // ω = ∂vy/∂x − ∂vx/∂y — writes into vorticity scratch (no ping-pong).
      {
        const prog = programs.vorticity;
        gl.bindFramebuffer(gl.FRAMEBUFFER, vorticity.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", getReadTarget(velocity).texture, 0);
        gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
        drawQuad(prog);
      }

      // ── Stage 5: Vorticity confinement ────────────────────────────────────
      // f = ε·ω·(N.y, −N.x) where N = ∇|ω|/|∇|ω||
      // Sub-AC 3a: CONFINEMENT_EPSILON=0.5 sustains GRS-scale eddies.
      {
        const prog = programs.confinement;
        const velSrc = getReadTarget(velocity);
        const velDst = getWriteTarget(velocity);
        gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", velSrc.texture, 0);
        bindTex(prog, "u_curl", vorticity.texture, 1);
        gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
        gl.uniform1f(gl.getUniformLocation(prog, "u_epsilon"), CONFINEMENT_EPSILON);
        gl.uniform1f(gl.getUniformLocation(prog, "u_dt"), dt);
        // u_velMax: velocity magnitude clamp — replaces the former compile-time
        // constant 50.0 in the confinement shader.  Passed as a uniform so
        // per-sector turbulence ranges can tune the stability ceiling in the future.
        gl.uniform1f(gl.getUniformLocation(prog, "u_velMax"), VEL_MAX_GPU);
        drawQuad(prog);
        swapPingPong(velocity);
      }

      // ── Stage 5.5: Viscous diffusion (Sub-AC 3.2) ────────────────────────
      // Solves (I − ν·dt·∇²) u_new = u_old via N Jacobi iterations.
      // Borrows the divergence scratch buffer (safe: overwritten below in Stage 6).
      //
      // Sub-AC 7c-ii-B: viscosity is read from viscosityRef.current (runtime-
      // settable via setViscosity()) rather than the module-level VISCOSITY const.
      // Changing the ref value mid-simulation only adjusts α / rBeta on the next
      // frame — no textures or programs are reallocated, producing a continuous
      // parameter transition with zero restart artifacts.
      //
      // α = 1/(ν·dt) — configurable viscosity uniform passed to shader
      // rBeta = 1/(4+α)       — configurable normalization uniform passed to shader
      //
      // Early-out: ν=0 → no GPU work (inviscid case).
      // At ν=1e-4: α≈10000 >> 4 → near-identity transform; 20 iters accurate.
      const _runtimeViscosity = viscosityRef.current;
      if (_runtimeViscosity > 0 && DIFFUSION_ITERATIONS > 0) {
        const alpha = 1.0 / (_runtimeViscosity * dt); // α = 1/(ν·dt) — runtime viscosity
        const rBeta = 1.0 / (4.0 + alpha);             // 1/(4+α)      — normalization factor

        // ── Pass A: Copy velocity.read → divergence (fixed source) ─────────────
        // Uses advectVel shader with dt=0 → uvBack = v_uv → passthrough copy.
        // divergence is safe to overwrite here; Stage 6 unconditionally rewrites it.
        {
          const prog = programs.advectVel;
          const velSrc = getReadTarget(velocity);
          gl.bindFramebuffer(gl.FRAMEBUFFER, divergence.fbo);
          gl.useProgram(prog);
          bindTex(prog, "u_velocity", velSrc.texture, 0); // used only for uvBack (dt=0 → no offset)
          gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
          gl.uniform1f(gl.getUniformLocation(prog, "u_dt"), 0.0);        // dt=0 → passthrough
          gl.uniform1f(gl.getUniformLocation(prog, "u_rdx"), rdx);
          gl.uniform1f(gl.getUniformLocation(prog, "u_dissipation"), 1.0); // no fade — exact copy
          drawQuad(prog);
          // No swap — divergence is a single scratch target
        }

        // ── Pass B: N Jacobi iterations (velocity ping-pong, divergence = source) ──
        for (let i = 0; i < DIFFUSION_ITERATIONS; i++) {
          const prog = programs.diffuseVelocity;
          const velSrc = getReadTarget(velocity);
          const velDst = getWriteTarget(velocity);
          gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
          gl.useProgram(prog);
          bindTex(prog, "u_velocity", velSrc.texture,  0); // x_k (current iterate)
          bindTex(prog, "u_source",   divergence.texture, 1); // x_0 (fixed pre-diffusion velocity)
          gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
          gl.uniform1f(gl.getUniformLocation(prog, "u_alpha"), alpha); // α=1/(ν·dt) — configurable viscosity
          gl.uniform1f(gl.getUniformLocation(prog, "u_rBeta"), rBeta); // 1/(4+α)   — configurable norm
          drawQuad(prog);
          swapPingPong(velocity);
        }
      }

      // ── Stage 5.6: Injection / suction velocity adjustments (Sub-AC 6c-iii) ──
      // Apply all velocity-modifying passes BEFORE divergence / pressure solve so
      // the Poisson solver sees the fully-updated velocity field.  This ensures the
      // pressure projection correctly compensates for the divergence introduced by
      // fluid injection and removal, producing physically plausible fountain spread
      // (injection) and sink convergence (suction/erase) rather than visible
      // divergence artifacts that appear when these forces are applied post-solve.
      //
      // Order:
      //   A — Erase velDamp       : zero momentum in erase region (right-click hold)
      //   B — Erase velRadialSuck : inward radial suction around erase point
      //   C — Sink splats         : double-tap vacuum, countdown managed here

      // A+B: Velocity damp + radial suction when erase cursor is active
      {
        const erase = eraseRef.current;
        if (erase.active) {
          // Pass A: zero momentum in erase Gaussian region (velDamp)
          {
            const prog = programs.velDamp;
            const velSrc = getReadTarget(velocity);
            const velDst = getWriteTarget(velocity);
            gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
            gl.useProgram(prog);
            bindTex(prog, "u_velocity", velSrc.texture, 0);
            gl.uniform2f(gl.getUniformLocation(prog, "u_center"),   erase.x, erase.y);
            gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),   0.08);
            gl.uniform1f(gl.getUniformLocation(prog, "u_strength"), 0.88);
            drawQuad(prog);
            swapPingPong(velocity);
          }

          // Pass B: inward radial suction (velRadialSuck)
          {
            const prog = programs.velRadialSuck;
            const velSrc = getReadTarget(velocity);
            const velDst = getWriteTarget(velocity);
            gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
            gl.useProgram(prog);
            bindTex(prog, "u_velocity", velSrc.texture, 0);
            gl.uniform2f(gl.getUniformLocation(prog, "u_center"),    erase.x, erase.y);
            gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),    RADIAL_SUCK_RADIUS);
            gl.uniform1f(gl.getUniformLocation(prog, "u_magnitude"), STATIC_SUCK_FORCE);
            drawQuad(prog);
            swapPingPong(velocity);
          }
        }
      }

      // C: Double-tap vacuum sink velocity splats (countdown managed here)
      {
        const sink = sinkRef.current;
        if (sink.active && sink.framesLeft > 0) {
          sink.framesLeft -= 1;
          if (sink.framesLeft <= 0) sink.active = false;

          const prog = programs.addForces;
          const sinkStrength = 0.15 * (sink.framesLeft / SINK_DURATION_FRAMES + 0.1);
          // Inject 8 splats at ring positions, each pointing toward center
          for (let ki = 0; ki < 8; ki++) {
            const angle = (ki / 8) * Math.PI * 2;
            const px = sink.x + SINK_RADIUS * Math.cos(angle);
            const py = sink.y + SINK_RADIUS * Math.sin(angle);
            // Direction: toward sink center
            const fx = (sink.x - px) * sinkStrength;
            const fy = (sink.y - py) * sinkStrength;

            const velSrc = getReadTarget(velocity);
            const velDst = getWriteTarget(velocity);
            gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
            gl.useProgram(prog);
            bindTex(prog, "u_velocity", velSrc.texture, 0);
            gl.uniform2f(gl.getUniformLocation(prog, "u_splatPos"), px, py);
            gl.uniform2f(gl.getUniformLocation(prog, "u_splatForce"), fx, fy);
            gl.uniform1f(gl.getUniformLocation(prog, "u_splatRadius"), 0.04);
            gl.uniform1f(gl.getUniformLocation(prog, "u_enabled"), 1.0);
            gl.useProgram(prog);
            gl.bindVertexArray(quad);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            gl.bindVertexArray(null);
            swapPingPong(velocity);
          }
        }
      }

      // ── Stage 5.6.D: Rocket wake disturbance + thruster exhaust (Sub-AC 2c-iii) ──
      //
      // Two-way coupling: rocket motion and thrust inject velocity into the fluid
      // each frame, driving visible wake trails and exhaust plumes.
      //
      // Both passes run BEFORE divergence / pressure solve (Stage 6) so the Poisson
      // solver sees the fully-updated velocity field and correctly removes divergence
      // introduced by the injected forces — same rationale as the other Stage 5.6 passes.
      //
      // Pass D1 — Wake disturbance:
      //   Injects the rocket's velocity vector as a Gaussian force splat at the
      //   rocket's current UV position.  Models the fluid displacement created as
      //   the rocket body moves through the medium.
      //   Strength ∝ rocket speed × dt × WAKE_FORCE_SCALE × ROCKET_PHYSICS_FIDELITY.
      //   Skipped when speed < MIN_WAKE_SPEED to avoid zero-force GPU round-trips.
      //
      // Pass D2 — Thruster exhaust:
      //   When rocketState.thrusting, injects a directional force at the nozzle
      //   position (rocket centroid offset backward along exhaust axis).
      //   Direction: exhaust = (−sin θ, −cos θ) — opposite to nose heading.
      //   Creates a visible thrust plume in the dye field (via advection of dye
      //   by the injected velocity) and pushes surrounding fluid backward.
      //
      // Both passes use the existing addForces Gaussian splat program — no new
      // shader is needed.  ROCKET_PHYSICS_FIDELITY uniformly scales both
      // injection strengths; set it to 0 to disable all rocket→fluid coupling.
      {
        const prog = programs.addForces;

        // ── D1: Wake disturbance ─────────────────────────────────────────────
        // Constants defined inline (small, frame-local — no GC overhead).
        //
        // Sub-AC 5c: Wake radius scales with rocket speed so a slow/idle rocket
        // leaves a tight disturbance and a fast-moving rocket carves a wider wake.
        //   WAKE_RADIUS_MIN (0.010 UV): minimum footprint just above threshold speed
        //   WAKE_RADIUS_MAX (0.032 UV): maximum footprint at top speed
        //   Radius interpolates linearly between min and max via (spd / MAX_SPEED).
        //   MAX_SPEED_WAKE = 0.42 UV/s — matches RocketOverlay MAX_SPEED constant.
        //   Idle rocket (speed ≤ MIN_WAKE_SPEED) skips the pass entirely → zero injection.
        const WAKE_RADIUS_MIN  = 0.010;  // UV — tight wake at near-threshold speed
        const WAKE_RADIUS_MAX  = 0.032;  // UV — broad wake at full speed
        const WAKE_FORCE_SCALE = 0.55;   // velocity (UV/s) → force (grid units/step) conversion
        const MIN_WAKE_SPEED   = 0.003;  // UV/s — skip sub-threshold perturbations
        const MAX_SPEED_WAKE   = 0.9;    // UV/s — mirrors RocketOverlay MAX_SPEED

        // Sub-AC 5b: use precomputed speed scalar from rocketState (avoids sqrt hot-path)
        const rocketSpd = rocketState.speed;

        if (rocketSpd > MIN_WAKE_SPEED) {
          // Sub-AC 5c: speed-scaled wake radius — grows linearly from min to max.
          // Clamped to [0,1] to handle any floating-point overshoot above MAX_SPEED.
          const spdT = Math.min(rocketSpd / MAX_SPEED_WAKE, 1.0);
          const wakeRadius = WAKE_RADIUS_MIN + (WAKE_RADIUS_MAX - WAKE_RADIUS_MIN) * spdT;

          // Scale rocket velocity (UV/s) by dt to get per-frame displacement,
          // then multiply by WAKE_FORCE_SCALE and ROCKET_PHYSICS_FIDELITY.
          const wakeFx = rocketState.vx * dt * WAKE_FORCE_SCALE * physicsConstants.fidelity;
          const wakeFy = rocketState.vy * dt * WAKE_FORCE_SCALE * physicsConstants.fidelity;

          const velSrc = getReadTarget(velocity);
          const velDst = getWriteTarget(velocity);
          gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
          gl.useProgram(prog);
          bindTex(prog, "u_velocity", velSrc.texture, 0);
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatPos"),    rocketState.x, rocketState.y);
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatForce"),  wakeFx, wakeFy);
          gl.uniform1f(gl.getUniformLocation(prog, "u_splatRadius"), wakeRadius);
          gl.uniform1f(gl.getUniformLocation(prog, "u_enabled"),     1.0);
          drawQuad(prog);
          swapPingPong(velocity);
        }

        // ── D2: Thruster exhaust ─────────────────────────────────────────────
        // Inject a directed velocity burst at the nozzle when thrust is active.
        // Angle convention: 0 = nose up (+Y), clockwise positive.
        //   Nose direction:    ( sin θ,  cos θ)
        //   Exhaust direction: (−sin θ, −cos θ)
        //
        // Sub-AC 5a: nozzle world-space UV position computed by the canonical
        // getThrusterInjectionUV() helper (rocketStore.ts) which reads the live
        // rocketState each frame.  No inline offset math here — single source of
        // truth for nozzle placement used by both this stage and any future callers.
        //
        // Analog scaling: rocketState.thrustMagnitude ∈ [0, 1] carries the
        // joystick's partial deflection through to the exhaust force, so a
        // gentle joystick push produces proportionally less exhaust than a
        // full push or an arrow-key press (which always produces 1.0).
        // This ensures both input sources drive the SAME injection logic with
        // correct analog feel — keyboard and joystick paths are unified.
        if (rocketState.thrusting) {
          // ── Sub-AC 6a-ii: Cone velocity injection ────────────────────────────
          //
          // Replace single-axis Gaussian splat with a 3-ray cone fan behind the
          // nozzle.  Each ray rotates from the central exhaust axis by ±CONE_HALF_ANGLE
          // so the combined plume spreads into a bell-shaped exhaust pattern.
          //
          // Cone geometry:
          //   CONE_HALF_ANGLE  : fan half-width in radians (~17°)
          //   CONE_SPREAD_DIST : UV offset of each splat centre along its own ray,
          //                      widening the plume base at the nozzle exit.
          //   CONE_RAY_RADIUS  : per-ray Gaussian radius — tighter than the old
          //                      single splat (0.015 vs 0.020) so three overlapping
          //                      Gaussians span a similar effective footprint.
          //
          // Force weighting: center 0.55, each wing 0.35 (total ~1.25×).
          // Slightly above 1.0 so the spread cone matches the momentum of the
          // original single splat while distributing it across the fan.
          //
          // Performance: 3 addForces passes when thrusting (was 1).
          // Each pass = one full-screen quad over 256×256 velocity tex (~65k frags).
          // Marginal cost ≈ +0.1 ms per frame — well within the 55fps hard floor.

          const THRUSTER_BASE    = 0.012 * physicsConstants.fidelity; // grid units/step at full power
          // Scale by analog magnitude: keyboard → 1.0 (full), joystick → [0,1] (proportional).
          const THRUSTER_FORCE   = THRUSTER_BASE * rocketState.thrustMagnitude;
          // Sub-AC 5c: cone ray radius scales with thrustMagnitude so a gentle nudge
          // produces a tight, narrow plume and full thrust spreads a wider exhaust fan.
          //   CONE_RAY_RADIUS_MIN (0.008 UV): tight focused plume at lowest thrust
          //   CONE_RAY_RADIUS_MAX (0.018 UV): broadest plume at full thrust (keyboard/full joystick)
          // At thrustMagnitude=0 the outer `if (rocketState.thrusting)` guard prevents entry,
          // so this scaling only operates over the active range [> 0, 1].
          const CONE_RAY_RADIUS_MIN = 0.0092; // +15% wider
          const CONE_RAY_RADIUS_MAX = 0.0207; // +15% wider
          const CONE_RAY_RADIUS  = CONE_RAY_RADIUS_MIN +
            (CONE_RAY_RADIUS_MAX - CONE_RAY_RADIUS_MIN) * rocketState.thrustMagnitude;
          const CONE_HALF_ANGLE  = 0.345;  // +15% wider cone (≈ 20°)
          const CONE_SPREAD_DIST = 0.0115; // +15% wider wing offset

          // Sub-AC 5a: canonical nozzle UV — single source of truth from rocketStore.
          const { x: nozzleX, y: nozzleY } = getThrusterInjectionUV();

          // Sub-AC 6a-i: precomputed exhaust axis from rocketState — no trig here.
          // thrusterFacingX = −sin(angle), thrusterFacingY = −cos(angle)
          const exX = rocketState.thrusterFacingX;
          const exY = rocketState.thrusterFacingY;

          // Cone ray table: [rotation offset from exhaust axis (rad), force weight].
          // Three rays: left wing (−θ), center axis (0), right wing (+θ).
          // Positive rotation = clockwise (screen/UV convention matches rocketState.angle).
          const CONE_RAYS: [number, number][] = [
            [-CONE_HALF_ANGLE, 0.35], // left-wing ray
            [0,                0.55], // central axis (dominant)
            [ CONE_HALF_ANGLE, 0.35], // right-wing ray
          ];

          for (const [rayAngle, weight] of CONE_RAYS) {
            // Rotate central exhaust vector by rayAngle via 2D rotation matrix:
            //   [cosθ  −sinθ] [exX]   [cosθ·exX − sinθ·exY]
            //   [sinθ   cosθ] [exY] = [sinθ·exX + cosθ·exY]
            const cosR = Math.cos(rayAngle);
            const sinR = Math.sin(rayAngle);
            const rayX = cosR * exX - sinR * exY;
            const rayY = sinR * exX + cosR * exY;

            // Splat origin: nozzle exit + small step along this ray.
            // Offsets the wing plumes slightly to the side so the plume base
            // is visually wider than a single centred point injection.
            const splatX = nozzleX + rayX * CONE_SPREAD_DIST;
            const splatY = nozzleY + rayY * CONE_SPREAD_DIST;

            // Velocity vector for this ray: direction × magnitude × per-ray weight.
            const forceX = rayX * THRUSTER_FORCE * weight;
            const forceY = rayY * THRUSTER_FORCE * weight;

            // Inject into velocity field.  swapPingPong after each pass so the
            // next ray reads the already-modified field (rays compose additively).
            const velSrc = getReadTarget(velocity);
            const velDst = getWriteTarget(velocity);
            gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
            gl.useProgram(prog);
            bindTex(prog, "u_velocity", velSrc.texture, 0);
            gl.uniform2f(gl.getUniformLocation(prog, "u_splatPos"),    splatX, splatY);
            gl.uniform2f(gl.getUniformLocation(prog, "u_splatForce"),  forceX, forceY);
            gl.uniform1f(gl.getUniformLocation(prog, "u_splatRadius"), CONE_RAY_RADIUS);
            gl.uniform1f(gl.getUniformLocation(prog, "u_enabled"),     1.0);
            drawQuad(prog);
            swapPingPong(velocity);
          }

          // ── Exhaust contrail dye injection ────────────────────────────────
          // Inject a small dye blob at the nozzle position each thrusting frame.
          // The fluid advection naturally carries it away and the vorticity/
          // confinement makes it swirl and dissipate — a free contrail effect.
          {
            const dyeProg = programs.dyeInject;
            const dyeSrc  = getReadTarget(dye);
            const dyeDst  = getWriteTarget(dye);
            gl.bindFramebuffer(gl.FRAMEBUFFER, dyeDst.fbo);
            gl.useProgram(dyeProg);
            bindTex(dyeProg, "u_dye", dyeSrc.texture, 0);

            const { x: nozzleX, y: nozzleY } = getThrusterInjectionUV();
            // Sub-AC 7b-ii-B: Use active sector palette accent for contrail tint.
            // sectorDyeAccentRef is updated lazily when the sector changes (same
            // frame as display shader palette upload) so no per-frame allocation.
            const [cr, cg, cb] = sectorDyeAccentRef.current;

            // Contrail radius + strength scale with thrust magnitude.
            // Higher strength = more dye injected per frame = longer visible residence.
            const contrailRadius   = 0.008 + 0.008 * rocketState.thrustMagnitude;
            const contrailStrength = 0.65  + 0.30  * rocketState.thrustMagnitude;

            gl.uniform2f(gl.getUniformLocation(dyeProg, "u_center"),   nozzleX, nozzleY);
            gl.uniform3f(gl.getUniformLocation(dyeProg, "u_color"),    cr, cg, cb);
            gl.uniform1f(gl.getUniformLocation(dyeProg, "u_radius"),   contrailRadius);
            gl.uniform1f(gl.getUniformLocation(dyeProg, "u_strength"), contrailStrength);
            drawQuad(dyeProg);
            swapPingPong(dye);
          }
        }
      }

      // ── Stage 6: Divergence ───────────────────────────────────────────────
      // Overwrites divergence.fbo unconditionally — safe after Stage 5.5 borrow.
      {
        const prog = programs.divergence;
        gl.bindFramebuffer(gl.FRAMEBUFFER, divergence.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", getReadTarget(velocity).texture, 0);
        gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
        gl.uniform1f(gl.getUniformLocation(prog, "u_halfRdx"), 0.5 * rdx);
        drawQuad(prog);
      }

      // ── Stage 7: Pressure solve (Jacobi ×30) ─────────────────────────────
      {
        const prog = programs.pressure;
        gl.bindFramebuffer(gl.FRAMEBUFFER, getReadTarget(pressure).fbo);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);

        for (let i = 0; i < PRESSURE_ITERATIONS; i++) {
          const src = getReadTarget(pressure);
          const dst = getWriteTarget(pressure);
          gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
          gl.useProgram(prog);
          bindTex(prog, "u_pressure", src.texture, 0);
          bindTex(prog, "u_divergence", divergence.texture, 1);
          gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
          gl.uniform1f(gl.getUniformLocation(prog, "u_alpha"), -(dx * dx));
          gl.uniform1f(gl.getUniformLocation(prog, "u_rBeta"), 0.25);
          drawQuad(prog);
          swapPingPong(pressure);
        }
      }

      // ── Stage 8: Gradient subtraction ────────────────────────────────────
      {
        const prog = programs.gradSubtract;
        const velSrc = getReadTarget(velocity);
        const velDst = getWriteTarget(velocity);
        gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", velSrc.texture, 0);
        bindTex(prog, "u_pressure", getReadTarget(pressure).texture, 1);
        gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
        gl.uniform1f(gl.getUniformLocation(prog, "u_halfRdx"), 0.5 * rdx);
        drawQuad(prog);
        swapPingPong(velocity);
      }

      // ── Stage 9: Dye advection ────────────────────────────────────────────
      // Sub-AC 3a: DYE_DISSIPATION=0.9992 → food-colouring-in-glycerin persistence.
      {
        const prog = programs.advectDye;
        const dyeSrc = getReadTarget(dye);
        const dyeDst = getWriteTarget(dye);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dyeDst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_dye", dyeSrc.texture, 0);
        bindTex(prog, "u_velocity", getReadTarget(velocity).texture, 1);
        gl.uniform2f(gl.getUniformLocation(prog, "u_texelSize"), texelX, texelY);
        gl.uniform1f(gl.getUniformLocation(prog, "u_dt"), dt);
        gl.uniform1f(gl.getUniformLocation(prog, "u_dissipation"), DYE_DISSIPATION);
        drawQuad(prog);
        swapPingPong(dye);
      }

      // ── Stage 9b: Auto-band dye injection ────────────────────────────────
      // Sub-AC 3b: Injects dye at 6 anchor-site positions every frame.
      //
      // Maintains continuous dense blobs matching Jovian atmospheric zones:
      //   Cool belts (mahogany) at polar and subtropical latitudes
      //   Warm zones (ochre-cream) at temperate latitudes
      //   Warm storm (amber) at equatorial/GRS position
      //
      // Radius 0.10 UV → each blob is an atmospheric band, not a point.
      // Strength 0.45 → saturated core, natural mixing at band edges.
      // Running every frame replenishes dye advected away by velocity field.
      {
        const prog = programs.dyeBandInject;
        const dyeSrc = getReadTarget(dye);
        const dyeDst = getWriteTarget(dye);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dyeDst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_dye", dyeSrc.texture, 0);
        // Reuse ANCHOR_POSITIONS from velocity anchor sites (same UV coords)
        gl.uniform2fv(gl.getUniformLocation(prog, "u_centers"), ANCHOR_POSITIONS);
        // Sub-AC 7b-ii-B: Use sector palette-derived band colors instead of
        // hardcoded Jovian palette.  sectorAnchorDyeColorsRef is lazily updated
        // on sector change — same cache as the display shader stop data.
        gl.uniform3fv(gl.getUniformLocation(prog, "u_colors"),  sectorAnchorDyeColorsRef.current);
        gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),   AUTO_DYE_RADIUS);
        gl.uniform1f(gl.getUniformLocation(prog, "u_strength"), AUTO_DYE_STRENGTH);
        drawQuad(prog);
        swapPingPong(dye);
      }

      // ── Stage 9c: User pointer dye injection ──────────────────────────────
      // Sub-AC 3b: Inject dense dye blob at pointer position when active.
      //
      // Radius 0.065 UV → thick, bold stroke (food-colouring-in-glycerin feel).
      // Strength 0.78 → near-saturated core, immediately visible on first touch.
      // Color: warm amber (GRS storm tone) — consistent with Jovian palette.
      {
        const ptr = pointerRef.current;
        if (ptr.active) {
          const prog = programs.dyeInject;
          const dyeSrc = getReadTarget(dye);
          const dyeDst = getWriteTarget(dye);
          gl.bindFramebuffer(gl.FRAMEBUFFER, dyeDst.fbo);
          gl.useProgram(prog);
          bindTex(prog, "u_dye", dyeSrc.texture, 0);
          gl.uniform2f(gl.getUniformLocation(prog, "u_center"),   ptr.x, ptr.y);
          // Sub-AC 7b-ii-B: Position-mapped dye blended toward sector palette
          // accent.  The position-mapping retains spatial variety (luma varies
          // with cursor position so the display palette ramp is fully explored),
          // while tinting toward the sector accent hue so the pointer strokes
          // visually belong to the current sector's color theme.
          //
          // Blend: 50 % position-map + 50 % sector accent.
          const [acR, acG, acB] = sectorDyeAccentRef.current;
          const posR = 0.45 + ptr.x * 0.50;
          const posG = 0.25 + ptr.y * 0.35;
          const posB = 0.55 - ptr.x * 0.45;
          const dyeR = posR * 0.5 + acR * 0.5;
          const dyeG = posG * 0.5 + acG * 0.5;
          const dyeB = posB * 0.5 + acB * 0.5;
          gl.uniform3f(gl.getUniformLocation(prog, "u_color"),    dyeR, dyeG, dyeB);
          gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),   USER_DYE_RADIUS);
          gl.uniform1f(gl.getUniformLocation(prog, "u_strength"), USER_DYE_STRENGTH);
          drawQuad(prog);
          swapPingPong(dye);
        }
      }

      // ── Stage 9c-ii: Short-tap fluid injection burst (Sub-AC 7a-ii) ─────────
      // Triggered when a touch lifts in < TAP_DURATION_THRESHOLD_MS (200 ms).
      // onTouchEnd sets tapInjectRef.framesLeft = TAP_BURST_FRAMES; this block
      // counts down and injects for that many frames, then clears active.
      //
      // Two passes per burst frame:
      //   Pass A — Dye injection at tap UV position.  Radius × 1.5 wider than
      //            drag strokes so a brief tap produces a visible colour puff.
      //   Pass B — Outward radial velocity burst at same position.  Pushes
      //            surrounding fluid away (fountain effect) that is physically
      //            distinct from the drag-along injection.
      //
      // UV coordinates: tapInjectRef stores the initial contact UV already
      // mapped from CSS pixels by onTouchStart (same mapping as pointer drag).
      {
        const tap = tapInjectRef.current;
        if (tap.active && tap.framesLeft > 0) {
          tap.framesLeft -= 1;
          if (tap.framesLeft <= 0) tap.active = false;

          // Pass A: inject dye puff at tap UV position
          {
            const prog = programs.dyeInject;
            const dyeSrc = getReadTarget(dye);
            const dyeDst = getWriteTarget(dye);
            gl.bindFramebuffer(gl.FRAMEBUFFER, dyeDst.fbo);
            gl.useProgram(prog);
            bindTex(prog, "u_dye", dyeSrc.texture, 0);
            gl.uniform2f(gl.getUniformLocation(prog, "u_center"),   tap.x, tap.y);
            // Sub-AC 7b-ii-B: Same sector-palette tint blend as drag injection
            // (Stage 9c) so taps blend naturally with strokes in the same region.
            const [tacR, tacG, tacB] = sectorDyeAccentRef.current;
            const tapPosR = 0.45 + tap.x * 0.50;
            const tapPosG = 0.25 + tap.y * 0.35;
            const tapPosB = 0.55 - tap.x * 0.45;
            const tapDyeR = tapPosR * 0.5 + tacR * 0.5;
            const tapDyeG = tapPosG * 0.5 + tacG * 0.5;
            const tapDyeB = tapPosB * 0.5 + tacB * 0.5;
            gl.uniform3f(gl.getUniformLocation(prog, "u_color"),    tapDyeR, tapDyeG, tapDyeB);
            gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),   USER_DYE_RADIUS * 1.5);
            gl.uniform1f(gl.getUniformLocation(prog, "u_strength"), USER_DYE_STRENGTH);
            drawQuad(prog);
            swapPingPong(dye);
          }

          // Pass B: outward radial velocity burst centred on tap UV position
          {
            const prog = programs.velRadialInject;
            const velSrc = getReadTarget(velocity);
            const velDst = getWriteTarget(velocity);
            gl.bindFramebuffer(gl.FRAMEBUFFER, velDst.fbo);
            gl.useProgram(prog);
            bindTex(prog, "u_velocity", velSrc.texture, 0);
            gl.uniform2f(gl.getUniformLocation(prog, "u_center"),    tap.x, tap.y);
            gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),    RADIAL_INJECT_RADIUS * 2.0);
            gl.uniform1f(gl.getUniformLocation(prog, "u_magnitude"), STATIC_INJECT_FORCE * 1.5);
            drawQuad(prog);
            swapPingPong(velocity);
          }
        }
      }

      // ── Stage 9d: Right-click / long-press erase (dye only) ─────────────
      // Sub-AC 6b/6c-ii: Velocity modifications (velDamp + velRadialSuck) were
      // moved to Stage 5.6 so they run before the pressure solve (Sub-AC 6c-iii).
      // Only the dye stamp remains here — it operates on the dye buffer which is
      // written after gradient subtraction, so post-solve placement is correct.
      //
      // Pass A — Dye stamp: inject near-black to zero color in erase region.
      //
      // erase.active stays true from pointerdown(button=2) → pointerup/leave,
      // so this pass runs continuously for the full duration of the hold.
      {
        const erase = eraseRef.current;
        if (erase.active) {
          // Pass A: stamp black dye to remove color
          const prog = programs.dyeInject;
          const dyeSrc = getReadTarget(dye);
          const dyeDst = getWriteTarget(dye);
          gl.bindFramebuffer(gl.FRAMEBUFFER, dyeDst.fbo);
          gl.useProgram(prog);
          bindTex(prog, "u_dye", dyeSrc.texture, 0);
          gl.uniform2f(gl.getUniformLocation(prog, "u_center"),   erase.x, erase.y);
          gl.uniform3f(gl.getUniformLocation(prog, "u_color"),    0.0, 0.0, 0.0);
          gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),   0.08);
          gl.uniform1f(gl.getUniformLocation(prog, "u_strength"), 0.92);
          drawQuad(prog);
          swapPingPong(dye);
        }
      }

      // (Stage 9e removed — double-tap vacuum sink velocity splats moved to Stage 5.6
      //  so they apply before the pressure solve per Sub-AC 6c-iii.)

      // ── Sub-AC 4a + 4b: Rocket fluid-density sampling + gradient ────────────────
      //
      // Sub-AC 4a: Samples a single RGBA32F texel from the dye read target at
      // the rocket's current UV position.  Converts R/G/B to BT.601 luma and
      // stores the result in rocketState.localDensity ∈ [0, 1].
      //
      // Sub-AC 4b: Also samples 4 neighbour pixels (±DENSITY_GRAD_STEP texels
      // in X and Y) to compute a central-difference density gradient:
      //   gx = (lumaRight − lumaLeft) / (2 × DENSITY_GRAD_STEP)
      //   gy = (lumaUp    − lumaDown) / (2 × DENSITY_GRAD_STEP)
      // Stored in rocketState.densityGradX / densityGradY.  Read each frame
      // by RocketOverlay to apply the pressure-drift force:
      //   vx -= PRESSURE_DRIFT_K × FIDELITY × densityGradX
      //   vy -= PRESSURE_DRIFT_K × FIDELITY × densityGradY
      // (negative gradient → repulsion from bright high-density zones)
      //
      // PERFORMANCE:
      //   5 readPixels calls × 1 pixel each = 5 GPU→CPU sync stalls per sample.
      //   Fires every DENSITY_SAMPLE_INTERVAL=4 frames → ~15 Hz.
      //   Cost ≈ 0.2–0.5 ms total per sample interval (negligible at 16.7 ms budget).
      //
      // COORDINATE MAPPING (UV → texel):
      //   rocketState.x ∈ [0,1] → tx = floor(x × simW), clamped to [0, simW-1]
      //   rocketState.y ∈ [0,1] → ty = floor(y × simH), clamped to [0, simH-1]
      //   (Y origin: WebGL bottom-left matches UV convention)
      //
      // LUMA FORMULA (BT.601):
      //   L = 0.299·R + 0.587·G + 0.114·B  — clamped to [0, 1]
      {
        densityFrameCounterRef.current += 1;
        if (densityFrameCounterRef.current >= DENSITY_SAMPLE_INTERVAL) {
          densityFrameCounterRef.current = 0;

          // Lazy-allocate a 5-pixel RGBA read buffer (5 × 4 floats = 80 bytes).
          // Layout: [center(0..3), right(4..7), left(8..11), up(12..15), down(16..19)]
          if (!densityPixBufRef.current || densityPixBufRef.current.length < 20) {
            densityPixBufRef.current = new Float32Array(20);
          }
          const dpBuf = densityPixBufRef.current;

          // Map rocket UV position to dye texture texel coordinates.
          const tx = Math.max(0, Math.min(simW - 1, Math.floor(rocketState.x * simW)));
          const ty = Math.max(0, Math.min(simH - 1, Math.floor(rocketState.y * simH)));

          // Gradient sample step (texels). 4 texels at 256-wide sim ≈ 1.6% UV.
          // Large enough for a meaningful gradient; small enough to stay local.
          const DENSITY_GRAD_STEP = 4;

          // Neighbour texel coordinates — clamped so we never read outside the texture.
          const txR = Math.min(simW - 1, tx + DENSITY_GRAD_STEP);
          const txL = Math.max(0, tx - DENSITY_GRAD_STEP);
          const tyU = Math.min(simH - 1, ty + DENSITY_GRAD_STEP);
          const tyD = Math.max(0, ty - DENSITY_GRAD_STEP);

          const dyeReadFbo = getReadTarget(dye).fbo;
          gl.bindFramebuffer(gl.FRAMEBUFFER, dyeReadFbo);

          // Read center + 4 neighbour pixels (5 sequential single-pixel reads).
          // Using gl.readPixels with byte-offset parameter (WebGL2 BYTES_PER_ELEMENT).
          gl.readPixels(tx,  ty,  1, 1, gl.RGBA, gl.FLOAT, dpBuf,  0); // center
          gl.readPixels(txR, ty,  1, 1, gl.RGBA, gl.FLOAT, dpBuf,  4); // right
          gl.readPixels(txL, ty,  1, 1, gl.RGBA, gl.FLOAT, dpBuf,  8); // left
          gl.readPixels(tx,  tyU, 1, 1, gl.RGBA, gl.FLOAT, dpBuf, 12); // up
          gl.readPixels(tx,  tyD, 1, 1, gl.RGBA, gl.FLOAT, dpBuf, 16); // down

          // BT.601 luma helper — clamp to [0,1] for RGBA32F overflow safety.
          const luma = (off: number) =>
            Math.max(0, Math.min(1,
              0.299 * dpBuf[off] + 0.587 * dpBuf[off + 1] + 0.114 * dpBuf[off + 2]
            ));

          const lumaCenter = luma(0);
          const lumaRight  = luma(4);
          const lumaLeft   = luma(8);
          const lumaUp     = luma(12);
          const lumaDown   = luma(16);

          // Sub-AC 4a: store local density at rocket position.
          rocketState.localDensity = lumaCenter;

          // Sub-AC 4b: central-difference gradient (luma per texel).
          // Dividing by 2 × DENSITY_GRAD_STEP normalises to "luma change per texel".
          // If left/right clamped to same texel, gx = 0 — no spurious edge forces.
          const twoStep = 2 * DENSITY_GRAD_STEP;
          rocketState.densityGradX = (lumaRight - lumaLeft) / twoStep;
          rocketState.densityGradY = (lumaUp    - lumaDown) / twoStep;

          // ── Fluid velocity coupling: read velocity at rocket position ──────────
          // Sample the velocity FBO (R=vx, G=vy) at the rocket's UV location.
          // These raw simulation-unit values are stored in rocketState.fluidVx/vy
          // and applied in RocketOverlay as a fluid-current drag/carry force.
          {
            const velReadFbo = getReadTarget(velocity).fbo;
            gl.bindFramebuffer(gl.FRAMEBUFFER, velReadFbo);
            if (!densityPixBufRef.current || densityPixBufRef.current.length < 20) {
              densityPixBufRef.current = new Float32Array(20);
            }
            const velBuf = densityPixBufRef.current;
            gl.readPixels(tx, ty, 1, 1, gl.RGBA, gl.FLOAT, velBuf, 0);
            // R=vx, G=vy — clamp to reasonable range to prevent runaway coupling
            rocketState.fluidVx = Math.max(-50, Math.min(50, velBuf[0]));
            rocketState.fluidVy = Math.max(-50, Math.min(50, velBuf[1]));
          }

          // Restore viewport and unbind FBO before continuing.
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, simW, simH);
        }
      }

      // ── Sub-AC 9a-ii: Pressure field readback at bounding sample points ───────
      //
      // Reads the Poisson-solved scalar pressure value (R channel of RGBA16F) from
      // the pressure FBO at each of the BOUNDING_SAMPLE_COUNT (13) UV sample points
      // computed by getRocketBoundingSamples().  Results are stored as a flat
      // Float32Array in rocketStore.pressureSamples[0..BOUNDING_SAMPLE_COUNT-1].
      //
      // Fires on the same cadence as the density readback above
      // (every DENSITY_SAMPLE_INTERVAL frames ≈ 15 Hz at 60 fps).
      //
      // PERFORMANCE:
      //   13 readPixels calls × 1 pixel each, all on the same already-bound FBO.
      //   After the first readPixels stalls the GPU pipeline, subsequent calls on
      //   the same framebuffer are cheaper (pipeline already flushed).
      //   Total extra cost per sample tick ≈ 0.3–0.8 ms — within the 16.7 ms budget.
      //
      // COORDINATE MAPPING (UV → texel):
      //   pt.x ∈ [0,1] → tx = clamp(floor(pt.x × simW), 0, simW-1)
      //   pt.y ∈ [0,1] → ty = clamp(floor(pt.y × simH), 0, simH-1)
      //   (WebGL bottom-left origin matches UV [0,1]² convention.)
      //
      // PRESSURE CHANNEL:
      //   The pressure field is packed into the R channel of the RGBA16F texture
      //   (see framebuffers.ts field layout comment).  pressureSamples[i] = R value
      //   = Poisson-solved pressure scalar at that UV location.
      //   Range: (−∞, +∞) — positive in high-pressure regions (bow wave ahead of
      //   rocket), negative in low-pressure wake regions (behind rocket).
      {
        // Fire on the same tick as density readback: when the density counter just
        // reset to 0 we are exactly at the sample interval boundary.
        if (densityFrameCounterRef.current === 0) {
          // Lazy-allocate the pixel buffer: BOUNDING_SAMPLE_COUNT texels × 4 floats.
          if (
            !pressurePixBufRef.current ||
            pressurePixBufRef.current.length < BOUNDING_SAMPLE_COUNT * 4
          ) {
            pressurePixBufRef.current = new Float32Array(BOUNDING_SAMPLE_COUNT * 4);
          }
          const pBuf = pressurePixBufRef.current;

          // Bind the pressure READ target FBO once — all 13 samples use the same FBO.
          const pressureReadFbo = getReadTarget(pressure).fbo;
          gl.bindFramebuffer(gl.FRAMEBUFFER, pressureReadFbo);

          // Get the current bounding sample UV positions (mutated in-place, zero alloc).
          const samples = getRocketBoundingSamples();

          for (let i = 0; i < BOUNDING_SAMPLE_COUNT; i++) {
            const pt = samples[i];

            // UV → texel coordinate, clamped to valid texture bounds.
            const tx = Math.max(0, Math.min(simW - 1, Math.floor(pt.x * simW)));
            const ty = Math.max(0, Math.min(simH - 1, Math.floor(pt.y * simH)));

            // Read 1 pixel (RGBA) into the slot for this sample point.
            // pBuf layout: [R0, G0, B0, A0, R1, G1, B1, A1, ...]
            gl.readPixels(tx, ty, 1, 1, gl.RGBA, gl.FLOAT, pBuf, i * 4);

            // Extract scalar pressure from R channel — only R holds pressure data.
            // Guard against NaN/Inf from a pathological pressure state.
            const p = pBuf[i * 4];
            pressureSamples[i] = isFinite(p) ? p : 0;
          }

          // Unbind FBO and restore viewport.
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, simW, simH);
        }
      }

      // ── Sub-AC 2b-iii-C: CPU-side NaN / blow-up detection ───────────────────
      // Fires every NAN_CHECK_INTERVAL frames.  Reads 4 scattered pixels from the
      // velocity FBO (16 floats total) to detect NaN, Inf, or extreme magnitudes.
      // At 60 fps this adds one GPU→CPU readback per second — acceptable cost.
      //
      // Recovery: if blow-up detected, zero both velocity ping-pong FBOs using
      // gl.clearBufferfv so the simulation continues from a clean (zero) state.
      // This is a last-resort path; the GPU-side guards in CONFINEMENT_FRAG,
      // ADVECT_VELOCITY_FRAG, and GRAD_SUBTRACT_FRAG should catch per-cell NaN
      // before it can spread to the whole field.
      {
        nanFrameCounterRef.current += 1;
        if (nanFrameCounterRef.current >= NAN_CHECK_INTERVAL) {
          nanFrameCounterRef.current = 0;

          // Allocate the pixel buffer once and reuse it.
          if (!nanPixelBufRef.current) {
            nanPixelBufRef.current = new Float32Array(4 * 4); // 4 pixels × RGBA
          }
          const pixBuf = nanPixelBufRef.current;

          // Bind the velocity READ target FBO and sample 4 scattered pixels.
          const velRead = getReadTarget(velocity);
          gl.bindFramebuffer(gl.FRAMEBUFFER, velRead.fbo);
          gl.viewport(0, 0, simW, simH);

          // Sample 4 positions: top-left, top-right, bottom-left, center
          const sampleX = [1,          simW - 2, 1,          simW >> 1];
          const sampleY = [simH - 2,   simH - 2, 1,          simH >> 1];
          let blowUp = false;
          for (let s = 0; s < 4 && !blowUp; s++) {
            const pOff = s * 4; // offset into pixBuf
            gl.readPixels(sampleX[s], sampleY[s], 1, 1, gl.RGBA, gl.FLOAT, pixBuf, pOff);
            const vx = pixBuf[pOff];
            const vy = pixBuf[pOff + 1];
            if (!isFinite(vx) || !isFinite(vy) ||
                Math.abs(vx) > VEL_BLOW_UP_THRESHOLD ||
                Math.abs(vy) > VEL_BLOW_UP_THRESHOLD) {
              blowUp = true;
            }
          }

          // Restore viewport to simulation dimensions (changed by display stage below).
          gl.viewport(0, 0, simW, simH);

          if (blowUp) {
            // Zero both velocity ping-pong buffers so the solver restarts cleanly.
            // clearBufferfv works on RGBA32F FBOs (requires EXT_color_buffer_float,
            // which is required for the simulation to run at all).
            const clearZero = new Float32Array([0, 0, 0, 1]);
            for (const tgt of velocity.targets) {
              gl.bindFramebuffer(gl.FRAMEBUFFER, tgt.fbo);
              gl.clearBufferfv(gl.COLOR, 0, clearZero);
            }
            if (process.env.NODE_ENV !== "production") {
              console.warn(
                `[FluidSim] Velocity blow-up detected at speed index ${speedIndexRef.current}` +
                ` (${DRIFT_SPEED_MULTIPLIERS[speedIndexRef.current]}×). Field reset to zero.`
              );
            }
          }

          // Unbind FBO — display stage binds null itself, but be explicit.
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
      }

      } // end if (!isGameFrozen()) — simulation stages 1–9

      // ── Stage 10: Display ─────────────────────────────────────────────────
      // Palette tonemapping + velocity shimmer. GPU bilinear upscale to viewport.
      //
      // AC 203: Three-pass post-process pipeline
      //   Pass 1 — Render fluid display into sceneTarget FBO (not screen).
      //   Pass 2 — Radial blur: sceneTarget.texture → blurTarget FBO.
      //   Pass 3 — Chromatic aberration: blurTarget.texture → screen.
      //
      // Falls back to direct-to-screen when post-process targets unavailable.
      {
        const handle = canvasHandleRef.current;
        const screenW = handle?.width ?? simW;
        const screenH = handle?.height ?? simH;

        // ── AC 203 Pass 1: determine output FBO ───────────────────────────────
        // If post-process pipeline is active, render display shader into the
        // scene FBO so Passes 2/3 can read it.  Otherwise fall back to screen.
        const sceneTarget = ppSceneTargetRef.current;
        const outputFbo   = sceneTarget ? sceneTarget.fbo : null;

        gl.bindFramebuffer(gl.FRAMEBUFFER, outputFbo);
        gl.viewport(0, 0, screenW, screenH);

        const prog = programs.display;
        gl.useProgram(prog);
        bindTex(prog, "u_dye", getReadTarget(dye).texture, 0);
        bindTex(prog, "u_velocity", getReadTarget(velocity).texture, 1);
        gl.uniform1i(gl.getUniformLocation(prog, "u_palette"), paletteRef.current);
        gl.uniform1f(gl.getUniformLocation(prog, "u_time"), t);

        // ── Sub-AC 7b-ii-A: Sector palette uniform upload ─────────────────────
        // Lazily recompute palette stop data when the active sector changes;
        // upload the cached flat RGB array + stop count every frame.
        //
        // sectorSeed() is a cheap pure function — safe to call each frame just
        // for the cache-validity comparison.  sectorPaletteFromCoords() is only
        // called when the sector actually changes (normally once per warp).
        {
          const targetSeed = sectorSeed(
            _fluidActiveSectorCol,
            _fluidActiveSectorRow,
          );
          if (sectorPaletteUploadedSeedRef.current !== targetSeed) {
            // Sector changed — recompute palette and flatten stops into Float32Array.
            const pal = sectorPaletteFromCoords(
              _fluidActiveSectorCol,
              _fluidActiveSectorRow,
            );
            sectorPaletteStopCountRef.current = pal.count;
            const buf = sectorPaletteStopsRef.current;
            for (let si = 0; si < pal.count; si++) {
              const stop = pal.stops[si];
              buf[si * 3]     = stop.r;
              buf[si * 3 + 1] = stop.g;
              buf[si * 3 + 2] = stop.b;
            }
            sectorPaletteUploadedSeedRef.current = targetSeed;

            // ── Sub-AC 7b-iii: Notify UI components of sector palette change ─────
            // Updates CSS custom properties on :root and fans out to all
            // subscribed React components (HUD, sector labels, dock overlays).
            notifySectorAccentChange(
              _fluidActiveSectorCol,
              _fluidActiveSectorRow,
            );

            // ── Sub-AC 7b-ii-B: Update dye tint colors from sector palette ──────
            // Cache accent + derived band colors so dye injection picks them up
            // immediately on the same frame the sector changes.
            //
            // Accent: palette.accent is the mid-bright highlight stop — use as the
            // primary "warm" hue for exhaust contrail and pointer injection.
            sectorDyeAccentRef.current = [
              pal.accent.r,
              pal.accent.g,
              pal.accent.b,
            ];

            // Band colors: 6 anchor sites get dark/light/dark/accent/dark/light
            // pattern derived from the sector palette stops, matching the
            // atmospheric band structure of the existing Jovian layout.
            //
            // stop[0]       → background / darkest  (cool belt analogue)
            // stop[n-1]     → lightest               (warm zone analogue)
            // palette.accent → mid-bright highlight  (GRS storm analogue)
            const darkStop  = pal.stops[0];
            const lightStop = pal.stops[pal.count - 1];
            const accentCol = pal.accent;
            const adc = sectorAnchorDyeColorsRef.current;
            // Site 0 — north polar cap:       dark (belt)
            adc[0]  = darkStop.r;  adc[1]  = darkStop.g;  adc[2]  = darkStop.b;
            // Site 1 — north temperate jet:   light (zone)
            adc[3]  = lightStop.r; adc[4]  = lightStop.g; adc[5]  = lightStop.b;
            // Site 2 — north subtropical:     dark (belt)
            adc[6]  = darkStop.r;  adc[7]  = darkStop.g;  adc[8]  = darkStop.b;
            // Site 3 — equatorial/GRS zone:   accent (storm highlight)
            adc[9]  = accentCol.r; adc[10] = accentCol.g; adc[11] = accentCol.b;
            // Site 4 — south subtropical:     dark (belt)
            adc[12] = darkStop.r;  adc[13] = darkStop.g;  adc[14] = darkStop.b;
            // Site 5 — south temperate/polar: light (zone)
            adc[15] = lightStop.r; adc[16] = lightStop.g; adc[17] = lightStop.b;
          }

          gl.uniform3fv(
            gl.getUniformLocation(prog, "u_sectorPaletteStops"),
            sectorPaletteStopsRef.current,
          );
          gl.uniform1i(
            gl.getUniformLocation(prog, "u_sectorPaletteStopCount"),
            sectorPaletteStopCountRef.current,
          );
          // Disable sector palette mode — global indexed palette (u_palette /
          // P key) controls all sectors uniformly. No per-sector color override.
          gl.uniform1i(
            gl.getUniformLocation(prog, "u_useSectorPalette"),
            0,
          );
        }

        // ── Sub-AC 2b: UV warp displacement uniforms ──────────────────────────
        // Upload the displacement field parameters every frame.
        // When _fluidWarpIntensity == 0.0 the shader takes a fast path (branch
        // on u_warp_intensity > WARP_EPSILON) so there is zero extra cost at idle.
        //
        // u_warp_origin    — focal point in UV [0,1]² (rocket position at warp)
        // u_warp_intensity — displacement magnitude; 0 = no warp (default)
        // u_warp_sigma     — Gaussian falloff width; larger = wider warp cone
        {
          const warpOriginLoc    = gl.getUniformLocation(prog, "u_warp_origin");
          const warpIntensityLoc = gl.getUniformLocation(prog, "u_warp_intensity");
          const warpSigmaLoc     = gl.getUniformLocation(prog, "u_warp_sigma");

          if (warpOriginLoc)    gl.uniform2f(warpOriginLoc,    _fluidWarpOriginX, _fluidWarpOriginY);
          if (warpIntensityLoc) gl.uniform1f(warpIntensityLoc, _fluidWarpIntensity);
          if (warpSigmaLoc)     gl.uniform1f(warpSigmaLoc,     _fluidWarpSigma);
        }

        drawQuad(prog);

        // ── AC 203 Pass 2: Radial blur — sceneTarget.texture → blurTarget FBO ──
        // Applies multi-sample zoom blur along the radial direction, producing
        // the "warp-speed tunnel" stretch during sector transitions.
        // u_effect = _fluidWarpIntensity: 0 = passthrough, 1 = full blur.
        //
        // Pass 2 only runs when the full post-process pipeline is available.
        // Falls back gracefully to no-op when blurTarget/blurProg are null.
        const blurTarget  = ppBlurTargetRef.current;
        const blurProg    = ppBlurProgRef.current;
        const chromaProg  = ppChromaProgRef.current;
        const ppQuad      = ppQuadRef.current;

        if (sceneTarget && blurTarget && blurProg && chromaProg && ppQuad) {
          // ── AC 203 Pass 2: Radial blur → blurTarget FBO ─────────────────
          renderPostProcessToFbo(
            gl,
            blurProg,
            ppQuad,
            sceneTarget.texture,
            blurTarget.fbo,
            screenW,
            screenH,
            t,
            _fluidWarpIntensity,
          );

          // ── AC 203 Pass 3: Chromatic aberration → screen ─────────────────
          // Reads from blurTarget.texture (the radially-blurred result) and
          // applies per-channel UV splits, then outputs to the screen canvas.
          // u_effect drives aberration magnitude: 0 = passthrough, 1 = full split.
          renderPostProcessComposite(
            gl,
            chromaProg,
            ppQuad,
            blurTarget.texture,
            screenW,
            screenH,
            t,
            _fluidWarpIntensity,
          );
        }
        // When post-process pipeline is unavailable, drawQuad(prog) already
        // rendered directly to screen (outputFbo = null) above — no further action.
      }

      // ── Sub-AC 2a-iii-B: Fluid-dissolve composite pass ───────────────────────
      //
      // Two-step pass active only during dock/undock transitions (progress > 0):
      //
      //   Pass A — Render fluid-dissolve composite to dispersalTarget FBO:
      //     Binds the live fluid simulation dye texture as u_dye (TEXTURE0).
      //     The FLUID_DISSOLVE_FRAG_SRC shader combines the ink-density threshold
      //     sweep (driven by dye luminance) with the geometric radial wave-front
      //     fallback, producing an organic alpha-masked dispersal layer whose
      //     shape follows the actual fluid flow patterns.
      //
      //   Pass B — Composite dispersalTarget texture → screen:
      //     Reads the dispersalTarget.texture via a passthrough PostProcess
      //     composite, with premultiplied-alpha blending enabled so the dispersal
      //     layer floats above the existing fluid sim output without replacing it.
      //     u_effect = 0 → COMPOSITE_FRAG_SRC is a simple passthrough.
      //
      // Falls back gracefully when any resource is unavailable — transition still
      // works via the OverlayGLCanvas basic dissolve (Sub-AC 2a-ii, z-28).
      //
      // GL state contract:
      //   - Enters with gl.bindFramebuffer == null (screen), blending disabled.
      //   - Exits  with gl.bindFramebuffer == null (screen), blending disabled.
      //   - Restores active texture unit to TEXTURE0 after pass.
      {
        const dissolveProgress = dissolveProgressRef.current;
        const fluidDispersalProg = fluidDispersalProgRef.current;
        const dispersalTarget    = dispersalTargetRef.current;
        const dispersalVbo       = dispersalQuadVboRef.current;
        const ppQuad             = ppQuadRef.current;
        const gpu                = stateRef.current?.gpu;
        // Recompute screen dimensions (canvasHandleRef is always accessible here).
        const canvasHandle2 = canvasHandleRef.current;
        const screenW       = canvasHandle2?.width  ?? gl.drawingBufferWidth;
        const screenH       = canvasHandle2?.height ?? gl.drawingBufferHeight;

        if (
          dissolveProgress > 0.001 &&
          fluidDispersalProg &&
          dispersalTarget &&
          dispersalVbo &&
          gpu
        ) {
          const dyeTexture = getReadTarget(gpu.dye).texture;
          const origin     = dissolveOriginRef.current;

          // ── Pass A: Fluid-dissolve composite → dispersalTarget FBO ─────────
          //
          // Bind the dispersal FBO and clear it — RGBA8, same dimensions as the
          // viewport (content panel = full-screen overlay at fixed inset:0).
          gl.bindFramebuffer(gl.FRAMEBUFFER, dispersalTarget.fbo);
          gl.viewport(0, 0, dispersalTarget.width, dispersalTarget.height);
          gl.clearColor(0.0, 0.0, 0.0, 0.0);
          gl.clear(gl.COLOR_BUFFER_BIT);

          gl.useProgram(fluidDispersalProg.program);

          // Bind fluid simulation dye texture to TEXTURE0 as u_dye.
          // The dye texture is RGBA32F (or RGBA16F) from fluidPingPong; the
          // shader reads RGB for ink colour and computes perceptual luminance
          // as the ink-density signal for the threshold sweep.
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, dyeTexture);
          if (fluidDispersalProg.uniforms.u_dye !== null) {
            gl.uniform1i(fluidDispersalProg.uniforms.u_dye, 0);
          }

          // Standard overlay uniforms.
          if (fluidDispersalProg.uniforms.u_time !== null) {
            gl.uniform1f(fluidDispersalProg.uniforms.u_time, t);
          }
          if (fluidDispersalProg.uniforms.u_resolution !== null) {
            gl.uniform2f(
              fluidDispersalProg.uniforms.u_resolution,
              dispersalTarget.width,
              dispersalTarget.height,
            );
          }
          if (fluidDispersalProg.uniforms.u_progress !== null) {
            gl.uniform1f(fluidDispersalProg.uniforms.u_progress, dissolveProgress);
          }

          // Dissolve-specific uniforms.
          if (fluidDispersalProg.uniforms.u_dissolve !== null) {
            gl.uniform1f(fluidDispersalProg.uniforms.u_dissolve, dissolveProgress);
          }
          if (fluidDispersalProg.uniforms.u_dock_origin !== null) {
            // origin.x/y are already in UV [0,1]² (bottom-left convention),
            // matching the overlay vertex shader's UV output.
            gl.uniform2f(
              fluidDispersalProg.uniforms.u_dock_origin,
              origin.x,
              origin.y,
            );
          }

          // Draw the fullscreen quad.
          // The fluid-dissolve shader uses a_position (overlay convention);
          // we bind the dispersalVbo and set up the attribute manually.
          // Unbind any VAO first to avoid contaminating the sim quad's state.
          gl.bindVertexArray(null);
          const posLoc = fluidDispersalProg.attribs.a_position;
          if (posLoc >= 0) {
            gl.bindBuffer(gl.ARRAY_BUFFER, dispersalVbo);
            gl.enableVertexAttribArray(posLoc);
            gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

            // Dispersal FBO write: no blending needed — writing to a cleared FBO.
            gl.disable(gl.BLEND);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

            // Clean up attribute state before leaving this block.
            gl.disableVertexAttribArray(posLoc);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
          }
          gl.useProgram(null);

          // ── Pass B: Composite dispersalTarget texture → screen ───────────────
          //
          // Use the existing post-process composite infrastructure (ppQuad + a
          // passthrough COMPOSITE_FRAG_SRC call at u_effect=0) so the dispersal
          // layer lands at exact 1:1 pixel coverage over the screen buffer.
          //
          // Premultiplied-alpha blending: the fluid-dissolve shader outputs
          //   vec4(colour × alpha, alpha)
          // so ONE / ONE_MINUS_SRC_ALPHA correctly floats the dispersal layer
          // above the existing fluid sim content without a premultiplication step.
          if (ppQuad) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(0, 0, screenW, screenH);

            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(
              gl.ONE, gl.ONE_MINUS_SRC_ALPHA,   // RGB: premultiplied alpha blend
              gl.ONE, gl.ONE_MINUS_SRC_ALPHA,   // A:   same
            );

            // renderPostProcessComposite with the chroma program at u_effect=0
            // is a pure passthrough — samples dispersalTarget.texture at v_uv and
            // outputs unchanged.  The blend state above composites it to screen.
            const chromaProg = ppChromaProgRef.current;
            if (chromaProg) {
              renderPostProcessComposite(
                gl, chromaProg, ppQuad,
                dispersalTarget.texture,
                screenW, screenH,
                t,
                0.0,   // u_effect = 0 → passthrough (no extra chromatic split)
              );
            }

            gl.disable(gl.BLEND);
          }

          // Restore framebuffer and viewport to screen for subsequent passes.
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, screenW, screenH);

          // Restore texture unit to TEXTURE0 (clean state for subsequent passes).
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, null);
        }
      }

      // ── Sub-AC 3c-iii: Drive _wormholeTunnelProgress from warp phase state ─────
      //
      // The wormhole canvas renderer reads _wormholeTunnelProgress each tick.
      // Here we compute it from the live warp phase + progress using the same
      // three-phase model as the display-shader warp:
      //
      //   ENTRY  (0→1):  progress ramps 0 → 1 as rocket crosses the boundary
      //   TUNNEL (hold): progress held at 1.0 while sector params cross-fade
      //   EXIT   (1→0):  progress ramps 1 → 0 as the new sector materialises
      //   IDLE   (0):    no warp active — canvas will be cleared this frame
      //
      // Computing this in the renderFrame (not via subscription) is intentional:
      //   - Subscriptions are one-shot events (fire at phase boundaries only).
      //   - We need a per-frame smooth value that tracks the ramp shape.
      //   - getCurrentWarpPhase() + getWarpPhaseProgress() are zero-overhead
      //     module-level reads — no React state, no subscription overhead.
      {
        if (isWarpActive()) {
          const phase    = getCurrentWarpPhase();
          const progress = getWarpPhaseProgress();
          let tunnelT = 0;
          if (phase === WarpPhase.ENTRY)  tunnelT = progress;        // 0 → 1
          else if (phase === WarpPhase.TUNNEL) tunnelT = 1.0;        // hold at peak
          else if (phase === WarpPhase.EXIT)   tunnelT = 1.0 - progress; // 1 → 0
          setWormholeTunnelProgress(Math.max(0, Math.min(1, tunnelT)));
        } else if (_wormholeTunnelProgress > 0) {
          // Warp just completed — snap to 0 in the next idle frame.
          // The onWarpComplete handler also calls setWormholeTunnelProgress(0),
          // but setting it here as well ensures zero-latency cleanup even if
          // the subscription fires slightly after the first post-warp frame.
          setWormholeTunnelProgress(0.0);
        }
      }

      // ── Sub-AC 2c-iii: Wormhole canvas overlay ─────────────────────────────────
      //
      // Draw streaking-star + vortex-mesh geometry on the WarpCanvas 2D overlay
      // whenever _wormholeTunnelProgress > 0 (a warp transition is active).
      //
      // Parameter mapping (progress t ∈ [0, 1]):
      //   intensity        = t              — master overlay opacity
      //   streakMultiplier = lerp(0.5, 3.0, t)  — star trail length (warp acceleration feel)
      //   speed            = lerp(0.3, 2.5, t)  — vortex spin rate + star velocity
      //
      // Sub-AC 3c-ii: The wormhole focal point (originX/Y) is offset toward the
      // traversal direction derived from the active WarpSectorContext, so the
      // vanishing point of the star-streak tunnel drifts toward the destination
      // sector edge rather than always sitting at dead centre.
      //
      // A sector-coordinate label is also drawn on the WarpCanvas during the
      // active tunnel, fading in/out with tunnel intensity.  This visually
      // communicates the destination sector to the visitor and satisfies the
      // "sector labels" part of Sub-AC 3c-ii.
      //
      // The renderer is lazily initialized on the first active frame so that no
      // GPU/canvas work is done while the site is idle.
      //
      // Clear the canvas when warp is idle (progress ≤ threshold) so the 2D canvas
      // doesn't occlude the fluid sim between transitions.
      {
        const warpHandle = warpCanvasRef.current;
        if (warpHandle) {
          const tunnelT = _wormholeTunnelProgress;

          if (tunnelT > 0.005) {
            // Star-streak / vortex-mesh overlay removed — fluid warp effect
            // (WebGL dissolve + chromatic aberration) provides the transition
            // visual without the cheesy hyperdrive light-from-center overlay.
            // Canvas stays clear (transparent) during the warp; input blocking
            // is still active via the blockInput prop on WarpCanvas.
            const { ctx, width, height } = warpHandle;
            if (ctx && width > 0 && height > 0) {
              ctx.clearRect(0, 0, width, height);
            }
          } else if (_wormholeTunnelProgress <= 0.005 && warpHandle.ctx) {
            // Warp idle — clear the canvas so it doesn't sit on top of the sim.
            // Only clear when needed (check if canvas is already blank is skipped
            // for simplicity — clearRect on an already-clear canvas is near-zero cost).
            warpHandle.clear();
          }
        }
      }

      // ── Sub-AC 2a-ii: Dissolve overlay pass ──────────────────────────────────
      //
      // Renders the radial dissolve wave-front on the OverlayGLCanvas (z-28),
      // directly below the DockOverlay CSS veil (z-50).  Both layers animate
      // in lockstep over DISSOLVE_DURATION_MS.
      //
      // Lifecycle:
      //   docking   → progress ramps 0→1 (wave expands from dock origin)
      //   docked    → progress held at 1 (canvas fully covered; veil takes over)
      //   undocking → progress ramps 1→0 (wave collapses back to dock origin)
      //   idle      → progress 0 (canvas cleared; no rasterisation cost)
      {
        const overlayHandle = overlayGLRef.current;
        const dissolveProg  = dissolveProgramRef.current;
        const dissolveVbo   = dissolveQuadVboRef.current;

        if (overlayHandle?.gl && dissolveProg && dissolveVbo) {
          const ogl = overlayHandle.gl;
          const ow  = overlayHandle.width;
          const oh  = overlayHandle.height;

          // ── Advance animation ramp ──────────────────────────────────────────
          // Use wall-clock ms (performance.now) so the ramp rate is independent
          // of rAF scheduling jitter.  Linear interpolation matches the CSS
          // cubic-bezier closely enough for the current spec (v1).
          const anim = dissolveAnimRef.current;
          if (anim) {
            const elapsed = performance.now() - anim.startTime;
            const rawT    = Math.min(1.0, elapsed / anim.durationMs);
            dissolveProgressRef.current =
              anim.startProgress +
              (anim.targetProgress - anim.startProgress) * rawT;
            if (rawT >= 1.0) dissolveAnimRef.current = null;
          }

          const progress = dissolveProgressRef.current;

          // ── Clear overlay ───────────────────────────────────────────────────
          // Always clear before each draw so alpha blending accumulates cleanly.
          if (ow > 0 && oh > 0) {
            ogl.viewport(0, 0, ow, oh);
            ogl.clear(ogl.COLOR_BUFFER_BIT);
          }

          // ── Draw dissolve wave-front ────────────────────────────────────────
          // Only rasterise when there is something to show (progress above the
          // threshold cuts ~650 wasted GPU shader invocations per frame at idle).
          if (progress > 0.001 && ow > 0 && oh > 0) {
            ogl.useProgram(dissolveProg.program);

            // Bind fullscreen quad VBO and set the a_position attribute.
            ogl.bindBuffer(ogl.ARRAY_BUFFER, dissolveVbo);
            const posLoc = dissolveProg.attribs.a_position;
            ogl.enableVertexAttribArray(posLoc);
            ogl.vertexAttribPointer(posLoc, 2, ogl.FLOAT, false, 0, 0);

            // ── Upload uniforms ───────────────────────────────────────────────
            const { u_time, u_resolution, u_dissolve, u_dock_origin } =
              dissolveProg.uniforms;

            // Elapsed seconds — shader uses this for shimmer animation.
            if (u_time !== null)
              ogl.uniform1f(u_time, t);

            // Physical pixel dimensions — shader uses these to normalise coords.
            if (u_resolution !== null)
              ogl.uniform2f(u_resolution, ow, oh);

            // Dissolve progress ∈ [0,1] — controls wave-front radius.
            if (u_dissolve !== null)
              ogl.uniform1f(u_dissolve, progress);

            // Wave-front origin in UV [0,1]² (bottom-left origin convention).
            // rocketState.x/y are already in this space — pass through directly.
            if (u_dock_origin !== null) {
              ogl.uniform2f(
                u_dock_origin,
                dissolveOriginRef.current.x,
                dissolveOriginRef.current.y
              );
            }

            ogl.drawArrays(ogl.TRIANGLE_STRIP, 0, 4);

            // Restore attribute state (important for WebGL1 shared global state).
            ogl.disableVertexAttribArray(posLoc);
            ogl.bindBuffer(ogl.ARRAY_BUFFER, null);
            ogl.useProgram(null);
          }
        }
      }

      rafRef.current = requestAnimationFrame(renderFrame);
    },
    []
  );

  // ─── Sub-AC 2a-ii: OverlayGLCanvas ready — build dissolve program ────────────

  /**
   * Called once by OverlayGLCanvas when its WebGL context is acquired.
   *
   * Builds the dissolve shader program (WebGL2 or WebGL1 fallback) and
   * allocates the fullscreen quad VBO used by every dissolve draw call.
   * Both resources are retained in refs for use inside the rAF loop; the
   * GL context is also cached in overlayGLCtxRef for unmount cleanup.
   */
  const handleOverlayGLReady = useCallback((handle: OverlayGLCanvasHandle) => {
    const { gl, isWebGL2 } = handle;
    if (!gl) return;

    // Retain GL context reference for unmount cleanup.
    overlayGLCtxRef.current = gl;

    // Compile dissolve shader (WebGL2 GLSL 300 es or WebGL1 GLSL 100 fallback).
    const prog = buildDissolveProgram(gl, isWebGL2);
    if (!prog) {
      console.warn(
        "[FluidSim] Dissolve shader compile failed — " +
        "dock/undock radial wave effect disabled."
      );
      return;
    }
    dissolveProgramRef.current = prog;

    // Build fullscreen quad VBO.
    // Clip-space positions for a TRIANGLE_STRIP covering [-1,1]²:
    //   BL(-1,-1), BR(1,-1), TL(-1,1), TR(1,1)
    const quadData = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    const vbo = gl.createBuffer();
    if (vbo) {
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, quadData, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      dissolveQuadVboRef.current = vbo;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── Initialise on canvas ready ───────────────────────────────────────────

  const handleReady = useCallback(
    (handle: FluidCanvasHandle) => {
      const gl = handle.gl;
      if (!gl) return;

      const advectVelProg    = linkProgram(gl, VERT_SRC, ADVECT_VELOCITY_FRAG, "advectVel");
      // Sub-AC 2a: Macro drift — slow large-scale sweeping flow field
      const macroDriftProg   = linkProgram(gl, VERT_SRC, MACRO_DRIFT_FRAG, "macroDrift");
      const bodyForceProg    = linkProgram(gl, VERT_SRC, BODY_FORCE_FRAG, "bodyForce");
      const anchorSitesProg  = linkProgram(gl, VERT_SRC, ANCHOR_SITES_FRAG, "anchorSites");
      const addForcesProg    = linkProgram(gl, VERT_SRC, ADD_FORCES_FRAG, "addForces");
      const vorticityProg    = linkProgram(gl, VERT_SRC, VORTICITY_FRAG, "vorticity");
      const confinementProg  = linkProgram(gl, VERT_SRC, CONFINEMENT_FRAG, "confinement");
      // Sub-AC 3.2: Viscous diffusion Jacobi solver
      const diffuseVelProg   = linkProgram(gl, VERT_SRC, DIFFUSE_VELOCITY_FRAG, "diffuseVel");
      const divergenceProg   = linkProgram(gl, VERT_SRC, DIVERGENCE_FRAG, "divergence");
      const pressureProg     = linkProgram(gl, VERT_SRC, PRESSURE_FRAG, "pressure");
      const gradSubtractProg = linkProgram(gl, VERT_SRC, GRAD_SUBTRACT_FRAG, "gradSubtract");
      const advectDyeProg    = linkProgram(gl, VERT_SRC, ADVECT_DYE_FRAG, "advectDye");
      // Sub-AC 3b: Dye injection programs for cloud-blob aesthetics
      const dyeInjectProg     = linkProgram(gl, VERT_SRC, DYE_INJECT_FRAG, "dyeInject");
      const dyeBandInjectProg = linkProgram(gl, VERT_SRC, DYE_BAND_INJECT_FRAG, "dyeBandInject");
      // Sub-AC 6b: Velocity damping at right-click erase cursor
      const velDampProg       = linkProgram(gl, VERT_SRC, VEL_DAMP_FRAG, "velDamp");
      // Sub-AC 6c-i: Outward radial velocity injection at left-click injection point
      const velRadialInjectProg = linkProgram(gl, VERT_SRC, VEL_RADIAL_INJECT_FRAG, "velRadialInject");
      // Sub-AC 6c-ii: Inward radial velocity suction at right-click removal point
      const velRadialSuckProg   = linkProgram(gl, VERT_SRC, VEL_RADIAL_SUCK_FRAG, "velRadialSuck");
      const displayProg      = linkProgram(gl, VERT_SRC, DISPLAY_FRAG, "display");

      if (
        !advectVelProg    ||
        !macroDriftProg   ||
        !bodyForceProg    ||
        !anchorSitesProg  ||
        !addForcesProg    ||
        !vorticityProg    ||
        !confinementProg  ||
        !diffuseVelProg   ||
        !divergenceProg   ||
        !pressureProg     ||
        !gradSubtractProg ||
        !advectDyeProg    ||
        !dyeInjectProg    ||
        !dyeBandInjectProg||
        !velDampProg      ||
        !velRadialInjectProg ||
        !velRadialSuckProg ||
        !displayProg
      ) {
        console.error("[FluidSim] One or more shader programs failed to compile.");
        setUnsupported(true);
        return;
      }

      const programs: FluidPrograms = {
        advectVel:      advectVelProg,
        macroDrift:     macroDriftProg,  // Sub-AC 2a: slow large-scale sweeping flow
        bodyForce:      bodyForceProg,
        anchorSites:    anchorSitesProg,
        addForces:      addForcesProg,
        vorticity:      vorticityProg,
        confinement:    confinementProg,
        diffuseVelocity: diffuseVelProg, // Sub-AC 3.2: viscous diffusion Jacobi solver
        divergence:     divergenceProg,
        pressure:       pressureProg,
        gradSubtract:   gradSubtractProg,
        advectDye:      advectDyeProg,
        dyeInject:      dyeInjectProg,      // Sub-AC 3b: single-point user injection
        dyeBandInject:  dyeBandInjectProg,  // Sub-AC 3b: 6-point auto-band injection
        velDamp:        velDampProg,        // Sub-AC 6b: velocity damping at erase cursor
        velRadialInject: velRadialInjectProg, // Sub-AC 6c-i: radial velocity injection
        velRadialSuck:  velRadialSuckProg,  // Sub-AC 6c-ii: inward radial velocity suction
        display:        displayProg,
      };

      const quad = createQuad(gl, advectVelProg);
      if (!quad) {
        console.error("[FluidSim] Failed to create fullscreen quad.");
        setUnsupported(true);
        return;
      }

      const { width: simW, height: simH } = getSimResolution();
      const gpu = createFluidState(gl, simW, simH);

      if (!gpu) {
        console.error("[FluidSim] createFluidState failed — EXT_color_buffer_float may be unavailable.");
        setUnsupported(true);
        return;
      }

      stateRef.current = { gl, programs, quad, gpu };

      // ── AC 203: Initialise three-pass post-process pipeline ───────────────────
      //
      // canvasW/H from handle; on first mount this matches the initial viewport.
      // Both targets are RGBA8 at full viewport resolution — same as the canvas
      // output buffer so Pass 3 composites at 1:1 pixel coverage with no scaling.
      {
        const w = handle.width  || gl.drawingBufferWidth;
        const h = handle.height || gl.drawingBufferHeight;

        const blurProg    = createPostProcessCompositeProgram(gl, RADIAL_BLUR_FRAG_SRC);
        const chromaProg  = createPostProcessCompositeProgram(gl, CHROMATIC_ABERRATION_FRAG_SRC);
        // createPostProcessQuad needs a compiled program to resolve a_pos location.
        // Use the blur program (both programs share the same vertex shader / a_pos attr).
        const ppQuad      = blurProg ? createPostProcessQuad(gl, blurProg) : null;
        const sceneTarget = createPostProcessTarget(gl, w, h);
        const blurTarget  = createPostProcessTarget(gl, w, h);

        if (!blurProg || !chromaProg || !ppQuad || !sceneTarget || !blurTarget) {
          // Non-fatal: fall back to direct-to-screen render; post-effects disabled.
          console.warn("[FluidSim] Post-process pipeline init failed — effects disabled.");
          // Clean up any partial allocations
          if (sceneTarget) destroyPostProcessTarget(gl, sceneTarget);
          if (blurTarget)  destroyPostProcessTarget(gl, blurTarget);
          if (blurProg)    destroyPostProcessCompositeProgram(gl, blurProg);
          if (chromaProg)  destroyPostProcessCompositeProgram(gl, chromaProg);
        } else {
          ppSceneTargetRef.current = sceneTarget;
          ppBlurTargetRef.current  = blurTarget;
          ppBlurProgRef.current    = blurProg;
          ppChromaProgRef.current  = chromaProg;
          ppQuadRef.current        = ppQuad;
        }
      }

      // ── Sub-AC 2a-iii-B: Fluid-dissolve composite pipeline init ────────────────
      //
      // Compiled against the main FluidCanvas WebGL2 context so the shader has
      // direct access to the dye texture (gpu.dye.read.texture) without any
      // cross-context copy.  The dispersalTarget FBO is viewport-sized (same
      // dimensions as sceneTarget) so the dispersal layer composites at 1:1
      // pixel coverage with the rest of the pipeline.
      //
      // Failure is non-fatal — the dock/undock transition still works via the
      // OverlayGLCanvas basic dissolve pass (Sub-AC 2a-ii).
      {
        const w = handle.width  || gl.drawingBufferWidth;
        const h = handle.height || gl.drawingBufferHeight;

        // Compile the composite shader (WebGL2 — FluidCanvas always acquires WebGL2).
        const fluidDispersalProg = buildFluidDissolveProgram(gl, true);

        if (!fluidDispersalProg) {
          console.warn(
            "[FluidSim] Fluid-dissolve composite shader init failed — " +
            "ink-driven dispersal layer disabled for dock/undock transitions."
          );
        } else {
          // Offscreen RGBA8 FBO sized to viewport (= content panel dimensions).
          // RGBA8 matches sceneTarget/blurTarget format — no extension required.
          const dispersalTarget = createPostProcessTarget(gl, w, h);

          // Fullscreen quad VBO for TRIANGLE_STRIP (a_position attribute convention).
          // BL(-1,-1), BR(1,-1), TL(-1,1), TR(1,1) — same layout as the overlay
          // dissolve quad (dissolveQuadVboRef) but in the main GL context.
          const quadData = new Float32Array([-1, -1,  1, -1,  -1, 1,  1, 1]);
          const dispersalVbo = gl.createBuffer();
          if (dispersalVbo) {
            gl.bindBuffer(gl.ARRAY_BUFFER, dispersalVbo);
            gl.bufferData(gl.ARRAY_BUFFER, quadData, gl.STATIC_DRAW);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
          }

          if (!dispersalTarget || !dispersalVbo) {
            console.warn(
              "[FluidSim] Dispersal FBO/quad allocation failed — " +
              "ink-driven dispersal layer disabled."
            );
            if (dispersalTarget) destroyPostProcessTarget(gl, dispersalTarget);
            if (dispersalVbo)    gl.deleteBuffer(dispersalVbo);
            gl.deleteProgram(fluidDispersalProg.program);
          } else {
            fluidDispersalProgRef.current = fluidDispersalProg;
            dispersalTargetRef.current    = dispersalTarget;
            dispersalQuadVboRef.current   = dispersalVbo;
          }
        }
      }

      rafRef.current = requestAnimationFrame(renderFrame);

      // ── Sub-AC 7a-i: Native touch event listeners ────────────────────────
      //
      // React's synthetic pointer events do not reliably fire on iOS Safari for
      // multi-touch or when the browser's touch-action default behaviour is
      // partially suppressed.  Registering native touch listeners with
      // { passive: false } lets us call preventDefault() to block scroll/zoom
      // while still forwarding coordinates into the same simulation state refs
      // (pointerRef, eraseRef, sinkRef, lastTapTimeRef, lastTapPosRef) that the
      // React pointer handlers use.
      //
      // Coordinate mapping:
      //   getBoundingClientRect() returns the CSS-pixel rect of the canvas.
      //   nx = (touch.clientX - rect.left) / rect.width   → [0, 1] left→right
      //   ny = 1.0 - (touch.clientY - rect.top) / rect.height → [0, 1] bottom→top
      //   (WebGL UV origin is bottom-left; DOM origin is top-left — flip Y)
      //
      // Scale factors: rect.width / rect.height are in CSS pixels (independent of
      // DPR), so the normalised UV coords are already DPR-invariant.  The canvas
      // physical resolution (canvas.width = cssWidth * DPR) is irrelevant for the
      // UV mapping step; the sim shaders work in UV space [0,1]².
      //
      // Only the first touch point (touches[0] / changedTouches[0]) drives the
      // primary paint cursor.  Multi-touch will be handled by a separate AC.

      const canvas = handle.canvas!;

      const onTouchStart = (e: TouchEvent) => {
        // Prevent default scroll / pinch-zoom on the canvas
        e.preventDefault();

        const touch = e.changedTouches[0];
        if (!touch) return;

        const rect = canvas.getBoundingClientRect();
        const nx = (touch.clientX - rect.left) / rect.width;
        const ny = 1.0 - (touch.clientY - rect.top) / rect.height;

        // Activate paint cursor
        pointerRef.current = { active: true, x: nx, y: ny, dx: 0, dy: 0 };

        // Sub-AC 7a-ii: Record tap start time + UV position.
        // onTouchEnd reads this to compute duration and decide if it qualifies
        // as a short tap (< TAP_DURATION_THRESHOLD_MS).
        tapStartRef.current = { time: Date.now(), x: nx, y: ny };

        // Sub-AC 7b: Start long-press erase timer.
        // Cancel any stale timer from a previous touch first.
        if (longPressTimerRef.current !== null) {
          clearTimeout(longPressTimerRef.current);
          longPressTimerRef.current = null;
        }
        // Record origin so onTouchMove can measure displacement.
        longPressOriginRef.current = { x: nx, y: ny };
        // Schedule the erase activation after LONG_PRESS_DURATION_MS.
        // The callback fires only if onTouchMove hasn't exceeded the movement
        // threshold and onTouchEnd hasn't already cancelled it.
        longPressTimerRef.current = setTimeout(() => {
          longPressTimerRef.current = null;
          const origin = longPressOriginRef.current;
          if (!origin) return;
          // Activate the erase cursor at the held position.
          // The render loop (eraseRef check) continuously damps velocity
          // and applies inward suction at this UV coordinate until the
          // finger lifts (onTouchEnd sets eraseRef.active = false).
          eraseRef.current = { active: true, x: origin.x, y: origin.y };
          // Deactivate the paint cursor so we don't also inject dye
          // while erasing (paint + erase simultaneously is jarring).
          pointerRef.current.active = false;
        }, LONG_PRESS_DURATION_MS);

        // Double-tap detection: two taps < 350 ms apart and < 12% screen apart
        const now = Date.now();
        const dt_ms = now - lastTapTimeRef.current;
        const last = lastTapPosRef.current;
        const dist = Math.hypot(nx - last.x, ny - last.y);
        if (dt_ms < 350 && dt_ms > 50 && dist < 0.12) {
          const midX = (nx + last.x) * 0.5;
          const midY = (ny + last.y) * 0.5;
          sinkRef.current = {
            active: true,
            x: midX,
            y: midY,
            framesLeft: SINK_DURATION_FRAMES,
          };
        }
        lastTapTimeRef.current = now;
        lastTapPosRef.current = { x: nx, y: ny };
      };

      const onTouchMove = (e: TouchEvent) => {
        e.preventDefault();

        const touch = e.changedTouches[0];
        if (!touch) return;

        const rect = canvas.getBoundingClientRect();
        const nx = (touch.clientX - rect.left) / rect.width;
        const ny = 1.0 - (touch.clientY - rect.top) / rect.height;

        // Sub-AC 7b: Cancel long-press timer if finger moved beyond threshold.
        // This prevents accidental erase activation when the user intends to
        // drag-paint.  We measure UV distance from the original contact point.
        if (longPressTimerRef.current !== null) {
          const origin = longPressOriginRef.current;
          if (origin) {
            const moved = Math.hypot(nx - origin.x, ny - origin.y);
            if (moved > LONG_PRESS_MOVE_THRESHOLD) {
              clearTimeout(longPressTimerRef.current);
              longPressTimerRef.current = null;
              longPressOriginRef.current = null;
            }
          }
        }

        const ptr = pointerRef.current;
        if (ptr.active) {
          ptr.dx = nx - ptr.x;
          ptr.dy = ny - ptr.y;
          ptr.x = nx;
          ptr.y = ny;
        }

        // Erase cursor tracks touch position if active (long-press erase)
        const erase = eraseRef.current;
        if (erase.active) {
          erase.x = nx;
          erase.y = ny;
        }
      };

      const onTouchEnd = (e: TouchEvent) => {
        e.preventDefault();

        // Sub-AC 7b: Cancel long-press timer on early touchend.
        // If the finger lifted before the 600 ms window closed, the erase
        // cursor should NOT activate.  Clear the timer and origin immediately.
        if (longPressTimerRef.current !== null) {
          clearTimeout(longPressTimerRef.current);
          longPressTimerRef.current = null;
          longPressOriginRef.current = null;
        }

        // Sub-AC 7a-ii: Short-tap detection.
        // Measure duration from the stored touchstart timestamp.  If the finger
        // lifted in less than TAP_DURATION_THRESHOLD_MS (200 ms) this is a short
        // tap — schedule a fluid injection burst at the tap's UV grid position.
        //
        // We read the position from tapStartRef (set in onTouchStart) rather than
        // changedTouches because the touch may have moved slightly and we want to
        // inject at the initial contact point, not the final lift point.
        //
        // Guard: do not fire tap-injection if the long-press erase is already
        // active — that would inject dye on lift after a completed long-press.
        const tapStart = tapStartRef.current;
        if (tapStart && !eraseRef.current.active) {
          const duration = Date.now() - tapStart.time;
          if (duration < TAP_DURATION_THRESHOLD_MS) {
            // Short tap confirmed — queue injection burst at contact UV position
            tapInjectRef.current = {
              active: true,
              x: tapStart.x,
              y: tapStart.y,
              framesLeft: TAP_BURST_FRAMES,
            };
          }
          // Clear so stale data cannot trigger a second injection on the next lift
          tapStartRef.current = null;
        } else {
          tapStartRef.current = null;
        }

        // Deactivate paint cursor when last finger lifts
        if (e.touches.length === 0) {
          pointerRef.current.active = false;
          pointerRef.current.dx = 0;
          pointerRef.current.dy = 0;
          eraseRef.current.active = false;
        }
      };

      // { passive: false } required so preventDefault() is honoured
      canvas.addEventListener("touchstart", onTouchStart, { passive: false });
      canvas.addEventListener("touchmove",  onTouchMove,  { passive: false });
      canvas.addEventListener("touchend",   onTouchEnd,   { passive: false });
      canvas.addEventListener("touchcancel", onTouchEnd,  { passive: false });

      // Store for cleanup in the unmount effect
      nativeTouchCanvasRef.current = canvas;
      touchHandlersRef.current = {
        start: onTouchStart,
        move:  onTouchMove,
        end:   onTouchEnd,
      };
    },
    [renderFrame]
  );

  // ─── Resize ───────────────────────────────────────────────────────────────

  const handleResize = useCallback((width: number, height: number) => {
    const state = stateRef.current;
    if (!state) return;
    state.gl.viewport(0, 0, width, height);

    // ── AC 203: Resize post-process targets to match new viewport ─────────────
    // Both scene and blur targets must match the canvas physical pixel dimensions
    // so the Pass 2/3 fullscreen quads composite at exact 1:1 pixel coverage.
    const gl = state.gl;
    if (ppSceneTargetRef.current) {
      resizePostProcessTarget(gl, ppSceneTargetRef.current, width, height);
    }
    if (ppBlurTargetRef.current) {
      resizePostProcessTarget(gl, ppBlurTargetRef.current, width, height);
    }
    // Sub-AC 2a-iii-B: Resize dispersal FBO to match new viewport / content panel.
    if (dispersalTargetRef.current) {
      resizePostProcessTarget(gl, dispersalTargetRef.current, width, height);
    }
  }, []);

  // ─── Pointer interaction ──────────────────────────────────────────────────

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      const handle = canvasHandleRef.current;
      if (!handle?.canvas) return;
      const rect = handle.canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = 1.0 - (e.clientY - rect.top) / rect.height;

      if (e.button === 2) {
        // Right-click: activate erase cursor
        eraseRef.current = { active: true, x: nx, y: ny };
      } else {
        // Left-click / tap: activate paint cursor + double-tap detection
        pointerRef.current = { active: true, x: nx, y: ny, dx: 0, dy: 0 };

        // Double-tap: two taps within 350ms → vacuum sink at midpoint
        const now = Date.now();
        const dt_ms = now - lastTapTimeRef.current;
        const last = lastTapPosRef.current;
        // Proximity check: taps within 12% of screen width are "same spot"
        const dist = Math.hypot(nx - last.x, ny - last.y);
        if (dt_ms < 350 && dt_ms > 50 && dist < 0.12) {
          const midX = (nx + last.x) * 0.5;
          const midY = (ny + last.y) * 0.5;
          sinkRef.current = { active: true, x: midX, y: midY, framesLeft: SINK_DURATION_FRAMES };
        }
        lastTapTimeRef.current = now;
        lastTapPosRef.current = { x: nx, y: ny };
      }
    },
    []
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const handle = canvasHandleRef.current;
      if (!handle?.canvas) return;
      const rect = handle.canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = 1.0 - (e.clientY - rect.top) / rect.height;

      const ptr = pointerRef.current;
      if (ptr.active) {
        ptr.dx = nx - ptr.x;
        ptr.dy = ny - ptr.y;
        ptr.x = nx;
        ptr.y = ny;
      }

      const erase = eraseRef.current;
      if (erase.active) {
        erase.x = nx;
        erase.y = ny;
      }
    },
    []
  );

  const handlePointerUp = useCallback(() => {
    pointerRef.current.active = false;
    pointerRef.current.dx = 0;
    pointerRef.current.dy = 0;
    eraseRef.current.active = false;
  }, []);

  const handlePointerLeave = useCallback(() => {
    pointerRef.current.active = false;
    pointerRef.current.dx = 0;
    pointerRef.current.dy = 0;
    eraseRef.current.active = false;
  }, []);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      e.preventDefault();
    },
    []
  );

  const handleUnsupported = useCallback(() => {
    setUnsupported(true);
  }, []);

  // ─── Keyboard shortcuts: P (palette), F (faster), S (slower) ────────────
  //
  // P — cycle palette (existing behaviour, preserved)
  // F — increase macro drift speed by one step (AC-3)
  // S — decrease macro drift speed by one step (AC-3)
  //
  // Speed persists for the session (stored in speedIndexRef, synced via driftSpeedStore).

  // ─── Shared action callbacks (keyboard + mobile HUD) ─────────────────────
  //
  // Extracted so the same logic can be triggered from both the keyboard handler
  // and the MobileHUD touch buttons without duplication.

  const handleCyclePalette = useCallback(() => {
    const next = ((paletteRef.current + 1) % PALETTE_COUNT) as PaletteIndex;
    fromPaletteRef.current = paletteRef.current;
    paletteRef.current = next;
    paletteBlendRef.current = 0;
    notifyPaletteChange(next);
    // Sync UI accent colors (DockOverlay, SectorLabel, MobileHUD) to new palette.
    notifyGlobalPaletteAccent();
  }, []);

  const handleFaster = useCallback(() => {
    const next = Math.min(
      speedIndexRef.current + 1,
      DRIFT_SPEED_COUNT - 1
    ) as DriftSpeedIndex;
    speedIndexRef.current = next;
    notifyDriftSpeedChange(next);
  }, []);

  const handleSlower = useCallback(() => {
    const next = Math.max(
      speedIndexRef.current - 1,
      0
    ) as DriftSpeedIndex;
    speedIndexRef.current = next;
    notifyDriftSpeedChange(next);
  }, []);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      // Guard: ignore if a text input / textarea has focus (don't steal typing)
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if (e.code === "KeyP") {
        handleCyclePalette();
      } else if (e.code === "KeyD") {
        togglePhysicsPanel();
      } else if (e.code === "KeyF") {
        // AC-3: F key → increase drift speed (cap at max index)
        handleFaster();
      } else if (e.code === "KeyS") {
        // AC-3: S key → decrease drift speed (cap at min index)
        handleSlower();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [handleCyclePalette, handleFaster, handleSlower]);

  // ─── Cleanup on unmount ───────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);

      // Remove native touch listeners registered in handleReady
      const touchCanvas = nativeTouchCanvasRef.current;
      const handlers = touchHandlersRef.current;
      if (touchCanvas && handlers) {
        touchCanvas.removeEventListener("touchstart",  handlers.start);
        touchCanvas.removeEventListener("touchmove",   handlers.move);
        touchCanvas.removeEventListener("touchend",    handlers.end);
        touchCanvas.removeEventListener("touchcancel", handlers.end);
        nativeTouchCanvasRef.current = null;
        touchHandlersRef.current = null;
      }

      const state = stateRef.current;
      if (!state) return;
      const { gl, programs, gpu } = state;
      Object.values(programs).forEach((p) => gl.deleteProgram(p));
      destroyFluidState(gl, gpu);
      stateRef.current = null;

      // ── AC 203: Destroy post-process pipeline resources ─────────────────
      if (ppSceneTargetRef.current)  destroyPostProcessTarget(gl, ppSceneTargetRef.current);
      if (ppBlurTargetRef.current)   destroyPostProcessTarget(gl, ppBlurTargetRef.current);
      if (ppBlurProgRef.current)     destroyPostProcessCompositeProgram(gl, ppBlurProgRef.current);
      if (ppChromaProgRef.current)   destroyPostProcessCompositeProgram(gl, ppChromaProgRef.current);
      if (ppQuadRef.current)         destroyPostProcessQuad(gl, ppQuadRef.current);
      ppSceneTargetRef.current  = null;
      ppBlurTargetRef.current   = null;
      ppBlurProgRef.current     = null;
      ppChromaProgRef.current   = null;
      ppQuadRef.current         = null;

      // ── Sub-AC 2a-iii-B: Destroy fluid-dissolve composite resources ──────────
      if (dispersalTargetRef.current)
        destroyPostProcessTarget(gl, dispersalTargetRef.current);
      if (fluidDispersalProgRef.current)
        gl.deleteProgram(fluidDispersalProgRef.current.program);
      if (dispersalQuadVboRef.current)
        gl.deleteBuffer(dispersalQuadVboRef.current);
      dispersalTargetRef.current    = null;
      fluidDispersalProgRef.current = null;
      dispersalQuadVboRef.current   = null;

      // ── Sub-AC 2a-ii: Dissolve overlay GPU resource cleanup ───────────────
      // The overlay GL context is owned by OverlayGLCanvas — we only hold
      // a reference to the context for cleanup purposes.  Delete the
      // program and VBO we created; the context itself is destroyed by the
      // OverlayGLCanvas unmount effect.
      const ogl = overlayGLCtxRef.current;
      if (ogl) {
        if (dissolveProgramRef.current)
          ogl.deleteProgram(dissolveProgramRef.current.program);
        if (dissolveQuadVboRef.current)
          ogl.deleteBuffer(dissolveQuadVboRef.current);
      }
      dissolveProgramRef.current  = null;
      dissolveQuadVboRef.current  = null;
      overlayGLCtxRef.current     = null;
    };
  }, []);

  // ─── Render ───────────────────────────────────────────────────────────────

  if (unsupported) {
    return (
      <div
        style={{
          position: "fixed",
          inset: 0,
          background: "radial-gradient(ellipse at 30% 50%, #1a0a00 0%, #000 60%)",
        }}
        aria-hidden="true"
      />
    );
  }

  return (
    <>
      <FluidCanvas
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
      {/* MicIndicator hidden — will be restored later */}
      <MobileHUD
        onPalette={handleCyclePalette}
        onLongPress={togglePhysicsPanel}
      />
      <PhysicsPanel />
      {/*
        Sub-AC 6a-ii-C: Landmark canvas — sector icon layer.
        z-index 5: above fluid sim (z:auto), below rocket SVG (z:10).
        Renders ring/gate/beacon landmark shapes at the centre of content
        sectors via world-to-sector coordinate offset math.  Subscribes
        internally to sector-entry events — no FluidScene state required.
      */}
      <LandmarkBlob />
      {/*
        AC 9: Radar overlay — directional arrow HUD.
        z-index 20: above landmark canvas (5) and rocket (10), below warp canvas (30)
        and dock overlay (50). Hidden automatically during warp and content viewing.
        Arrows point toward content sectors via shortest wrapped path on 5×5 grid.
      */}
      <RadarOverlay />
      {/* Rocket ship SVG overlay — spawns at random position on mount */}
      <RocketOverlay />
      {/*
        WarpCanvas — full-screen 2D canvas for hyperspace warp transitions.
        z-index 30: above rocket (10) and sector label (25), below dock overlay (50).
        Sub-AC 3c-iii: blockInput is true while warpSectorContext is non-null
        (i.e. during the full ENTRY+TUNNEL+EXIT window) so stray taps/clicks
        cannot interrupt the warp animation or inject spurious fluid forces.
      */}
      <WarpCanvas ref={warpCanvasRef} blockInput={warpSectorContext !== null} />
      {/*
        Sub-AC 2c-i: Full-screen WebGL overlay canvas for shader-based effects.
        z-index 28: above sector label (25) and rocket SVG (10), below 2D
        warp canvas (30) and dock overlay (50).
        alpha:true — transparent compositing above fluid sim.
        blockInput:false — pass-through, fluid sim receives all pointer events.
        No visual content rendered yet — overlay scaffolding only.
      */}
      {/*
        Sub-AC 2a-ii: onReady wires the dissolve shader — builds the
        DissolveProgramHandle and fullscreen quad VBO once the WebGL context
        is ready, so the rAF loop can render the radial wave-front on every
        dock/undock frame without re-compiling shaders on the hot path.
      */}
      <OverlayGLCanvas
        ref={overlayGLRef}
        alpha={true}
        antialias={true}
        preserveDrawingBuffer={false}
        blockInput={false}
        onReady={handleOverlayGLReady}
      />
      {/*
        Sub-AC 2b-ii: Viewport-level barrel distortion + chromatic aberration
        for the ENTRY phase.  Renders a hidden SVG filter definition and drives
        CSS transform + filter on document.documentElement during each sector
        crossing.  Zero cost when idle.
      */}
      {/*
        Sub-AC 3c-i: sectorContext passes the origin/destination sector pair
        so WarpEntryDistortion can compute direction-dependent effects (streak
        angle, barrel-distortion bias) from the traversal vector
        (toCol−fromCol, toRow−fromRow).
      */}
      <WarpEntryDistortion sectorContext={warpSectorContext} />
      {/*
        Sub-AC 2d-i: New-sector materialize radial flash-to-clear effect.
        z-index 35: above WarpCanvas (30), below DockOverlay (50).
        Active only for 500 ms (EXIT phase) per sector crossing.
        Canvas is display:none when idle — zero rasterisation cost.
        Sub-AC 3c-i: sectorContext passes origin/destination for future
        direction-dependent iris positioning and palette gradient dissolve.
      */}
      <WarpExitMaterialize sectorContext={warpSectorContext} />
      {/* Virtual joystick — touch-only, hidden on desktop */}
      <VirtualJoystick
        onMove={setJoystickInput}
        onRelease={clearJoystickInput}
      />
      {/* AC 10: Sector label — renders sector name for content sectors only.
          Home sector returns null (maximum minimalism per spec). */}
      <SectorLabel contentKey={currentContentKey} visible={dockPhase === "idle"} />
      {/* AC 10: Dock overlay — full-screen content view shell.
          Sub-AC 4.3: onPhaseTransitionEnd advances the phase state machine after
          CSS opacity transitions complete, ensuring both open and close animations
          play fully before the phase settles.  onUndockRequest initiates the close
          animation (docked → undocking) rather than jumping straight to idle. */}
      <DockOverlay
        phase={dockPhase}
        contentKey={currentContentKey}
        onUndockRequest={() => { suppressDockReady(1500); setDockPhase("undocking"); }}
        onPhaseTransitionEnd={(completedPhase) => {
          if (completedPhase === "docking")   setDockPhase("docked");
          if (completedPhase === "undocking") setDockPhase("idle");
        }}
      >
        <ContentShell contentKey={currentContentKey} />
      </DockOverlay>
    </>
  );
  }
);
