/**
 * seeds.ts — Gray-Scott Reaction-Diffusion Initial State Seeds
 *
 * Defines the pre-seeded initial state for the Gray-Scott simulation.
 * Seeds are placed at biologically-motivated positions across the canvas
 * so the simulation starts with diverse active regions that each evolve
 * into distinct organic patterns.
 *
 * ─── Gray-Scott Model Recap ─────────────────────────────────────────────────
 * Two virtual chemicals, U (food/substrate) and V (catalyst/activator):
 *
 *   ∂U/∂t = Du·∇²U  −  U·V²  +  F·(1−U)
 *   ∂V/∂t = Dv·∇²V  +  U·V²  −  (F+k)·V
 *
 * At rest: U=1, V=0  (food abundant, no catalyst)
 * Seeds: small square/circle patches where V is raised to ~0.25 and
 *        U is depressed to ~0.5, creating an unstable nucleus that
 *        grows into pattern according to F/k parameters.
 *
 * ─── Pattern Archetypes (vary with F/k) ─────────────────────────────────────
 *   mitosis    F≈0.028, k≈0.062  →  self-replicating spots
 *   coral      F≈0.060, k≈0.062  →  branching, coral-like filaments
 *   spots      F≈0.035, k≈0.065  →  leopard / jaguar spots
 *   worms      F≈0.082, k≈0.059  →  labyrinthine maze, brain-like
 *   spirals    F≈0.018, k≈0.051  →  rotating spiral waves
 *
 * ─── Seeding Strategy ───────────────────────────────────────────────────────
 * Rather than a single seed (which grows slowly from one point), we place
 * 8-12 clusters at varied positions so the simulation has multiple active
 * fronts colliding and interacting from the start — this creates richer,
 * more complex emergent structure and avoids the long "blank" period.
 *
 * Each cluster has:
 *  - Normalized position (0-1 in x and y)
 *  - Radius in normalized space (scales with simulation resolution)
 *  - Perturbation amplitude for V (usually 0.2-0.3)
 *  - Number of sub-seeds (spread in a small jitter cloud for the cluster)
 *  - Optional rotation angle for elongated seeds
 */

// ─── Types ───────────────────────────────────────────────────────────────────

/** Biological pattern archetype this cluster is intended to seed. */
export type SeedPatternType =
  | 'mitosis'   // Self-replicating spot division
  | 'coral'     // Branching dendritic filaments
  | 'spots'     // Turing spots (leopard / jaguar)
  | 'worms'     // Labyrinthine / brain coral maze
  | 'spirals';  // Rotating spiral waves

/** Shape of the initial perturbation within the cluster. */
export type SeedShape =
  | 'disk'      // Filled circle
  | 'ring'      // Hollow ring (creates annular initial condition)
  | 'square'    // Filled square (classic Gray-Scott initialization)
  | 'cross'     // Plus-sign shape
  | 'noise';    // Random Gaussian noise within radius (most organic)

/** A single pre-seeded cluster definition. */
export interface GrayScottSeedCluster {
  /** Human-readable label for debugging / art direction. */
  label: string;
  /** Normalized x position (0 = left, 1 = right). */
  x: number;
  /** Normalized y position (0 = top, 1 = bottom). */
  y: number;
  /**
   * Radius in normalized units (relative to simulation width).
   * E.g. 0.02 on a 512px simulation = ~10px radius.
   */
  radius: number;
  /** Number of sub-seed points jittered within the cluster area. */
  subSeeds: number;
  /** V perturbation amplitude (0.2–0.3 for stable seeds). */
  vAmplitude: number;
  /** U depression amount (typically vAmplitude * 2). */
  uDepression: number;
  /** Intended biological pattern archetype. */
  patternType: SeedPatternType;
  /** Shape of the initial perturbation. */
  shape: SeedShape;
  /**
   * Aspect ratio multiplier (>1 stretches in X, <1 stretches in Y).
   * Use for elongated seeds that suggest directional growth.
   */
  aspect?: number;
  /**
   * Rotation of the seed in radians (for oriented elongated seeds).
   */
  angle?: number;
}

// ─── Seed Cluster Definitions ────────────────────────────────────────────────

/**
 * Pre-defined seed clusters distributed across the canvas.
 *
 * Placement philosophy:
 * - Corners get different archetypes so pattern fronts collide at center
 * - Center gets a strong nucleus to seed the dominant mid-canvas region
 * - Edge midpoints break symmetry to prevent boring uniform growth
 * - Clusters near edges grow inward, pushing patterns toward the center
 *
 * Positions intentionally avoid perfect symmetry — biological systems
 * are not perfectly symmetric, and asymmetry creates richer dynamics.
 */
