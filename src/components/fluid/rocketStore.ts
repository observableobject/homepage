/**
 * rocketStore.ts — Rocket physics state & pub/sub
 *
 * Module-level singleton so both the React overlay component and the
 * imperative WebGL render loop can share rocket state without prop-drilling
 * or React context overhead.
 *
 * Coordinate system: UV space [0,1]² — origin bottom-left, matching the
 * fluid simulation texture coordinate convention.
 *
 * ─── ROCKET_PHYSICS_FIDELITY ─────────────────────────────────────────────
 * Configurable constant that scales all two-way coupling strengths:
 *   - Pressure-driven drift force on rocket
 *   - Thruster velocity injection into fluid
 *   - Wake disturbance injection
 *   - Mouse-proximity push/pull forces
 *
 * Range: 0.0 (no coupling) → 1.0 (default) → 2.0+ (exaggerated)
 * Tune this single constant to control how strongly the rocket and fluid
 * interact without touching individual force calculations.
 */

// ─── Physics fidelity ─────────────────────────────────────────────────────────

/**
 * Master coupling strength scalar for all rocket ↔ fluid interactions.
 * Scale this to tune responsiveness without touching force math.
 *
 * 0.5 = subtle, screensaver-like drift
 * 1.0 = default — visible, plausible coupling
 * 2.0 = exaggerated — rocket strongly driven by fluid, strong wake
 */
export const ROCKET_PHYSICS_FIDELITY = 1.0;

/**
 * How many render frames between WebGL2 readPixels density samples.
 *
 * readPixels causes a GPU → CPU sync stall.  Sampling every 4 frames
 * (~15 Hz at 60 fps) keeps the physics coupling visually responsive while
 * limiting sync stalls to once per four frames — budget ≈ 1 ms of the
 * 16.7 ms frame budget, negligible on all modern GPUs.
 *
 * Increase this value (e.g. 8 or 16) if profiling shows frame-time spikes.
 * Decrease toward 1 for maximum coupling responsiveness (not recommended
 * for performance-constrained devices).
 */
export const DENSITY_SAMPLE_INTERVAL = 4;

// ─── Rocket dimensions ────────────────────────────────────────────────────────

/** Rocket body half-length in UV units (~2% of screen height). */
export const ROCKET_LENGTH_UV = 0.04;

/** Rocket body half-width in UV units. */
export const ROCKET_WIDTH_UV = 0.016;

/**
 * Distance from the rocket centroid to the nozzle exit plane, in UV units.
 *
 * The rocket body spans ±ROCKET_LENGTH_UV around the centroid (total length
 * 2 × 0.04 = 0.08 UV).  The nozzle bell base sits at +ROCKET_LENGTH_UV (tail
 * end) in local space; adding NOZZLE_H (8 px / ~viewport height) pushes the
 * exit plane a fraction further.  In UV terms a good approximation is 70% of
 * the body half-length, matching the inline NOZZLE_OFFSET = 0.028 used in
 * FluidScene.tsx Stage 5.6.D.
 *
 * Any module needing the nozzle world position should call
 * `getThrusterInjectionUV()` rather than duplicating this offset math.
 */
// ── Nozzle pixel geometry (must mirror RocketOverlay.tsx) ────────────────────
// BODY_HALF_LEN=32px + NOZZLE_H=8px = 40px from centroid to nozzle bell exit.
// Add NOZZLE_MARGIN_PX below that for a clean visual separation.
const _BODY_HALF_LEN_PX = 32;
const _NOZZLE_H_PX      = 8;
const _NOZZLE_MARGIN_PX = 6; // extra px below nozzle bell before injection point

/**
 * Compute nozzle exit UV offset dynamically from the live viewport height.
 * Converts the SVG pixel position of the nozzle exit into UV space so the
 * exhaust origin always aligns with the rocket graphic regardless of viewport size.
 *
 * Called once per frame by getThrusterInjectionUV() — zero allocation.
 */
function _nozzleOffsetUV(): number {
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  return (_BODY_HALF_LEN_PX + _NOZZLE_H_PX + _NOZZLE_MARGIN_PX) / vh;
}

