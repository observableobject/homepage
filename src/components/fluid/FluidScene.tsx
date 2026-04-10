"use client";

import { useRef, useState, useCallback, useEffect } from "react";
import { FluidCanvas, FluidCanvasHandle } from "./FluidCanvas";
import { MicIndicator } from "@/components/ui/MicIndicator";
import { useMicrophone } from "@/hooks/useMicrophone";
import {
  notifyPaletteChange,
  getPaletteIndex,
  PALETTE_COUNT,
} from "@/lib/paletteStore";
import type { PaletteIndex } from "@/lib/paletteStore";
import {
  VERT_SRC,
  ADVECT_VELOCITY_FRAG,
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
  fragSrc: string
): WebGLProgram | null {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vert || !frag) return null;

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

/** Detect mobile once at module load for iteration count tuning. */
const IS_MOBILE_DEVICE =
  typeof window !== "undefined" &&
  (window.innerWidth <= 768 ||
    (typeof navigator !== "undefined" && navigator.maxTouchPoints > 1));

const PRESSURE_ITERATIONS = IS_MOBILE_DEVICE ? 15 : 30;

/**
 * Timestep scalar (simulation time units / frame).
 * Sub-AC 3a: DT=1.0 gives visible fluid drift at ~0.001 UV/frame.
 * Previous DT=0.016 was essentially frozen (0.00003 UV/frame).
 */
const DT = 1.0;

/**
 * Velocity dissipation — thick-gas momentum retention.
 * Sub-AC 3a: 0.995 → 74% momentum after 1 s at 60 fps.
 */
const VEL_DISSIPATION = 0.995;

/**
 * Dye dissipation — food-colouring-in-glycerin persistence.
 * Sub-AC 3a: 0.9992 → 72% dye remaining after 7 s at 60 fps.
 */
const DYE_DISSIPATION = 0.9992;

/**
 * Vorticity confinement strength.
 * Sub-AC 3a: 0.5 sustains Great Red Spot–scale eddies without instability.
 */
const CONFINEMENT_EPSILON = 0.5;

/**
 * Body force amplitude. Equilibrium velocity = SCALE / (1 - VEL_DISSIPATION).
 * 0.0008 / 0.005 = 0.16 grid-cells/step — visible drift, gentle enough for interaction.
 */
const BODY_FORCE_SCALE = 0.0008;

/** Spatial frequency of stream-function body force. 2π = one full wave per UV unit. */
const BODY_FORCE_FREQ = 6.2832;

// ─── Sub-AC 3.2: Viscous Diffusion Parameters ────────────────────────────────
//
// Solves (I − ν·dt·∇²) u_new = u_old via Jacobi relaxation.
// At ν = 1e-4, α = 1/(ν·dt) = 10000, so each iterate barely deviates from
// the source — large-scale vortices are preserved while grid-scale noise is damped.
//
// Set VISCOSITY = 0 to disable diffusion entirely (inviscid, no GPU cost).

/**
 * Kinematic viscosity ν for velocity diffusion.
 *
 * Nearly inviscid thick gas — barely smooths the field but removes aliasing noise.
 *   0     = inviscid; skip entirely (best performance, no diffusion stage)
 *   1e-4  = thick gas; removes sub-pixel noise without damping vortex structures
 *   1e-3  = moderately viscous; visible diffusion of sharp velocity gradients
 */
const VISCOSITY = 1e-4;

/**
 * Number of Jacobi iterations for the viscous diffusion solver (Sub-AC 3.2).
 *
 * At VISCOSITY = 1e-4: α = 10000 >> 4 → convergence is extremely fast.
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
const ANCHOR_POSITIONS = new Float32Array([
  0.50, 0.88,   // 0 — north polar cap        (centre-x, near-top)
  0.22, 0.73,   // 1 — north temperate jet     (left-of-centre)
  0.74, 0.61,   // 2 — north subtropical       (right-of-centre)
  0.45, 0.50,   // 3 — equatorial zone          (slightly left)
  0.64, 0.37,   // 4 — south subtropical        (right)
  0.32, 0.15,   // 5 — south temperate/polar    (left)
]);

/**
 * Force vectors for the 6 injection sites.
 * Units: grid-cells / step at the Gaussian centre (before u_anchorScale).
 * Mostly zonal (east-west) with a small meridional (north-south) component
 * to seed differential shear and eddy formation between bands.
 * Flat [fx0,fy0, fx1,fy1, ...] for gl.uniform2fv.
 */