export const SEED_CLUSTERS: readonly GrayScottSeedCluster[] = [

  // ── Region: Upper-Left ─────────────────────────────────────────────────────
  {
    label: 'mitosis-nucleus-topleft',
    x: 0.18,
    y: 0.20,
    radius: 0.018,
    subSeeds: 5,
    vAmplitude: 0.25,
    uDepression: 0.50,
    patternType: 'mitosis',
    shape: 'square',
  },
  {
    label: 'mitosis-satellite-topleft',
    x: 0.28,
    y: 0.14,
    radius: 0.010,
    subSeeds: 3,
    vAmplitude: 0.22,
    uDepression: 0.44,
    patternType: 'mitosis',
    shape: 'disk',
  },

  // ── Region: Upper-Right ────────────────────────────────────────────────────
  {
    label: 'coral-branch-topright',
    x: 0.78,
    y: 0.18,
    radius: 0.022,
    subSeeds: 4,
    vAmplitude: 0.28,
    uDepression: 0.52,
    patternType: 'coral',
    shape: 'cross',
    // Cross shape encourages initial branching into 4 directions
  },
  {
    label: 'coral-tendril-topright',
    x: 0.88,
    y: 0.30,
    radius: 0.012,
    subSeeds: 2,
    vAmplitude: 0.20,
    uDepression: 0.40,
    patternType: 'coral',
    shape: 'noise',
    aspect: 1.8,
    angle: Math.PI * 0.3,
    // Elongated seed suggests tendril growth direction
  },

  // ── Region: Center ────────────────────────────────────────────────────────
  {
    label: 'spots-dominant-center',
    x: 0.50,
    y: 0.48,
    radius: 0.030,
    subSeeds: 7,
    vAmplitude: 0.26,
    uDepression: 0.50,
    patternType: 'spots',
    shape: 'noise',
    // Large noisy disk — grows into classic Turing spots pattern
  },
  {
    label: 'spots-accent-center-offset',
    x: 0.42,
    y: 0.56,
    radius: 0.014,
    subSeeds: 3,
    vAmplitude: 0.23,
    uDepression: 0.46,
    patternType: 'spots',
    shape: 'ring',
    // Ring shape seeds an annular front that grows outward
  },

  // ── Region: Lower-Left ────────────────────────────────────────────────────
  {
    label: 'worms-maze-bottomleft',
    x: 0.20,
    y: 0.76,
    radius: 0.020,
    subSeeds: 6,
    vAmplitude: 0.27,
    uDepression: 0.50,
    patternType: 'worms',
    shape: 'noise',
    aspect: 2.2,
    angle: Math.PI * 0.15,
    // Elongated noise blob seeds labyrinthine growth
  },
  {
    label: 'worms-filament-bottomleft',
    x: 0.10,
    y: 0.62,
    radius: 0.009,
    subSeeds: 2,
    vAmplitude: 0.21,
    uDepression: 0.42,
    patternType: 'worms',
    shape: 'cross',
    aspect: 0.4,
    // Thin cross seeds a thin filament tendency
  },

  // ── Region: Lower-Right ───────────────────────────────────────────────────
  {
    label: 'coral-colony-bottomright',
    x: 0.80,
    y: 0.78,
    radius: 0.025,
    subSeeds: 8,
    vAmplitude: 0.25,
    uDepression: 0.48,
    patternType: 'coral',
    shape: 'noise',
    // Dense multi-point coral colony — richest initial complexity
  },
  {
    label: 'mitosis-cluster-bottomright',
    x: 0.90,
    y: 0.68,
    radius: 0.013,
    subSeeds: 4,
    vAmplitude: 0.24,
    uDepression: 0.48,
    patternType: 'mitosis',
    shape: 'square',
  },

  // ── Region: Left Edge ─────────────────────────────────────────────────────
  {
    label: 'spirals-left-mid',
    x: 0.08,
    y: 0.42,
    radius: 0.016,
    subSeeds: 3,
    vAmplitude: 0.22,
    uDepression: 0.44,
    patternType: 'spirals',
    shape: 'ring',
    // Ring on left edge — can develop rotating excitable-medium dynamics
  },

  // ── Region: Right Edge ────────────────────────────────────────────────────
  {
    label: 'spots-right-mid',
    x: 0.93,
    y: 0.50,
    radius: 0.014,
    subSeeds: 3,
    vAmplitude: 0.23,
    uDepression: 0.46,
    patternType: 'spots',
    shape: 'disk',
  },

  // ── Region: Top Edge (off-center) ─────────────────────────────────────────
  {
    label: 'worms-top-mid',
    x: 0.55,
    y: 0.06,
    radius: 0.015,
    subSeeds: 4,
    vAmplitude: 0.24,
    uDepression: 0.48,
    patternType: 'worms',
    shape: 'noise',
    aspect: 2.5,
    angle: Math.PI * 0.5,
    // Horizontal blob along top edge seeds horizontal filament growth
  },

  // ── Region: Bottom Edge (off-center) ──────────────────────────────────────
  {
    label: 'coral-bottom-mid',
    x: 0.38,
    y: 0.94,
    radius: 0.016,
    subSeeds: 4,
    vAmplitude: 0.25,
    uDepression: 0.50,
    patternType: 'coral',
    shape: 'cross',
  },
] as const;