/** @deprecated kept for external callers that read this constant directly */
export const NOZZLE_OFFSET_UV = 0.055;

// ─── Sub-AC 5a: Thruster injection point ─────────────────────────────────────

/**
 * Compute the world-space UV position of the rocket nozzle exit this frame.
 *
 * The nozzle is located BEHIND the rocket centroid along the exhaust axis:
 *
 *   exhaustDir = (−sin θ, −cos θ)   (opposite to nose heading)
 *   nozzleUV   = centroid + exhaustDir × NOZZLE_OFFSET_UV
 *
 * Heading convention (matches RocketOverlay and FluidScene):
 *   angle = 0     → nose points straight up   (+Y in UV space)
 *   angle = π/2   → nose points right          (+X)
 *   Clockwise-positive (screen convention).
 *
 * Called every frame — reads live rocketState, zero allocation (no object
 * allocation on hot path because callers can destructure into locals).
 *
 * Usage (FluidScene render loop):
 * ```
 * const { x: nozzleX, y: nozzleY } = getThrusterInjectionUV();
 * ```
 *
 * @returns Object with `x` and `y` UV coordinates of the nozzle exit.
 *   Coordinates may be outside [0,1] when the rocket is near a toroidal wrap
 *   boundary — callers that pass UV to WebGL uniforms should wrap as needed,
 *   or let the clamped sampler handle it (GPU clamping is fine for splats).
 */
export function getThrusterInjectionUV(): { x: number; y: number } {
  const a = rocketState.angle;
  const exhaustX = -Math.sin(a);
  const exhaustY = -Math.cos(a);
  const offset = _nozzleOffsetUV();
  return {
    x: rocketState.x + exhaustX * offset,
    y: rocketState.y + exhaustY * offset,
  };
}

// ─── Sub-AC 9a-i: Rocket bounding region sampler ─────────────────────────────

/**
 * Named zones around the rocket bounding area.
 *
 *   front  — points ahead of the nose (pressure bow wave)
 *   left   — points along the rocket's left flank
 *   right  — points along the rocket's right flank
 *   rear   — points behind the nozzle (wake / exhaust region)
 */
export type BoundingSampleZone = 'front' | 'left' | 'right' | 'rear';

/** A single UV sample point produced by getRocketBoundingSamples(). */
export interface BoundingSamplePoint {
  /** World-space UV X coordinate ∈ [0,1] (may exceed for wrapped boundary). */
  x: number;
  /** World-space UV Y coordinate ∈ [0,1] (may exceed for wrapped boundary). */
  y: number;
  /** Zone that this point belongs to. */
  zone: BoundingSampleZone;
}

/**
 * Local-space sample point descriptor.
 *
 * Expressed in rocket-body coordinates:
 *   fwd  — offset along the nose (heading) direction, in UV units.
 *          Positive = toward nose, negative = toward nozzle/tail.
 *   lat  — offset perpendicular (rightward) to the heading, in UV units.
 *          Positive = rocket's right side, negative = rocket's left side.
 *
 * These are transformed to world UV space each tick by getRocketBoundingSamples()
 * using the live rocketState angle.
 */
interface LocalSample {
  fwd: number;
  lat: number;
  zone: BoundingSampleZone;
}

// ── Sample layout in local rocket body coordinates ───────────────────────────
//
// Body geometry (from rocketStore constants):
//   half-length = ROCKET_LENGTH_UV = 0.04
//   half-width  = ROCKET_WIDTH_UV  = 0.016
//   nozzle exit offset from centroid = NOZZLE_OFFSET_UV = 0.028
//
// Sample margins — offset sample points just outside the bounding box so
// they read fluid *around* the rocket rather than under it.
const _FRONT_MARGIN = 0.012;  // UV — clearance ahead of nose tip
const _SIDE_MARGIN  = 0.014;  // UV — clearance outside rocket flank
const _REAR_MARGIN  = 0.016;  // UV — clearance behind nozzle exit