const ANCHOR_FORCES = new Float32Array([
  -0.80,  0.05,   // 0 — north polar:       westward with slight poleward drift
   1.00,  0.12,   // 1 — north temperate:   eastward jet + slight equatorward tilt
  -0.70, -0.18,   // 2 — north subtropical: westward return, slight equatorward
   1.40,  0.00,   // 3 — equatorial:        strong eastward superrotation
  -0.70,  0.18,   // 4 — south subtropical: mirrors zone 2 (flipped meridional)
   0.90, -0.10,   // 5 — south polar:       eastward with slight poleward drift
]);

/**
 * Gaussian radius of each injection site in UV units.
 * 0.13 ≈ 1/8 of screen width — creates broad "band" coverage.
 * Large enough that adjacent sites partially overlap, blending into smooth bands.
 */
const ANCHOR_RADIUS = 0.13;

/**
 * Global scale for anchor site impulses (multiplies all ANCHOR_FORCES).
 * Chosen ~0.5× BODY_FORCE_SCALE so anchor sites are a persistent background
 * stirrer without overwhelming the stream-function body force.
 * Equilibrium contribution per site ≈ scale × force_mag / (1 - VEL_DISSIPATION)
 *   = 0.00035 × 1.0 / 0.005 = 0.07 grid-cells/step peak at site centre.
 */
const ANCHOR_SCALE = 0.00035;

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
  0.65,  // 0 — north polar cap:       weaker, stable polar vortex
  1.00,  // 1 — north temperate jet:   full jet amplitude
  0.85,  // 2 — north subtropical:     return flow
  1.50,  // 3 — equatorial zone:       strongest (Jupiter superrotation)
  0.85,  // 4 — south subtropical:     mirrors zone 2
  0.70,  // 5 — south temperate/polar: slightly weaker than north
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

// ─── Component ────────────────────────────────────────────────────────────────

