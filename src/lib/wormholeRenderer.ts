/**
 * wormholeRenderer.ts — Wormhole geometry renderer for the overlay canvas.
 *
 * Provides a standalone draw function that renders procedural hyperspace-tunnel
 * geometry onto a 2D CanvasRenderingContext2D — designed to layer on the
 * WarpCanvas (z-index 30) above the fluid sim and rocket SVG.
 *
 * ─── Visual elements ──────────────────────────────────────────────────────────
 *
 *   1. Streaking star lines
 *      Radial velocity trails emanating from the focal point.  Each "star" is a
 *      line segment: tail at r - streakLength, head at r.  Stars advance outward
 *      per frame and reset to the center when they exit the viewport.
 *
 *   2. Vortex mesh rings (optional, WormholeConfig.vortex = true)
 *      Concentric ellipses that simulate perspective rings receding into a
 *      vanishing-point tunnel.  Rings rotate slightly each frame to reinforce
 *      the sense of forward motion.  Cross-spokes connect inner to outer rings
 *      for depth cueing.
 *
 * ─── Usage ────────────────────────────────────────────────────────────────────
 *
 *   // One-time setup (e.g. on warp ENTRY start):
 *   const renderer = createWormholeRenderer({
 *     starCount: 120,
 *     intensity: 0.8,
 *     speed:     0.9,
 *     vortex:    true,
 *   });
 *
 *   // Each rAF tick (from WarpCanvas's imperative rAF loop):
 *   const { ctx, width, height } = warpCanvasRef.current;
 *   ctx.clearRect(0, 0, width, height);
 *   renderer.draw(ctx, width, height, performance.now());
 *
 *   // When the transition ends, stop calling draw — canvas will stay clear.
 *   // Optionally reset internal state for next use:
 *   renderer.reset();
 *
 * ─── Parameter guide ──────────────────────────────────────────────────────────
 *
 *   intensity  ∈ [0, 1]  — master opacity/density multiplier.
 *                          0 = invisible; 1 = full effect.
 *   speed      ∈ [0, 2]  — star velocity multiplier relative to the base speed.
 *                          1 = default speed; 2 = twice as fast.
 *   starCount  ∈ [10, 500] — number of streaking stars.  More = denser field.
 *   vortex     boolean    — whether to draw the concentric vortex mesh rings.
 *   vortexRings ∈ [2, 12] — number of concentric rings in the vortex mesh.
 *   color      CSS color  — base color for all geometry.  Default: '#ffffff'.
 *   originX    ∈ [0, 1]  — focal-point X in normalized canvas coords (0=left, 1=right).
 *   originY    ∈ [0, 1]  — focal-point Y in normalized canvas coords (0=top, 1=bottom).
 *                          Note: canvas Y increases downward, so 0=top, 1=bottom.
 *
 * ─── Relationship to WarpCanvas ───────────────────────────────────────────────
 *
 *   WarpCanvas (WarpCanvas.tsx) owns the HTMLCanvasElement and 2D context.
 *   This module is a pure draw utility — it never creates or owns a canvas.
 *   The caller is responsible for clearing the canvas before each draw call.
 *
 * ─── Performance notes ────────────────────────────────────────────────────────
 *
 *   - All state is pre-allocated in createWormholeRenderer — no per-frame GC.
 *   - Ctx state (fillStyle, strokeStyle, lineWidth, alpha) is restored via
 *     save/restore so the renderer doesn't pollute the caller's context state.
 *   - Vortex mesh uses a single path per ring (beginPath + stroke) rather than
 *     individual moveTo/lineTo calls to minimise canvas state overhead.
 */

// ─── Configuration ────────────────────────────────────────────────────────────

/**
 * Configuration for the wormhole geometry renderer.
 *
 * All fields are optional — a renderer created with `{}` uses sensible defaults
 * and can be reconfigured at runtime via `renderer.setConfig(partial)`.
 */
export interface WormholeConfig {
  /**
   * Master intensity multiplier.
   *
   * Scales both opacity and visual prominence of all rendered elements.
   * 0 = fully invisible; 1 = maximum effect.
   * @default 1
   */
  intensity?: number;

  /**
   * Star velocity multiplier.
   *
   * 1 = base speed (approximately 40% viewport-diagonal per second).
   * 2 = twice the base speed.
   * @default 1
   */
  speed?: number;

  /**
   * Number of streaking star particles.
   * @default 120
   */
  starCount?: number;