const _LOCAL_SAMPLES: readonly LocalSample[] = [
  // ── Front zone (3 points) ────────────────────────────────────────────────
  // Straight ahead of nose — catches incoming pressure bow wave.
  { fwd:  ROCKET_LENGTH_UV + _FRONT_MARGIN,              lat:  0,             zone: 'front' },
  // Front-left and front-right corners — detect lateral pressure asymmetry
  // that creates yaw-inducing torque (used by future angular drag system).
  { fwd:  ROCKET_LENGTH_UV,                              lat: -ROCKET_WIDTH_UV, zone: 'front' },
  { fwd:  ROCKET_LENGTH_UV,                              lat:  ROCKET_WIDTH_UV, zone: 'front' },

  // ── Left flank (3 points) ────────────────────────────────────────────────
  // Three points along the rocket's left side (negative lateral): fore, mid, aft.
  // Lateral offset = half-width + margin so the sample is outside the hull.
  { fwd:  ROCKET_LENGTH_UV * 0.5,  lat: -(ROCKET_WIDTH_UV + _SIDE_MARGIN), zone: 'left' },
  { fwd:  0,                       lat: -(ROCKET_WIDTH_UV + _SIDE_MARGIN), zone: 'left' },
  { fwd: -ROCKET_LENGTH_UV * 0.5,  lat: -(ROCKET_WIDTH_UV + _SIDE_MARGIN), zone: 'left' },

  // ── Right flank (3 points) ───────────────────────────────────────────────
  // Mirror of left flank.
  { fwd:  ROCKET_LENGTH_UV * 0.5,  lat:  ROCKET_WIDTH_UV + _SIDE_MARGIN,   zone: 'right' },
  { fwd:  0,                       lat:  ROCKET_WIDTH_UV + _SIDE_MARGIN,   zone: 'right' },
  { fwd: -ROCKET_LENGTH_UV * 0.5,  lat:  ROCKET_WIDTH_UV + _SIDE_MARGIN,   zone: 'right' },

  // ── Rear zone (4 points) ─────────────────────────────────────────────────
  // Just behind the nozzle exit — wake injection and exhaust coupling sample here.
  { fwd: -(NOZZLE_OFFSET_UV + _REAR_MARGIN),             lat:  0,             zone: 'rear' },
  // Rear-left and rear-right flanks — for asymmetric wake / fluid bleedback.
  { fwd: -ROCKET_LENGTH_UV,                              lat: -ROCKET_WIDTH_UV, zone: 'rear' },
  { fwd: -ROCKET_LENGTH_UV,                              lat:  ROCKET_WIDTH_UV, zone: 'rear' },
  // Far wake point — catches the longer exhaust plume downstream.
  { fwd: -(NOZZLE_OFFSET_UV + _REAR_MARGIN * 3),         lat:  0,             zone: 'rear' },
] as const;

/** Total number of bounding sample points. */
export const BOUNDING_SAMPLE_COUNT = _LOCAL_SAMPLES.length; // 13

// ─── Sub-AC 9a-ii: Pressure sample output buffer ──────────────────────────────

/**
 * Pre-allocated flat array of scalar pressure values sampled at the rocket
 * bounding points each DENSITY_SAMPLE_INTERVAL frames.
 *
 * Layout: pressureSamples[i] corresponds to getRocketBoundingSamples()[i].
 *   - Index order matches _LOCAL_SAMPLES / _boundingPool (front, left, right, rear).
 *   - Values are the R-channel of the RGBA16F pressure texture, which holds the
 *     Poisson-solved scalar pressure field ∈ (−∞, +∞).
 *   - Positive = high pressure (e.g. in front of fast-moving body).
 *   - Negative = low pressure / suction (e.g. behind body in wake region).
 *
 * Updated by FluidScene render loop (readPixels from pressure FBO) on the same
 * cadence as localDensity (every DENSITY_SAMPLE_INTERVAL frames, ≈ 15 Hz).
 *
 * Downstream consumers (pressure-drift coupling in RocketOverlay) read this
 * array to compute net force from the local pressure field asymmetry:
 *
 *   frontPressure = mean(pressureSamples[zones === 'front'])
 *   rearPressure  = mean(pressureSamples[zones === 'rear'])
 *   pressureDelta = frontPressure - rearPressure
 *   // High front pressure → push rocket backward (drag); high rear → suction pull
 *
 * Initialised to zero; remains zero until the first readback fires.
 */