export function FluidScene() {
  const canvasHandleRef = useRef<FluidCanvasHandle>(null);
  const [unsupported, setUnsupported] = useState(false);

  const stateRef = useRef<SimState | null>(null);
  const rafRef = useRef<number>(0);
  const timeRef = useRef<number>(0);
  const paletteRef = useRef<PaletteIndex>(getPaletteIndex());
  const fromPaletteRef = useRef<PaletteIndex>(getPaletteIndex());
  const paletteBlendRef = useRef<number>(1);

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

      const { gl, programs, quad, gpu } = state;
      const { velocity, pressure, dye, divergence, vorticity } = gpu;
      const simW = gpu.width;
      const simH = gpu.height;

      const dt = DT;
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
      // Sample RMS amplitude from mic FFT data each frame (no re-renders).
      // micAmplitudeRef.current ∈ [0, 1] where 1 = very loud.
      let micRms = 0;
      if (mic.stateRef.current === "granted" && mic.analyserRef.current) {
        const analyser = mic.analyserRef.current;
        if (!micFftBuf.current) {
          micFftBuf.current = new Uint8Array(analyser.frequencyBinCount) as Uint8Array<ArrayBuffer>;
        }
        analyser.getByteFrequencyData(micFftBuf.current);
        const buf = micFftBuf.current;
        let sum = 0;
        for (let k = 0; k < buf.length; k++) sum += buf[k];
        micRms = (sum / buf.length) / 255;
        micAmplitudeRef.current = micRms;

        // ── Spike detection: sudden loud burst → random turbulent splat ────
        const prevRms = micPrevRmsRef.current;
        const spike = micRms - prevRms;
        if (spike > 0.18) {
          // Loud spike: inject a random turbulent splat at a random position
          const prog = programs.addForces;
          const src = getReadTarget(velocity);
          const dst = getWriteTarget(velocity);
          gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
          gl.useProgram(prog);
          const bindTexLocal = (name: string, tex: WebGLTexture, slot: number) => {
            gl.activeTexture(gl.TEXTURE0 + slot);
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.uniform1i(gl.getUniformLocation(prog, name), slot);
          };
          bindTexLocal("u_velocity", src.texture, 0);
          const rx = 0.1 + Math.random() * 0.8;
          const ry = 0.1 + Math.random() * 0.8;
          const angle = Math.random() * Math.PI * 2;
          const mag = spike * 2.5;
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatPos"), rx, ry);
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatForce"), Math.cos(angle) * mag, Math.sin(angle) * mag);
          gl.uniform1f(gl.getUniformLocation(prog, "u_splatRadius"), 0.015 + spike * 0.04);
          gl.uniform1f(gl.getUniformLocation(prog, "u_enabled"), 1.0);
          gl.useProgram(prog);
          gl.bindVertexArray(quad);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          gl.bindVertexArray(null);
          swapPingPong(velocity);
        }
        micPrevRmsRef.current = micRms;
      }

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
        // Scale body force by mic amplitude: quiet = baseline, loud = 3.5× forcing
        const micForceScale = BODY_FORCE_SCALE * (1.0 + micRms * 2.5);
        gl.uniform1f(gl.getUniformLocation(prog, "u_time"), t);
        gl.uniform1f(gl.getUniformLocation(prog, "u_forceScale"), micForceScale);
        gl.uniform1f(gl.getUniformLocation(prog, "u_forceFreq"), BODY_FORCE_FREQ);
        gl.uniform1f(gl.getUniformLocation(prog, "u_noiseMix"), 0.4);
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
        gl.uniform1f(gl.getUniformLocation(prog, "u_anchorScale"),  ANCHOR_SCALE);
        // Sub-AC 2b-iii-B: per-site time-varying calibration uniforms
        gl.uniform1f(gl.getUniformLocation(prog, "u_time"),           t);
        gl.uniform1fv(gl.getUniformLocation(prog, "u_anchorAmp"),   ANCHOR_AMPLITUDES);
        gl.uniform1fv(gl.getUniformLocation(prog, "u_anchorFreq"),  ANCHOR_FREQUENCIES);
        gl.uniform1fv(gl.getUniformLocation(prog, "u_anchorPhase"), ANCHOR_PHASES);
        drawQuad(prog);
        swapPingPong(velocity);
      }

      // ── Stage 3: User splat force (pointer only) ──────────────────────────
      // Sub-AC 3a: splatRadius=0.025 (broad gas touch), 0.3× delta scale.
      {
        const prog = programs.addForces;
        const src = getReadTarget(velocity);
        const dst = getWriteTarget(velocity);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.useProgram(prog);
        bindTex(prog, "u_velocity", src.texture, 0);

        const ptr = pointerRef.current;
        if (ptr.active) {
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatPos"), ptr.x, ptr.y);
          gl.uniform2f(gl.getUniformLocation(prog, "u_splatForce"), ptr.dx * 0.3, ptr.dy * 0.3);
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
        drawQuad(prog);
        swapPingPong(velocity);
      }

      // ── Stage 5.5: Viscous diffusion (Sub-AC 3.2) ────────────────────────
      // Solves (I − ν·dt·∇²) u_new = u_old via N Jacobi iterations.
      // Borrows the divergence scratch buffer (safe: overwritten below in Stage 6).
      //
      // α = 1/(VISCOSITY·dt) — configurable viscosity uniform passed to shader
      // rBeta = 1/(4+α)       — configurable normalization uniform passed to shader
      //
      // Early-out: VISCOSITY=0 → no GPU work (inviscid case).
      // At VISCOSITY=1e-4: α≈10000 >> 4 → near-identity transform; 20 iters accurate.
      if (VISCOSITY > 0 && DIFFUSION_ITERATIONS > 0) {
        const alpha = 1.0 / (VISCOSITY * dt);   // α = 1/(ν·dt) — configurable viscosity
        const rBeta = 1.0 / (4.0 + alpha);       // 1/(4+α)       — normalization factor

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
        gl.uniform3fv(gl.getUniformLocation(prog, "u_colors"),  ANCHOR_DYE_COLORS);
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
          // Position-mapped dye color: x-position drives warm↔cool ratio,
          // y-position drives luma (bright at top, deep at bottom).
          // This produces spatially varied dye that cycles through the palette ramp.
          const dyeR = 0.45 + ptr.x * 0.50;
          const dyeG = 0.25 + ptr.y * 0.35;
          const dyeB = 0.55 - ptr.x * 0.45;
          gl.uniform3f(gl.getUniformLocation(prog, "u_color"),    dyeR, dyeG, dyeB);
          gl.uniform1f(gl.getUniformLocation(prog, "u_radius"),   USER_DYE_RADIUS);
          gl.uniform1f(gl.getUniformLocation(prog, "u_strength"), USER_DYE_STRENGTH);
          drawQuad(prog);
          swapPingPong(dye);
        }
      }

      // ── Stage 9d: Right-click / long-press erase ─────────────────────────
      // Inject near-black dye at the erase cursor position.
      // Uses dyeInject with color=vec3(0,0,0) and high strength to stamp out dye.
      {
        const erase = eraseRef.current;
        if (erase.active) {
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

      // ── Stage 9e: Double-tap vacuum sink ─────────────────────────────────
      // Inject 8 inward-pointing velocity splats in a ring around the sink center.
      // Creates a converging attractor effect — fluid spirals toward the tap point.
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

      // ── Stage 10: Display ─────────────────────────────────────────────────
      // Palette tonemapping + velocity shimmer. GPU bilinear upscale to viewport.
      {
        const handle = canvasHandleRef.current;
        const screenW = handle?.width ?? simW;
        const screenH = handle?.height ?? simH;

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, screenW, screenH);

        const prog = programs.display;
        gl.useProgram(prog);
        bindTex(prog, "u_dye", getReadTarget(dye).texture, 0);
        bindTex(prog, "u_velocity", getReadTarget(velocity).texture, 1);
        gl.uniform1i(gl.getUniformLocation(prog, "u_palette"), paletteRef.current);
        gl.uniform1f(gl.getUniformLocation(prog, "u_time"), t);
        drawQuad(prog);
      }

      rafRef.current = requestAnimationFrame(renderFrame);
    },
    []
  );

  // ─── Initialise on canvas ready ───────────────────────────────────────────

  const handleReady = useCallback(
    (handle: FluidCanvasHandle) => {
      const gl = handle.gl;
      if (!gl) return;

      const advectVelProg    = linkProgram(gl, VERT_SRC, ADVECT_VELOCITY_FRAG);
      const bodyForceProg    = linkProgram(gl, VERT_SRC, BODY_FORCE_FRAG);
      const anchorSitesProg  = linkProgram(gl, VERT_SRC, ANCHOR_SITES_FRAG);
      const addForcesProg    = linkProgram(gl, VERT_SRC, ADD_FORCES_FRAG);
      const vorticityProg    = linkProgram(gl, VERT_SRC, VORTICITY_FRAG);
      const confinementProg  = linkProgram(gl, VERT_SRC, CONFINEMENT_FRAG);
      // Sub-AC 3.2: Viscous diffusion Jacobi solver
      const diffuseVelProg   = linkProgram(gl, VERT_SRC, DIFFUSE_VELOCITY_FRAG);
      const divergenceProg   = linkProgram(gl, VERT_SRC, DIVERGENCE_FRAG);
      const pressureProg     = linkProgram(gl, VERT_SRC, PRESSURE_FRAG);
      const gradSubtractProg = linkProgram(gl, VERT_SRC, GRAD_SUBTRACT_FRAG);
      const advectDyeProg    = linkProgram(gl, VERT_SRC, ADVECT_DYE_FRAG);
      // Sub-AC 3b: Dye injection programs for cloud-blob aesthetics
      const dyeInjectProg     = linkProgram(gl, VERT_SRC, DYE_INJECT_FRAG);
      const dyeBandInjectProg = linkProgram(gl, VERT_SRC, DYE_BAND_INJECT_FRAG);
      const displayProg      = linkProgram(gl, VERT_SRC, DISPLAY_FRAG);

      if (
        !advectVelProg    ||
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
        !displayProg
      ) {
        console.error("[FluidSim] One or more shader programs failed to compile.");
        setUnsupported(true);
        return;
      }

      const programs: FluidPrograms = {
        advectVel:      advectVelProg,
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
      rafRef.current = requestAnimationFrame(renderFrame);
    },
    [renderFrame]
  );

  // ─── Resize ───────────────────────────────────────────────────────────────

  const handleResize = useCallback((width: number, height: number) => {
    const state = stateRef.current;
    if (!state) return;
    state.gl.viewport(0, 0, width, height);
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

        // Request mic on first user gesture (iOS requires gesture context)
        if (mic.stateRef.current === "idle" || mic.stateRef.current === "stopped") {
          mic.requestMic();
        }
      }
    },
    [mic]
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

  // ─── Palette cycling (P key) ─────────────────────────────────────────────

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.code === "KeyP") {
        const next = ((paletteRef.current + 1) % PALETTE_COUNT) as PaletteIndex;
        fromPaletteRef.current = paletteRef.current;
        paletteRef.current = next;
        paletteBlendRef.current = 0;
        notifyPaletteChange(next);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  // ─── Cleanup on unmount ───────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      const state = stateRef.current;
      if (!state) return;
      const { gl, programs, gpu } = state;
      Object.values(programs).forEach((p) => gl.deleteProgram(p));
      destroyFluidState(gl, gpu);
      stateRef.current = null;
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
      <MicIndicator micState={mic.state} />
    </>
  );
}