  /**
   * Enable the vortex mesh (concentric rotating rings with spokes).
   * @default true
   */
  vortex?: boolean;

  /**
   * Number of concentric rings in the vortex mesh.
   * Ignored when `vortex = false`.
   * @default 6
   */
  vortexRings?: number;

  /**
   * Base color for all geometry (CSS color string).
   *
   * Both stars and vortex mesh are derived from this color.
   * The renderer modulates opacity independently — the color value controls hue
   * only; do not include alpha here.
   * @default '#ffffff'
   */
  color?: string;

  /**
   * Focal-point X in normalized canvas space (0 = left, 1 = right).
   * @default 0.5
   */
  originX?: number;

  /**
   * Focal-point Y in normalized canvas space (0 = top, 1 = bottom).
   * @default 0.5
   */
  originY?: number;

  /**
   * Streak length multiplier — scales the base streak length of each star.
   *
   * 1.0 = default length.  Increase to make stars appear as longer velocity
   * trails (simulates acceleration into the warp tunnel).  Safe to animate
   * per-frame via setConfig() — takes effect on the next draw call.
   *
   * Typical range: 0.5 (short, gentle) → 3.0 (long, intense).
   * @default 1
   */
  streakMultiplier?: number;
}

// ─── Internal state types ─────────────────────────────────────────────────────

/** Internal per-star state. Pre-allocated; mutated each frame. */
interface StarParticle {
  /** Current radial distance from the focal point (in logical pixels). */
  radius: number;
  /** Direction angle in radians. Randomized on init and on reset. */
  angle: number;
  /** Maximum radius before the star is recycled. */
  maxRadius: number;
  /** Streak length in logical pixels. Grows slightly with radius for perspective. */
  baseLength: number;
  /** Per-star speed multiplier (0.5 – 1.5) — adds variation to the field. */
  speedVariance: number;
  /** Per-star base opacity (0.4 – 1.0). */
  opacity: number;
}