export const pressureSamples = new Float32Array(BOUNDING_SAMPLE_COUNT);

// Pre-allocated output pool — updated in-place each tick (zero allocation on hot path).
const _boundingPool: BoundingSamplePoint[] = _LOCAL_SAMPLES.map(s => ({
  x: 0,
  y: 0,
  zone: s.zone,
}));

/**
 * Compute world-space UV sample points around the rocket bounding area.
 *
 * Called every render tick by fluid coupling systems.  Returns BOUNDING_SAMPLE_COUNT
 * (13) points spread across four zones — front, left flank, right flank, rear —
 * positioned just outside the rocket hull in UV space.
 *
 * ## Coordinate transform
 *
 * Each local sample (fwd, lat) is rotated into world UV space using the live
 * rocketState heading:
 *
 *   headingX = sin(angle),   headingY = cos(angle)   // nose direction
 *   rightX   = cos(angle),   rightY   = -sin(angle)  // perpendicular rightward
 *
 *   worldX = rocketState.x + fwd × headingX + lat × rightX
 *   worldY = rocketState.y + fwd × headingY + lat × rightY
 *
 * Angle convention matches rocketStore / RocketOverlay: 0 = nose up (+Y), clockwise+.
 *
 * ## Performance
 *
 * - Returns the **same pre-allocated array** each call — no heap allocation.
 * - Objects inside the array are mutated in-place.
 * - Callers must NOT store references to individual BoundingSamplePoint objects
 *   across frames; use the values immediately or copy x/y into locals.
 * - 13 float-pair computations per frame: ~26 multiplications — < 1 µs on any CPU.
 *
 * ## Usage
 *
 * ```ts
 * const pts = getRocketBoundingSamples();
 * for (const pt of pts) {
 *   const tx = Math.floor(pt.x * simW);
 *   const ty = Math.floor(pt.y * simH);
 *   // ... readPixels or inject at (tx, ty)
 * }
 * ```
 *
 * @returns Mutable pre-allocated array of BoundingSamplePoint (length = BOUNDING_SAMPLE_COUNT).
 *   UV coordinates may lie outside [0,1] near toroidal boundaries —
 *   clamp or wrap as appropriate for the consumer (GPU clamped samplers handle it fine).
 */
export function getRocketBoundingSamples(): BoundingSamplePoint[] {
  const { x, y, angle } = rocketState;

  // Heading (nose) direction
  const hx = Math.sin(angle);
  const hy = Math.cos(angle);
  // Rightward (lateral) direction — 90° CW from heading
  const rx =  Math.cos(angle);
  const ry = -Math.sin(angle);

  for (let i = 0; i < _LOCAL_SAMPLES.length; i++) {
    const s = _LOCAL_SAMPLES[i];
    const pt = _boundingPool[i];
    pt.x = x + s.fwd * hx + s.lat * rx;
    pt.y = y + s.fwd * hy + s.lat * ry;
    // pt.zone is set at allocation time and never changes
  }

  return _boundingPool;
}

// ─── State ────────────────────────────────────────────────────────────────────