// ─── Simulation Resolution ───────────────────────────────────────────────────

/**
 * Simulation texture dimensions.
 *
 * 512×512 fits in a single 1MB RGBA float texture (or 512KB for RG).
 * High enough for detailed biological patterns; low enough for 60fps on
 * integrated GPU. The display is upscaled to full-screen via bilinear
 * filtering in the display shader — no loss of visual quality.
 *
 * On high-end desktop, can upgrade to 1024×512 for wider aspect ratio.
 */
export const SIM_WIDTH = 512;
export const SIM_HEIGHT = 512;

// ─── Initial State Generator ─────────────────────────────────────────────────

/** PRNG seeded deterministically (same initial state every load). */
function seededRandom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) & 0xffffffff;
    return (s >>> 0) / 0xffffffff;
  };
}

/**
 * Writes a single seed cluster into a flat RGBA Float32 texture array.
 *
 * The texture stores:
 *   R = U concentration (food)    — initialized to 1.0 everywhere
 *   G = V concentration (catalyst) — 0.0 everywhere, raised at seeds
 *   B = 0.0 (unused — reserved for future per-pixel F/k variation)
 *   A = 1.0 (unused — present for alignment)
 *
 * @param data    - Flat Float32Array (width × height × 4)
 * @param width   - Texture width in pixels
 * @param height  - Texture height in pixels
 * @param cluster - Seed cluster definition
 * @param rng     - Seeded random function
 */
function stampCluster(
  data: Float32Array,
  width: number,
  height: number,
  cluster: GrayScottSeedCluster,
  rng: () => number
): void {
  const cx = cluster.x * width;
  const cy = cluster.y * height;
  const rx = cluster.radius * width;
  const ry = cluster.shape === 'noise' || (cluster.aspect !== undefined && cluster.aspect !== 1)
    ? cluster.radius * height * (cluster.aspect ?? 1)
    : cluster.radius * height;

  const angle = cluster.angle ?? 0;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  const padRadius = Math.max(rx, ry) * 1.5;
  const minX = Math.max(0, Math.floor(cx - padRadius));
  const maxX = Math.min(width - 1, Math.ceil(cx + padRadius));
  const minY = Math.max(0, Math.floor(cy - padRadius));
  const maxY = Math.min(height - 1, Math.ceil(cy + padRadius));

  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const dx = px - cx;
      const dy = py - cy;

      // Rotate into seed local space
      const lx = dx * cosA + dy * sinA;
      const ly = -dx * sinA + dy * cosA;

      // Normalized elliptical distance (0 = center, 1 = edge)
      const nx = lx / rx;
      const ny = ly / ry;
      const dist = Math.sqrt(nx * nx + ny * ny);

      let inside = false;
      let strength = 0;

      switch (cluster.shape) {
        case 'disk':
          inside = dist <= 1.0;
          strength = inside ? Math.max(0, 1 - dist) : 0;
          break;

        case 'square': {
          const sx = Math.abs(lx) / rx;
          const sy = Math.abs(ly) / ry;
          inside = sx <= 1.0 && sy <= 1.0;
          strength = inside ? 1.0 : 0;
          break;
        }

        case 'ring': {
          const innerEdge = 0.5;
          inside = dist >= innerEdge && dist <= 1.0;
          if (inside) {
            // Smooth ring with peak at 0.75 normalized radius
            const t = (dist - innerEdge) / (1.0 - innerEdge);
            strength = Math.sin(t * Math.PI);
          }
          break;
        }

        case 'cross': {
          const armWidth = 0.35;
          const inHoriz = Math.abs(nx) <= 1.0 && Math.abs(ny) <= armWidth;
          const inVert  = Math.abs(ny) <= 1.0 && Math.abs(nx) <= armWidth;
          inside = inHoriz || inVert;
          strength = inside ? 1.0 : 0;
          break;
        }

        case 'noise':
          inside = dist <= 1.0;
          if (inside) {
            // Gaussian envelope × random noise for organic texture
            const gaussian = Math.exp(-dist * dist * 2.5);
            strength = gaussian * (0.5 + rng() * 0.5);
          }
          break;
      }

      if (strength <= 0) continue;

      const idx = (py * width + px) * 4;

      // Apply sub-seed jitter: each pixel in the cluster is independently
      // nudged by a small noise value for variation within the cluster
      const jitter = 0.85 + rng() * 0.15;
      const effectiveStrength = strength * jitter;

      // Depress U (food) and raise V (catalyst)
      // Clamp so multiple overlapping seeds don't go below 0
      const vAdd = cluster.vAmplitude * effectiveStrength;
      const uSub = cluster.uDepression * effectiveStrength;

      data[idx + 0] = Math.max(0.0, data[idx + 0] - uSub);   // U
      data[idx + 1] = Math.min(1.0, data[idx + 1] + vAdd);   // V
      // B and A remain at 0.0 and 1.0
    }
  }
}