/** Full renderer state: particles + animation bookkeeping. */
interface WormholeState {
  stars: StarParticle[];
  /** Accumulated rotation angle for the vortex mesh (radians). */
  vortexAngle: number;
  /** Timestamp of the previous draw call (ms). Used to compute dt. */
  prevTime: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

/** Base star travel speed in normalized-diagonal units per second. */
const BASE_SPEED_NDU_PER_SEC = 0.4;

/** Vortex mesh rotation speed (radians per second at speed = 1). */
const VORTEX_ROT_SPEED_RAD_PER_SEC = 0.6;

/** Minimum star radius on spawn (fraction of diagonal). Avoids spawning at exact center. */
const MIN_SPAWN_RADIUS_FRAC = 0.01;

/** Maximum streak length at full radius (fraction of diagonal). */
const MAX_STREAK_LENGTH_FRAC = 0.08;

/** Minimum streak length (fraction of diagonal). */
const MIN_STREAK_LENGTH_FRAC = 0.004;

/** Number of sides in each vortex ring polygon approximation. */
const VORTEX_RING_SIDES = 64;

/** Vortex spoke count (radial lines connecting inner/outer rings). */
const VORTEX_SPOKE_COUNT = 8;

// ─── Pseudo-random helpers ────────────────────────────────────────────────────

/**
 * Seeded LCG pseudo-random — deterministic per-star seed so the field looks
 * consistent on first render.  NOT used for security.
 */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return function (): number {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

// ─── Star particle helpers ────────────────────────────────────────────────────

/**
 * Initialize or recycle a single star particle.
 *
 * @param star     The particle to initialize (mutated in place).
 * @param rng      Random number source.
 * @param diagonal Viewport diagonal in logical pixels.
 * @param spawn    When true, scatter the initial radius across [0, maxRadius]
 *                 so the first frame isn't empty.  False on recycle (start at center).
 */
function initStar(
  star: StarParticle,
  rng: () => number,
  diagonal: number,
  spawn: boolean
): void {
  const maxFrac = 0.52; // slightly beyond half-diagonal so stars exit viewport
  star.angle        = rng() * Math.PI * 2;
  star.maxRadius    = diagonal * maxFrac;
  star.baseLength   = diagonal * (MIN_STREAK_LENGTH_FRAC + rng() * (MAX_STREAK_LENGTH_FRAC - MIN_STREAK_LENGTH_FRAC));
  star.speedVariance = 0.5 + rng() * 1.0;       // 0.5 – 1.5
  star.opacity       = 0.4 + rng() * 0.6;       // 0.4 – 1.0
  star.radius        = spawn
    ? rng() * star.maxRadius          // scattered on first frame
    : diagonal * MIN_SPAWN_RADIUS_FRAC; // recycle: start near center
}

// ─── Public API types ─────────────────────────────────────────────────────────

/** Return value of createWormholeRenderer. */
export interface WormholeRenderer {
  /**
   * Draw one frame of wormhole geometry.
   *
   * The caller is responsible for calling `ctx.clearRect(0, 0, w, h)` before
   * this function if they want the previous frame erased.
   *
   * @param ctx       2D rendering context (from WarpCanvas).
   * @param width     Physical pixel width of the canvas buffer.
   * @param height    Physical pixel height of the canvas buffer.
   * @param timestamp Current timestamp in milliseconds (e.g. performance.now()).
   */
  draw(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    timestamp: number
  ): void;

  /**
   * Reset particle positions and vortex rotation.
   *
   * Call this when reusing the renderer after a transition completes, so the
   * next warp starts with a fresh burst rather than mid-travel stars.
   *
   * @param width  Current canvas physical width (needed to re-scatter stars).
   * @param height Current canvas physical height.
   */
  reset(width?: number, height?: number): void;

  /**
   * Update configuration at runtime.
   *
   * Safe to call between frames.  Changes take effect on the next draw call.
   * Star count changes above the initial `starCount` are silently clamped —
   * call `reset()` to recreate the particle pool with the new count.
   */
  setConfig(partial: Partial<WormholeConfig>): void;

  /** Read the currently active resolved configuration. */
  readonly config: Required<WormholeConfig>;
}

// ─── Factory ──────────────────────────────────────────────────────────────────

/**
 * Create a stateful wormhole geometry renderer.
 *
 * Returns a `WormholeRenderer` object whose `.draw()` method can be called
 * each rAF tick to render one frame of streaking stars and/or vortex mesh.
 *
 * @param initialConfig Initial configuration (all fields optional).
 * @returns             WormholeRenderer instance.
 *
 * @example
 * const renderer = createWormholeRenderer({ intensity: 0.8, speed: 1.2 });
 * // In rAF loop:
 * ctx.clearRect(0, 0, w, h);
 * renderer.draw(ctx, w, h, performance.now());
 */
export function createWormholeRenderer(
  initialConfig: WormholeConfig = {}
): WormholeRenderer {
  // ── Resolved config ──────────────────────────────────────────────────────
  const cfg: Required<WormholeConfig> = {
    intensity:        1,
    speed:            1,
    starCount:        120,
    vortex:           true,
    vortexRings:      6,
    color:            "#ffffff",
    originX:          0.5,
    originY:          0.5,
    streakMultiplier: 1,
    ...initialConfig,
  };

  // ── Particle pool ────────────────────────────────────────────────────────
  // Pre-allocate all particles.  Star count cannot grow beyond the initial
  // allocation without calling reset().
  const rng = lcg(0xdeadbeef);

  // Placeholder diagonal until first draw call sets real canvas size
  const initialDiagonal = 1000;

  const stars: StarParticle[] = Array.from(
    { length: cfg.starCount },
    (): StarParticle => {
      const s: StarParticle = {
        radius: 0, angle: 0, maxRadius: 0,
        baseLength: 0, speedVariance: 1, opacity: 1,
      };
      initStar(s, rng, initialDiagonal, true /* scatter on first frame */);
      return s;
    }
  );

  // ── Animation state ──────────────────────────────────────────────────────
  const state: WormholeState = {
    stars,
    vortexAngle: 0,
    prevTime:    -1,
  };

  // ── draw ─────────────────────────────────────────────────────────────────

  function draw(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    timestamp: number
  ): void {
    const intensity = Math.max(0, Math.min(1, cfg.intensity));
    if (intensity === 0) return;

    // ── Delta time ────────────────────────────────────────────────────────
    const dt = state.prevTime < 0
      ? 0.016                            // first frame: assume 60 fps
      : Math.min((timestamp - state.prevTime) / 1000, 0.1); // cap at 100 ms
    state.prevTime = timestamp;

    // ── Geometry parameters ───────────────────────────────────────────────
    const diagonal   = Math.sqrt(width * width + height * height);
    const cx         = cfg.originX * width;
    const cy         = cfg.originY * height;
    const baseSpeed  = diagonal * BASE_SPEED_NDU_PER_SEC;

    ctx.save();

    // ── Streaking star lines ──────────────────────────────────────────────
    drawStars(ctx, width, height, cx, cy, diagonal, baseSpeed, dt, intensity, state, cfg);

    // ── Vortex mesh ───────────────────────────────────────────────────────
    if (cfg.vortex) {
      state.vortexAngle += VORTEX_ROT_SPEED_RAD_PER_SEC * cfg.speed * dt;
      drawVortex(ctx, width, height, cx, cy, diagonal, intensity, state, cfg);
    }

    ctx.restore();
  }

  // ── reset ─────────────────────────────────────────────────────────────

  function reset(width = 1000, height = 1000): void {
    const diagonal = Math.sqrt(width * width + height * height);
    const r2       = lcg(0xdeadbeef);
    for (const star of state.stars) {
      initStar(star, r2, diagonal, true);
    }
    state.vortexAngle = 0;
    state.prevTime    = -1;
  }

  // ── setConfig ─────────────────────────────────────────────────────────

  function setConfig(partial: Partial<WormholeConfig>): void {
    Object.assign(cfg, partial);
  }

  return {
    draw,
    reset,
    setConfig,
    get config() { return cfg; },
  };
}

// ─── Internal draw helpers ────────────────────────────────────────────────────

/**
 * Draw streaking star lines for one frame.
 *
 * Each star is a radial line segment from (radius - streakLength) to (radius)
 * in polar coordinates centered on (cx, cy).  Stars advance outward and are
 * recycled back to the center when they exit the viewport.
 */
function drawStars(
  ctx: CanvasRenderingContext2D,
  _width: number,
  _height: number,
  cx: number,
  cy: number,
  diagonal: number,
  baseSpeed: number,
  dt: number,
  intensity: number,
  state: WormholeState,
  cfg: Required<WormholeConfig>
): void {
  const activeCap = Math.min(
    cfg.starCount,
    state.stars.length
  );

  for (let i = 0; i < activeCap; i++) {
    const star = state.stars[i];

    // ── Advance radius ──────────────────────────────────────────────────
    const advance = baseSpeed * cfg.speed * star.speedVariance * dt;
    star.radius   = Math.max(0, star.radius + advance);

    // ── Recycle when exiting viewport ───────────────────────────────────
    if (star.radius >= star.maxRadius) {
      initStar(star, lcg(i * 0x9e3779b9 + (Date.now() & 0xffff)), diagonal, false);
      continue;
    }

    // ── Compute streak endpoints in Cartesian space ─────────────────────
    const cos   = Math.cos(star.angle);
    const sin   = Math.sin(star.angle);

    // Streak length grows with radius for a perspective "acceleration" feel.
    // streakMultiplier scales the base length — animate 1→3 on tunnel ramp-up
    // to simulate increasing warp speed as the tunnel phase intensifies.
    const radiusFraction = star.radius / star.maxRadius;
    const streakLen = star.baseLength * cfg.streakMultiplier * (0.3 + radiusFraction * 0.7);

    const tailR = Math.max(0, star.radius - streakLen);

    const x1 = cx + cos * tailR;
    const y1 = cy + sin * tailR;
    const x2 = cx + cos * star.radius;
    const y2 = cy + sin * star.radius;

    // ── Line width: thin near center, slightly wider at edge ─────────────
    const lineWidth = 0.5 + radiusFraction * 1.0;

    // ── Opacity: fade in near center, fade out near edge ─────────────────
    const alpha = star.opacity * intensity
      * Math.min(1, radiusFraction * 8)           // fade in over first 12.5% of travel
      * Math.max(0, 1 - (radiusFraction - 0.8) * 5); // fade out over last 20%

    if (alpha <= 0.01) continue;

    // ── Draw streak ───────────────────────────────────────────────────────
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = hexWithAlpha(cfg.color, alpha);
    ctx.lineWidth   = lineWidth;
    ctx.lineCap     = "round";
    ctx.stroke();
  }
}

/**
 * Draw the vortex mesh for one frame.
 *
 * Renders `cfg.vortexRings` concentric polygon approximations of ellipses,
 * where inner rings are smaller (simulating depth recession).  Spokes connect
 * the inner-most ring to the outer-most for a cage effect.  The entire mesh
 * rotates at VORTEX_ROT_SPEED_RAD_PER_SEC × cfg.speed.
 */
function drawVortex(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cx: number,
  cy: number,
  diagonal: number,
  intensity: number,
  state: WormholeState,
  cfg: Required<WormholeConfig>
): void {
  const N           = Math.max(2, cfg.vortexRings);
  const maxRingR    = diagonal * 0.46;   // outer ring radius
  const minRingR    = diagonal * 0.04;   // inner ring radius (perspective vanishing)
  const ringAngle   = state.vortexAngle;

  // ── Draw rings ──────────────────────────────────────────────────────────
  for (let r = 0; r < N; r++) {
    const t        = r / (N - 1);        // 0 = innermost, 1 = outermost
    const ringR    = minRingR + (maxRingR - minRingR) * t;

    // Rings get more opaque and wider as they approach the outer edge,
    // simulating perspective depth.
    const ringOpacity = intensity * (0.08 + t * 0.18);
    const lineWidth   = 0.5 + t * 1.0;

    // Slight elliptical compression (y-axis) for tunnel perspective feel
    const xScale = 1.0;
    const yScale = 0.75 + t * 0.25;  // inner rings more compressed

    // Per-ring rotation offset reinforces the vortex sense of rotation
    const rotOffset = ringAngle + r * (Math.PI / N);

    ctx.beginPath();
    for (let s = 0; s <= VORTEX_RING_SIDES; s++) {
      const theta = (s / VORTEX_RING_SIDES) * Math.PI * 2 + rotOffset;
      const px    = cx + Math.cos(theta) * ringR * xScale;
      const py    = cy + Math.sin(theta) * ringR * yScale;
      if (s === 0) ctx.moveTo(px, py);
      else         ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.strokeStyle = hexWithAlpha(cfg.color, ringOpacity);
    ctx.lineWidth   = lineWidth;
    ctx.stroke();
  }

  // ── Draw spokes ─────────────────────────────────────────────────────────
  // Connect inner ring to outer ring along VORTEX_SPOKE_COUNT radial lines.
  // Spokes co-rotate with the mesh for a unified vortex appearance.
  const spokeOpacity = intensity * 0.06;
  const innerR       = minRingR;
  const outerR       = maxRingR;
  const outerYScale  = 1.0;
  const innerYScale  = 0.75;

  if (spokeOpacity > 0.005) {
    ctx.strokeStyle = hexWithAlpha(cfg.color, spokeOpacity);
    ctx.lineWidth   = 0.5;

    for (let k = 0; k < VORTEX_SPOKE_COUNT; k++) {
      const angle  = ringAngle + (k / VORTEX_SPOKE_COUNT) * Math.PI * 2;
      const ix     = cx + Math.cos(angle) * innerR;
      const iy     = cy + Math.sin(angle) * innerR * innerYScale;
      const ox     = cx + Math.cos(angle) * outerR;
      const oy     = cy + Math.sin(angle) * outerR * outerYScale;

      ctx.beginPath();
      ctx.moveTo(ix, iy);
      ctx.lineTo(ox, oy);
      ctx.stroke();
    }
  }

  // ── Central radial burst (subtle focal-point glow) ──────────────────────
  // A small radial gradient at the focal point to ground the vortex visually.
  const burstR   = diagonal * 0.06;
  const burstAlpha = intensity * 0.25;

  if (burstAlpha > 0.01) {
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, burstR);
    grad.addColorStop(0,   hexWithAlpha(cfg.color, burstAlpha));
    grad.addColorStop(0.4, hexWithAlpha(cfg.color, burstAlpha * 0.4));
    grad.addColorStop(1,   hexWithAlpha(cfg.color, 0));

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, burstR, 0, Math.PI * 2);
    ctx.fill();
  }

  // Suppress unused variable warning for width — used implicitly via cx/cy
  void width;
  void height;
}

// ─── Color utilities ──────────────────────────────────────────────────────────

/**
 * Parse a hex color string and return it with a given alpha as an rgba() string.
 *
 * Handles both 3-digit (#rgb) and 6-digit (#rrggbb) hex colors.
 * Falls back to the color string unchanged if parsing fails.
 *
 * @param hex   CSS color string (e.g. '#ffffff', '#abc').
 * @param alpha Opacity in [0, 1].
 * @returns     `rgba(r, g, b, alpha)` string.
 */
function hexWithAlpha(hex: string, alpha: number): string {
  const h = hex.replace(/^#/, "");
  let r: number, g: number, b: number;

  if (h.length === 3) {
    r = parseInt(h[0] + h[0], 16);
    g = parseInt(h[1] + h[1], 16);
    b = parseInt(h[2] + h[2], 16);
  } else if (h.length === 6) {
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
  } else {
    // Non-hex color — can't inject alpha, return as-is
    return hex;
  }

  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}