export interface RocketState {
  /** X position in UV space [0, 1] — left to right. */
  x: number;
  /** Y position in UV space [0, 1] — bottom to top (WebGL convention). */
  y: number;
  /** Heading angle in radians. 0 = pointing up (+Y). Clockwise positive. */
  angle: number;
  /** Velocity X in UV/frame. */
  vx: number;
  /** Velocity Y in UV/frame. */
  vy: number;
  /** Thrust active this frame (from arrow key / joystick up). */
  thrusting: boolean;
  /**
   * Analog thrust magnitude ∈ [0, 1].
   * Arrow keys always produce 1.0 when thrusting.
   * Joystick scales linearly with knob deflection beyond the dead zone,
   * so a gentle nudge produces proportionally less thrust AND exhaust injection.
   * 0.0 when neither thrust source is active.
   */
  thrustMagnitude: number;
  /** Braking active this frame (arrow key down). */
  braking: boolean;
  /** Rotation direction: -1 left, 0 none, +1 right. */
  rotationDir: -1 | 0 | 1;
  /**
   * Local fluid dye density sampled at the rocket's UV position each frame.
   *
   * BT.601 luma of the dye RGBA32F texel at (rocketState.x, rocketState.y).
   * Range [0, 1] — 0 = empty / black fluid, 1 = fully saturated dye.
   *
   * Sampled via WebGL2 readPixels from the dye FBO every DENSITY_SAMPLE_INTERVAL
   * frames (≈ 4 frames at 60 fps → 15 Hz).  Used by Sub-AC 4b pressure-drift
   * coupling to compute a density gradient force on the rocket.
   *
   * Updated by FluidScene render loop.  Read by RocketOverlay physics tick.
   */
  localDensity: number;

  /**
   * Sub-AC 4b: Density gradient X component at the rocket's UV position.
   *
   * Central-difference approximation:
   *   (ρ(x+h, y) − ρ(x−h, y)) / (2h)
   * where h = DENSITY_GRAD_STEP UV units (≈ 4 texels at 256-wide grid).
   *
   * Positive = density increases rightward.
   * Force applied: vx -= PRESSURE_DRIFT_K × FIDELITY × densityGradX
   * (negative gradient → repulsion from bright zones, attraction toward dark)
   *
   * Sampled alongside localDensity in FluidScene render loop.
   * Held constant between sample intervals (every DENSITY_SAMPLE_INTERVAL frames).
   */
  densityGradX: number;

  /**
   * Sub-AC 4b: Density gradient Y component at the rocket's UV position.
   *
   * Central-difference approximation:
   *   (ρ(x, y+h) − ρ(x, y−h)) / (2h)
   * where h = DENSITY_GRAD_STEP UV units.
   *
   * Positive = density increases upward (WebGL bottom-left convention matches UV).
   * Force applied: vy -= PRESSURE_DRIFT_K × FIDELITY × densityGradY
   *
   * Sampled alongside localDensity in FluidScene render loop.
   */
  densityGradY: number;

  // ─── Sub-AC 1: Pressure field gradient ───────────────────────────────────

  /**
   * Sub-AC 1: Pressure gradient X component at the rocket's UV position.
   *
   * Central-difference approximation of the Navier-Stokes pressure field
   * (R channel of the Jacobi-solved pressure ping-pong RGBA32F texture):
   *   pressureGradX = (p(x+h, y) − p(x−h, y)) / (2h)
   * where h = PRESSURE_GRAD_STEP texels (same step as density gradient).
   *
   * Positive = pressure increases rightward.
   * The vector (pressureGradX, pressureGradY) points toward the highest-pressure
   * neighbour; the direction toward lowest pressure is its negation.
   *
   * Force applied to rocket: vx -= PRESSURE_DRIFT_K × FIDELITY × pressureGradX
   * (subtracting gradient → rocket drifts toward lowest-pressure neighbour cell)
   *
   * Sampled from the pressure FBO every DENSITY_SAMPLE_INTERVAL frames
   * alongside density — no additional GPU→CPU sync stalls.
   * Held constant between sample intervals.
   */
  pressureGradX: number;

  /**
   * Sub-AC 1: Pressure gradient Y component at the rocket's UV position.
   *
   * Central-difference approximation:
   *   pressureGradY = (p(x, y+h) − p(x, y−h)) / (2h)
   *
   * Positive = pressure increases upward (bottom-left origin, WebGL/UV convention).
   * Force applied: vy -= PRESSURE_DRIFT_K × FIDELITY × pressureGradY
   * → rocket drifts toward the lowest-pressure neighbour cell each frame.
   *
   * Sampled alongside pressureGradX in FluidScene render loop.
   */
  pressureGradY: number;