/**
 * Generates the initial Gray-Scott simulation state as a Float32Array
 * ready for upload to a WebGL RGBA32F texture.
 *
 * Layout: RGBA where R=U, G=V, B=0, A=1
 * Total size: width × height × 4 × 4 bytes
 *
 * @param width  - Simulation texture width (default: SIM_WIDTH)
 * @param height - Simulation texture height (default: SIM_HEIGHT)
 * @returns Float32Array of size (width × height × 4)
 */
export function generateInitialState(
  width: number = SIM_WIDTH,
  height: number = SIM_HEIGHT
): Float32Array {
  const data = new Float32Array(width * height * 4);

  // Fill U=1, V=0, B=0, A=1 — equilibrium state (food everywhere, no catalyst)
  for (let i = 0; i < width * height; i++) {
    data[i * 4 + 0] = 1.0;  // U
    data[i * 4 + 1] = 0.0;  // V
    data[i * 4 + 2] = 0.0;  // B (unused)
    data[i * 4 + 3] = 1.0;  // A (unused, full alpha)
  }

  // Stamp each seed cluster into the texture
  const rng = seededRandom(42); // Deterministic seed for reproducibility
  for (const cluster of SEED_CLUSTERS) {
    stampCluster(data, width, height, cluster, rng);
  }

  return data;
}

/**
 * Generates a compact Uint8Array version of the initial state for
 * environments that don't support RGBA32F textures (fallback path).
 *
 * U and V are packed as 8-bit values (0–255).
 */
export function generateInitialStateU8(
  width: number = SIM_WIDTH,
  height: number = SIM_HEIGHT
): Uint8Array {
  const f32 = generateInitialState(width, height);
  const u8 = new Uint8Array(width * height * 4);
  for (let i = 0; i < f32.length; i++) {
    u8[i] = Math.round(Math.min(1, Math.max(0, f32[i])) * 255);
  }
  return u8;
}

// ─── Palette-Specific F/k Parameters ────────────────────────────────────────

/**
 * Gray-Scott F (feed) and k (kill) parameters for each color palette.
 * These are the chemically-meaningful values that determine which
 * pattern archetype emerges from the seeds.
 *
 * Tuned from Karl Sims' and Robert Munafo's parameter maps.
 * Each palette gets parameters that genuinely produce the intended biology.
 */
export interface GrayScottParams {
  /** Feed rate — how fast U is replenished. Range: 0.01–0.09 */
  F: number;
  /** Kill rate — how fast V is removed. Range: 0.04–0.07 */
  k: number;
  /** U diffusion rate. Typically 0.16–0.20 */
  Du: number;
  /** V diffusion rate. Typically 0.04–0.10 */
  Dv: number;
}

export const PALETTE_PARAMS: readonly GrayScottParams[] = [
  // Palette 0 — "Mitosis" / coral biome
  // F=0.055, k=0.062: produces self-replicating spots + branching filaments
  // Sits at the boundary of mitosis and coral parameter zones
  {
    F: 0.055,
    k: 0.062,
    Du: 0.16,
    Dv: 0.08,
  },

  // Palette 1 — "Leopard" / Turing spots
  // F=0.035, k=0.065: produces stable Turing spots (leopard / jaguar pattern)
  // Classic Turing instability at this parameter point
  {
    F: 0.035,
    k: 0.065,
    Du: 0.16,
    Dv: 0.08,
  },

  // Palette 2 — "Labyrinth" / brain coral / worms
  // F=0.082, k=0.059: produces labyrinthine maze patterns
  // Resembles brain coral and cerebral folding patterns
  {
    F: 0.082,
    k: 0.059,
    Du: 0.19,
    Dv: 0.05,
  },
] as const;