  // ─── Sub-AC 6a-i: Heading vector & speed scalar ──────────────────────────

  /**
   * Normalized heading vector X component — nose direction in UV space.
   *
   * Derived from rocketState.angle each physics tick:
   *   headingX = sin(angle)
   *
   * Angle convention: 0 = nose up (+Y), clockwise-positive.
   * At angle=0: headingX=0 (pointing straight up).
   * At angle=π/2: headingX=1 (pointing right).
   *
   * Always a unit vector — precomputed to avoid repeated trig in downstream
   * systems (fluid injection, wake placement, thruster splat direction).
   */
  headingX: number;

  /**
   * Normalized heading vector Y component — nose direction in UV space.
   *
   * Derived from rocketState.angle each physics tick:
   *   headingY = cos(angle)
   *
   * At angle=0: headingY=1 (pointing straight up).
   * At angle=π/2: headingY=0 (pointing right).
   */
  headingY: number;

  /**
   * Normalized thruster-facing vector X component — exhaust direction in UV space.
   *
   * Opposite of the heading vector:
   *   thrusterFacingX = -headingX = -sin(angle)
   *
   * Points from the rocket centroid toward the nozzle exit plane.
   * Used by fluid injection to orient the thruster exhaust splat correctly —
   * exhaust is injected in this direction so the resulting velocity field
   * pushes fluid away from the nozzle (reaction thrust effect).
   */
  thrusterFacingX: number;

  /**
   * Normalized thruster-facing vector Y component — exhaust direction in UV space.
   *
   * Opposite of the heading vector:
   *   thrusterFacingY = -headingY = -cos(angle)
   *
   * At angle=0: thrusterFacingY=-1 (exhaust points straight down).
   */
  thrusterFacingY: number;

  /**
   * Current rocket speed scalar in UV/s.
   *
   * Euclidean magnitude of the velocity vector:
   *   speed = sqrt(vx² + vy²)
   *
   * Computed once per physics tick after velocity integration and clamping,
   * so it always reflects the post-clamp speed (≤ MAX_SPEED / dt).
   *
   * Used by:
   *   - Wake injection scaling (faster rocket → stronger wake)
   *   - Thruster exhaust magnitude (proportional to speed when thrusting)
   *   - Visual flame intensity (brighter at higher thrust)
   *
   * Units: UV/s (same as vx, vy).
   */
  speed: number;

  /**
   * Fluid velocity X at the rocket's UV position, sampled from the velocity FBO.
   * In simulation grid units — scaled by FLUID_CURRENT_K in RocketOverlay to UV/s.
   * Updated every DENSITY_SAMPLE_INTERVAL frames. Zero until first sample.
   */
  fluidVx: number;
  /**
   * Fluid velocity Y at the rocket's UV position.
   */
  fluidVy: number;
}

// ─── Singleton state ──────────────────────────────────────────────────────────

/**
 * Live rocket state — mutated directly by physics/input systems each frame.
 * Read by RocketOverlay for SVG rendering.
 */
export const rocketState: RocketState = {
  x: 0.5,
  y: 0.5,
  angle: 0,
  vx: 0,
  vy: 0,
  thrusting: false,
  thrustMagnitude: 0,
  braking: false,
  rotationDir: 0,
  localDensity: 0,
  densityGradX: 0,
  densityGradY: 0,
  // Sub-AC 1: pressure field gradient — initialised to zero (no coupling before first sample)
  pressureGradX: 0,
  pressureGradY: 0,
  // Sub-AC 6a-i: heading vector & speed scalar — initialised to angle=0 (nose up)
  headingX: 0,   // sin(0) = 0
  headingY: 1,   // cos(0) = 1
  thrusterFacingX: 0,  // -sin(0) = 0
  thrusterFacingY: -1, // -cos(0) = -1
  speed: 0,
  fluidVx: 0,
  fluidVy: 0,
};

/**
 * Randomise rocket spawn position within safe viewport margins.
 * Called once on mount by RocketOverlay.
 *
 * Keeps rocket away from edges (15% margin) so it doesn't immediately
 * interact with boundary conditions in the fluid sim.
 */
export function spawnRocketRandom(): void {
  const margin = 0.15;
  rocketState.x = margin + Math.random() * (1 - 2 * margin);
  rocketState.y = margin + Math.random() * (1 - 2 * margin);
  rocketState.angle = (Math.random() - 0.5) * Math.PI * 2; // random heading
  rocketState.vx = 0;
  rocketState.vy = 0;
  rocketState.thrusting = false;
  rocketState.thrustMagnitude = 0;
  rocketState.braking = false;
  rocketState.rotationDir = 0;
  // Sub-AC 1: reset pressure gradient — will be re-sampled on next interval
  rocketState.pressureGradX = 0;
  rocketState.pressureGradY = 0;
  // Sub-AC 6a-i: derive heading vector from initial random angle
  rocketState.headingX = Math.sin(rocketState.angle);
  rocketState.headingY = Math.cos(rocketState.angle);
  rocketState.thrusterFacingX = -rocketState.headingX;
  rocketState.thrusterFacingY = -rocketState.headingY;
  rocketState.speed = 0;
  rocketState.fluidVx = 0;
  rocketState.fluidVy = 0;
}

// ─── Joystick input (touch) ───────────────────────────────────────────────────

/**
 * Module-level joystick input state — mutated by VirtualJoystick touch
 * handlers and read by useRocketInput.getSnapshot() each rAF frame.
 *
 * dx        ∈ [-1,+1]: horizontal displacement (positive = right → CW rotation)
 * dy        ∈ [-1,+1]: vertical displacement  (positive = down → brake; negative = up → thrust)
 * magnitude ∈ [0,1]:   Euclidean length of (dx, dy), clamped to 1.
 *                       Computed once on write, read many times per frame — zero alloc hot path.
 * active: true while a touch is tracked (false after touchend/touchcancel)
 *
 * Center-tap semantics: when active=true but magnitude is within the dead zone
 * (< JOY_DEAD in useRocketInput), useRocketInput.getSnapshot() treats it as a
 * brake signal — a deliberate "stop here" tap at ring centre.
 */
export const joystickInput = {
  dx: 0,
  dy: 0,
  /** Pre-computed vector magnitude ∈ [0,1]. Updated on every setJoystickInput call. */
  magnitude: 0,
  active: false,
};

/**
 * Called by VirtualJoystick onMove — updates joystick input state.
 * dx/dy are normalized knob offsets in [-1, +1].
 * magnitude is pre-computed by VirtualJoystick (already dead-zone filtered);
 * if omitted it is computed here as a fallback.
 */
export function setJoystickInput(dx: number, dy: number, magnitude?: number): void {
  joystickInput.dx = dx;
  joystickInput.dy = dy;
  // Accept pre-computed magnitude from VirtualJoystick (already dead-zone
  // filtered) or compute it here.  Clamp to 1.0 guards floating-point overshoot.
  joystickInput.magnitude =
    magnitude !== undefined
      ? Math.min(magnitude, 1.0)
      : Math.min(Math.sqrt(dx * dx + dy * dy), 1.0);
  joystickInput.active = true;
}

/**
 * Called by VirtualJoystick onRelease — clears joystick input state.
 */
export function clearJoystickInput(): void {
  joystickInput.dx = 0;
  joystickInput.dy = 0;
  joystickInput.magnitude = 0;
  joystickInput.active = false;
}

// ─── Listeners ────────────────────────────────────────────────────────────────

type RocketListener = (state: RocketState) => void;
const _listeners = new Set<RocketListener>();

/**
 * Notify all subscribers that rocket state has changed.
 * Called by RocketOverlay's rAF tick so React re-renders stay in sync.
 */
export function notifyRocketChange(state: RocketState): void {
  for (const fn of _listeners) fn(state);
}

/**
 * Subscribe to rocket state changes. Returns unsubscribe function.
 */
export function subscribeRocket(fn: RocketListener): () => void {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}
