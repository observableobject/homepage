/**
 * fluidInit.ts — CPU-side initial conditions for Navier-Stokes fluid simulation
 *
 * Generates Float32Array data for the initial GPU texture uploads.
 * Two fields are seeded here:
 *   1. Velocity field  — large-scale rotational vortices (Sub-AC 2a: visible from frame 0)
 *   2. Dye field       — Jupiter-band / lava-lamp color blobs
 *
 * ─── Velocity initialization strategy ────────────────────────────────────────
 *
 * We superpose N Gaussian vortices, each defined by:
 *   center (cx, cy)  — normalized [0, 1]
 *   σ (sigma)        — Gaussian width in normalized units (wide = gentle rotation)
 *   ω (omega)        — angular velocity in radians/second
 *
 * Gaussian vortex tangential velocity (avoids singularity at r=0):
 *   r²  = (x−cx)² + (y−cy)²        (normalized units)
 *   envelope = exp(−r²/(2σ²))      (Gaussian; peaks 1.0 at center)
 *   ux  = −(y−cy) · ω · envelope · gridHeight   [grid-cells/sec]
 *   uy  = +(x−cx) · ω · envelope · gridWidth    [grid-cells/sec]
 *
 * Derivation: for a vortex at (cx,cy) with angular velocity ω, the
 * tangential velocity at radius r is v_t = ω·r. In normalized coordinates,
 * r_cells = r_norm × gridSize. The tangential direction (CCW) is
 * (-dy/r_norm, dx/r_norm). Therefore:
 *   ux = -(dy/r_norm) × ω × r_norm × gridH = -dy × ω × gridH
 *   uy = +(dx/r_norm) × ω × r_norm × gridW = +dx × ω × gridW
 * The r_norm cancels, eliminating the singularity. The Gaussian envelope
 * concentrates the rotation within radius σ and smoothly attenuates beyond.
 *
 * ─── Units and CFL stability ─────────────────────────────────────────────────
 *
 * Velocity is stored in grid-cells/step (DT=1.0 units). The advection shader:
 *   prevUV = v_uv − vel × texelSize × dt
 * where dt=1.0 (DT constant), texelSize=1/gridSize.
 *
 * CFL condition at DT=1.0: |vel| × DT ≤ 1 grid cell per step
 *   → |vel| ≤ 1.0 grid-cell/step  (MAX_VEL=0.95 for 5% safety margin)
 *
 * Pixels displaced per frame = |vel| / gridSize × screenW:
 *   For vel = 0.696 cells/step: 0.696/512 = 0.00136 UV/step
 *   → 0.00136 × 60fps × 1920px ≈ 157 px/sec → visible majestic sweep ✓
 *
 * Target: 0.5–1.0 pixels/frame for "visible from frame 0" slow vortex rotation.
 *
 * ─── "Low Reynolds number, wide curl radius" interpretation ──────────────────
 *
 * Low Re: wide σ (0.30+) → large-radius, gradual rotation (no turbulence)
 * Wide curl: σ fills 30–60% of domain → rotation visible across the full screen
 * Slow ω: 0.40–0.60 rad/sec → one rotation every 10–16 seconds (stately pace)
 *
 * ─── Randomized layout (Sub-AC 1) ────────────────────────────────────────────
 *
 * Each page load: 3–9 vortices are placed via stratified jitter on a 3×3 grid.
 * One dominant vortex (σ 0.25–0.40) anchors large-scale structure; the rest are
 * medium/small eddies with randomised spin direction and CFL-safe omega values.
 * A Mulberry32 PRNG seeded from Math.random() ensures unique layouts per load
 * while remaining deterministic within a single page session.
 *
 * Signs: positive ω → CCW, negative ω → CW.
 */

// ─── Vortex descriptor ─────────────────────────────────────────────────────────

interface Vortex {
  /** Center X in normalized [0, 1] */
  cx: number;
  /** Center Y in normalized [0, 1] */
  cy: number;
  /**
   * Gaussian half-width in normalized units.
   * σ = 0.30 means velocity reaches 1/e of peak at 30% of domain width.
   * Larger σ → larger radius, wider rotation.
   */
  sigma: number;
  /**
   * Angular velocity in grid-cells/step (DT=1.0 units).
   * Positive = CCW, negative = CW.
   *
   * CFL stability: peak velocity = |ω| × σ × exp(-0.5) × gridSize
   *   must satisfy peak ≤ MAX_VEL = 0.95 grid-cells/step.
   * With σ=0.32, gridSize=512:
   *   safe max |ω| ≈ 0.95 / (0.32 × exp(-0.5) × 512) ≈ 0.0095
   */
  omega: number;
}

// ─── Solver constant ───────────────────────────────────────────────────────────

/**
 * Solver timestep constant — must match DT in FluidScene.tsx.
 * Used for CFL-aware velocity clamping.
 */
const DT = 1.0;

// ─── Seeded PRNG (Mulberry32) ─────────────────────────────────────────────────

/**
 * Mulberry32 PRNG — fast, full-period 32-bit generator, good avalanche.
 * Returns a closure producing uniform [0, 1) floats from a uint32 seed.
 *
 * Reference: https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
 */
function makeMulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return function (): number {
    s += 0x6d2b79f5;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One PRNG instance per page load — unique layout every visit. */
const PAGE_RNG = makeMulberry32((Math.random() * 0xffffffff) >>> 0);

// ─── RNG helpers ──────────────────────────────────────────────────────────────

function rngRange(rng: () => number, lo: number, hi: number): number {
  return lo + rng() * (hi - lo);
}

function rngInt(rng: () => number, lo: number, hi: number): number {
  return Math.floor(lo + rng() * (hi - lo + 1));
}

// ─── Density zone map (Sub-AC 3.2) ────────────────────────────────────────────

/**
 * Number of columns/rows in the density zone grid.
 *
 * 3×3 = 9 zones matches the stratified vortex placement grid and gives fine
 * enough resolution to create visible "rich" vs "sparse" regions without
 * introducing jarring hard-cut seams between zones.
 */
const ZONE_COLS = 3;
const ZONE_ROWS = 3;

/**
 * One cell in the density zone grid.
 *
 * `weight` is the target blob density for this cell relative to the canvas
 * mean.  weight > 1 → above-average density (more/stronger blobs);
 * weight < 1 → sparse region (fewer/weaker blobs).
 *
 * After normalization the mean of all zone weights equals 1.0, so the
 * global blob count is conserved while the spatial distribution is uneven.
 */
interface DensityZone {
  /** Grid column index [0, ZONE_COLS) — maps to normalized x-range. */
  col: number;
  /** Grid row index   [0, ZONE_ROWS) — maps to normalized y-range. */
  row: number;
  /**
   * Normalized density weight.
   * Raw values are drawn from [0.20, 1.80] then divided by their mean so
   * the grid-wide average weight = 1.0.
   * Effective range after normalization: roughly [0.14, 2.40].
   */
  weight: number;
}

/**
 * Builds the 3×3 density zone map at page load.
 *
 * Algorithm:
 *   1. Draw a raw weight from U[0.20, 1.80] for each zone.
 *   2. Normalize all weights by their mean so the global average = 1.0.
 *
 * Result: an array of 9 DensityZone entries in row-major order
 * (index = row × ZONE_COLS + col), suitable for O(1) lookup.
 *
 * @param rng - Seeded PRNG (consumed in-place; continues from vortex RNG)
 */
function buildDensityMap(rng: () => number): DensityZone[] {
  const zones: DensityZone[] = [];
  let totalWeight = 0.0;

  for (let row = 0; row < ZONE_ROWS; row++) {
    for (let col = 0; col < ZONE_COLS; col++) {
      const w = rngRange(rng, 0.20, 1.80);
      zones.push({ col, row, weight: w });
      totalWeight += w;
    }
  }

  // Normalize: mean → 1.0 so total blob mass is preserved globally.
  const mean = totalWeight / zones.length;
  for (const z of zones) {
    z.weight /= mean;
  }

  return zones;
}

/**
 * Returns the density weight for a normalized canvas position (xn, yn).
 *
 * Performs a single integer floor + array index lookup — O(1), safe to
 * call inside a pixel loop without measurable overhead.
 *
 * @param xn  - Normalized x ∈ [0, 1]
 * @param yn  - Normalized y ∈ [0, 1]
 * @param map - Density zone array in row-major order (length ZONE_ROWS × ZONE_COLS)
 */
function getDensityWeight(
  xn: number,
  yn: number,
  map: DensityZone[],
): number {
  const col = Math.min(ZONE_COLS - 1, Math.floor(xn * ZONE_COLS));
  const row = Math.min(ZONE_ROWS - 1, Math.floor(yn * ZONE_ROWS));
  return map[row * ZONE_COLS + col]?.weight ?? 1.0;
}

// ─── Minimum spacing enforcement (Sub-AC 3.1) ─────────────────────────────────

/**
 * Minimum center-to-center distance between any two vortices (normalized [0,1]).
 *
 * Prevents visual clumping and ensures spatially distinct flow structures.
 * With a 3×3 stratification grid (cell width ≈ 0.293), adjacent cells can
 * produce placements as close as ~0.088 normalized units when both vortices
 * jitter toward the shared boundary — well below this threshold.
 *
 * Geometric analysis:
 *   PAD=0.06, GRID=3 → CELL = 0.88/3 ≈ 0.293
 *   Jitter range within each cell: [0.15, 0.85] of CELL
 *   Worst-case adjacent-cell distance (x or y axis only):
 *     (1.0 − 0.85 + 0.15) × CELL = 0.30 × 0.293 ≈ 0.088
 *   Diagonal-adjacent worst case: 0.088 × √2 ≈ 0.124
 *
 * Setting MIN_VORTEX_SPACING = 0.18 rejects adjacent-edge collisions
 * while allowing non-adjacent cells to always satisfy the constraint
 * (non-adjacent minimum distance ≈ 0.88/3 × (2 − 0.85 + 0.15) = 0.38).
 *
 * Exported so callers can tune for testing or alternative aesthetic targets.
 */
export const MIN_VORTEX_SPACING = 0.18;

/**
 * Maximum repositioning attempts per candidate vortex before giving up.
 *
 * On each failed attempt the position is re-jittered within the same cell.
 * With 8 tries, the probability of all samples landing in the forbidden zone
 * is negligible for non-degenerate layouts (< 0.1% empirically).
 *
 * If all attempts fail and the placed count is already ≥ 3 the candidate is
 * skipped; below 3 the last attempted position is used to guarantee the
 * structural minimum.
 */
const MAX_PLACEMENT_ATTEMPTS = 8;

// ─── Pairwise spacing check ────────────────────────────────────────────────────

/**
 * Returns true when `(cx, cy)` is at least `minDist` away from every center
 * already in `placed`.
 *
 * O(N) where N = number of already-accepted vortices (≤ 9 at most).
 *
 * @param cx      - Candidate center X (normalized [0,1])
 * @param cy      - Candidate center Y (normalized [0,1])
 * @param placed  - Array of already-accepted {cx, cy} centers
 * @param minDist - Minimum allowed Euclidean distance (normalized units)
 */
function satisfiesMinSpacing(
  cx: number,
  cy: number,
  placed: ReadonlyArray<{ cx: number; cy: number }>,
  minDist: number,
): boolean {
  const minDist2 = minDist * minDist; // compare squared distances → avoid sqrt
  for (const p of placed) {
    const dx = cx - p.cx;
    const dy = cy - p.cy;
    if (dx * dx + dy * dy < minDist2) return false;
  }
  return true;
}

// ─── Randomized vortex layout (Sub-AC 1 + Sub-AC 3.1) ─────────────────────────

/**
 * Generates 3–9 Gaussian vortices with stratified spatial distribution and
 * minimum-spacing enforcement (Sub-AC 3.1).
 *
 * Strategy:
 *   1. Shuffle a 3×3 grid of cells (Fisher-Yates).
 *   2. For each candidate slot, jitter within the assigned cell and check
 *      pairwise distances against already-placed vortices (satisfiesMinSpacing).
 *   3. If the candidate violates MIN_VORTEX_SPACING, re-jitter within the same
 *      cell and retry up to MAX_PLACEMENT_ATTEMPTS times.
 *   4. On exhaustion: skip the candidate if ≥ 3 vortices are placed; otherwise
 *      accept the last attempted position to preserve the structural minimum.
 *   5. First vortex is dominant (large σ, CCW); remaining alternate CW/CCW.
 *   6. Omega is CFL-calibrated against desktop grid (512) so mobile (192) is
 *      always safe (same formula produces smaller velocities on smaller grid).
 *
 * CFL bound: peak vel = |ω| × σ × exp(−0.5) × gridSize ≤ MAX_VEL = 0.95
 *   → maxOmega = 0.90 / (σ × 0.6065 × 512)
 *
 * @param rng - Seeded PRNG (consumed in-place)
 */
function buildRandomVortices(rng: () => number): Vortex[] {
  const count = rngInt(rng, 3, 9);

  // Shuffle 3×3 cell indices for stratified placement
  const cells = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = cells[i]; cells[i] = cells[j]; cells[j] = tmp;
  }

  const GRID = 3;
  const PAD  = 0.06;                            // keep vortices off the very edge
  const CELL = (1.0 - 2 * PAD) / GRID;          // normalized width of one cell
  const EXP_NEG_HALF = Math.exp(-0.5);           // ≈ 0.6065

  const vortices: Vortex[] = [];
  /** Centers of already-accepted vortices — used for pairwise spacing checks. */
  const placedCenters: Array<{ cx: number; cy: number }> = [];

  for (let k = 0; k < count; k++) {
    const cellIdx = cells[k % cells.length];
    const gx = cellIdx % GRID;
    const gy = Math.floor(cellIdx / GRID);

    // ── Sub-AC 3.1: try up to MAX_PLACEMENT_ATTEMPTS positions in this cell ──
    let cx = 0.0;
    let cy = 0.0;
    let spacingOk = false;

    for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
      // Jitter within cell [0.15 … 0.85] — avoids clumping at cell edges
      cx = PAD + (gx + 0.15 + rng() * 0.70) * CELL;
      cy = PAD + (gy + 0.15 + rng() * 0.70) * CELL;

      if (satisfiesMinSpacing(cx, cy, placedCenters, MIN_VORTEX_SPACING)) {
        spacingOk = true;
        break;
      }
    }

    // After exhausting attempts: skip if we already have the structural minimum
    // (≥ 3 vortices placed); otherwise accept the last position unconditionally
    // to avoid producing a degenerate single-vortex layout.
    if (!spacingOk && placedCenters.length >= 3) {
      continue; // skip this slot — spacing cannot be satisfied
    }
    // If spacingOk === false but placedCenters.length < 3, fall through and use
    // the last attempted (cx, cy) — suboptimal but structurally necessary.

    placedCenters.push({ cx, cy });

    // Size tier: 0 = dominant, 1–2 = medium, 3+ = small
    // NOTE: `k` is the loop counter (original slot), but `vortices.length` is
    // the actual accepted count — use vortices.length for size tiering so that
    // the dominant vortex is always the first *accepted* one.
    const accepted = vortices.length;
    let sigma: number;
    if (accepted === 0) {
      sigma = rngRange(rng, 0.25, 0.40);   // dominant — fills ~50% of domain
    } else if (accepted < 3) {
      sigma = rngRange(rng, 0.12, 0.22);   // medium eddies
    } else {
      sigma = rngRange(rng, 0.06, 0.13);   // small trailing eddies
    }

    // CFL-safe omega: calibrated against desktop grid (512)
    // Dominant vortex: 60–90% of CFL max; others: 30–65%
    const maxOmega = 0.90 / (sigma * EXP_NEG_HALF * 512);
    const fraction = accepted === 0
      ? rngRange(rng, 0.60, 0.90)
      : rngRange(rng, 0.30, 0.65);

    // Dominant is always CCW (GRS analog); others alternate sign with jitter
    const sign = accepted === 0 ? 1 : (rng() < 0.55 ? -1 : 1);
    const omega = sign * maxOmega * fraction;

    vortices.push({ cx, cy, sigma, omega });
  }

  return vortices;
}

/** Randomised vortex set — generated once at module load, stable for full session. */
const VORTEX_CONFIG: Vortex[] = buildRandomVortices(PAGE_RNG);

/**
 * Density zone map — built immediately after vortices so later RNG draws
 * (blob properties, band count) remain deterministic given the same seed.
 *
 * Consuming zone weights before blobs means:
 *   - Zone weights are independent of vortex count/placement.
 *   - Blob intensity modulation is always applied to the same zone grid.
 *   - PAGE_N_BANDS is drawn last, preserving its [4.0, 5.5] range.
 */
const DENSITY_MAP: DensityZone[] = buildDensityMap(PAGE_RNG);

// ─── CFL safety limit for initial velocity upload ─────────────────────────────

/**
 * Maximum velocity magnitude in grid-cells/step.
 *
 * CFL condition at DT=1.0: |vel| × DT ≤ 1.0 grid cell per step.
 * → max |vel| = 1.0 / DT = 1.0 / 1.0 = 1.0 grid-cell/step.
 *
 * Set to 0.95 for a 5% safety margin below the strict CFL limit.
 * Overlapping vortex centers may briefly exceed this; clamped here.
 */
const MAX_VEL = 0.95; // grid-cells/step, CFL-safe for DT=1.0

// ─── Velocity field generation ─────────────────────────────────────────────────

/**
 * Generates the initial velocity field as a Float32Array for RGBA32F upload.
 *
 * Layout (per RGBA32F texel):
 *   R = ux (x-velocity, grid-cells/second)
 *   G = uy (y-velocity, grid-cells/second)
 *   B = 0 (reserved)
 *   A = 0 (reserved)
 *
 * The field is the superposition of all VORTEX_CONFIG Gaussian vortices.
 * After upload to the GPU, the NS solver will immediately advect the dye
 * field, making the rotational structure visible from the first frame.
 *
 * Visible from frame 0:
 *   The dye is initialized with Jupiter-like bands and GRS blob.
 *   With the velocity field seeded here, the dye begins moving along
 *   the vortex streamlines from the very first solver step.
 *   At the calibrated ω values, the primary vortex moves ~0.00136 UV/step
 *   ≈ 157px/sec on a 1920px screen — clearly perceptible within 10-20 frames.
 *
 * @param width  - Simulation grid width in texels (256 mobile, 512 desktop)
 * @param height - Simulation grid height in texels
 */
export function generateVelocityField(
  width: number,
  height: number
): Float32Array {
  const data = new Float32Array(width * height * 4);

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      // Normalized position in [0, 1] (row 0 = bottom, WebGL UV convention)
      const xn = col / width;
      const yn = row / height;

      let ux = 0.0;
      let uy = 0.0;

      for (const v of VORTEX_CONFIG) {
        const dx = xn - v.cx;  // normalized displacement from vortex center
        const dy = yn - v.cy;
        const r2 = dx * dx + dy * dy;
        const sigma2 = v.sigma * v.sigma;

        // Gaussian envelope: 1.0 at center, decays to 1/e at r=σ, ~0 beyond 3σ
        const envelope = Math.exp(-r2 / (2.0 * sigma2));

        // Tangential velocity (CCW for ω>0, CW for ω<0):
        //   ux = -dy × ω × envelope × height  [grid-cells/sec]
        //   uy = +dx × ω × envelope × width   [grid-cells/sec]
        //
        // The height/width scaling converts from normalized-coordinate differences
        // to grid-cell distances (since dy is normalized but output must be in cells).
        ux += -dy * v.omega * envelope * height;
        uy += dx * v.omega * envelope * width;
      }

      // Clamp to CFL-safe velocity magnitude.
      // Computes magnitude-based clamping (preserves direction under clamp).
      const mag = Math.sqrt(ux * ux + uy * uy);
      if (mag > MAX_VEL) {
        const scale = MAX_VEL / mag;
        ux *= scale;
        uy *= scale;
      }

      const i = (row * width + col) * 4;
      data[i + 0] = ux;
      data[i + 1] = uy;
      data[i + 2] = 0.0;
      data[i + 3] = 0.0;
    }
  }

  return data;
}

// ─── Dye field generation ──────────────────────────────────────────────────────

// ─── Dye blob descriptor ──────────────────────────────────────────────────────

/**
 * Angular harmonic perturbation term for irregular blob boundaries.
 *
 * Contributes: amp × sin(freq × φ + phase) to the radial perturbation factor,
 * where φ is the angle from blob center in the blob's local (rotated) frame.
 *
 * Using low frequencies (2–5) keeps boundaries organically irregular —
 * recognisably rounded blobs with lobes and dents, never spiky.
 */
interface BlobHarmonic {
  freq: number;   // angular frequency (integer 2–5 → 2–5 lobes)
  phase: number;  // phase offset in radians [0, 2π)
  amp: number;    // amplitude of perturbation [0.05, 0.20]
}

interface DyeBlob {
  cx: number; cy: number;
  /**
   * Semi-axis along the blob's local X axis (after rotation).
   * Replaces the old scalar sigma — use (sigmaX + sigmaY) / 2 for scale.
   */
  sigmaX: number;
  /**
   * Semi-axis along the blob's local Y axis (after rotation).
   * sigmaY / sigmaX is the aspect ratio; range 0.45–2.0.
   */
  sigmaY: number;
  /**
   * Rotation angle of the blob's principal axis, in radians.
   * Randomised per blob so elongated blobs point in varied directions.
   */
  rotation: number;
  /**
   * Low-frequency angular harmonics that perturb the boundary.
   * Sum of terms: Σ amp_k × sin(freq_k × φ + phase_k)
   * Adds lobes and indentations for an organic, non-circular appearance.
   */
  harmonics: BlobHarmonic[];
  r: number; g: number; b: number;  // raw dye color (mapped by palette)
  intensity: number;  // blend weight [0, 1]
}

// ─── Warm / cool color palettes for randomized blobs ─────────────────────────

/**
 * Warm raw-dye colors (for CCW / positive-omega vortices):
 *   Deep orange-red, amber, ochre — the "storm" / GRS palette range.
 */
const WARM_COLORS: readonly [number, number, number][] = [
  [0.95, 0.35, 0.08],  // deep orange-red (GRS core)
  [0.88, 0.60, 0.18],  // warm amber
  [0.80, 0.70, 0.25],  // golden ochre
  [0.92, 0.45, 0.12],  // burnt orange
];

/**
 * Cool raw-dye colors (for CW / negative-omega vortices):
 *   Indigo, blue-violet, lavender — the "belt" / deep atmosphere palette range.
 */
const COOL_COLORS: readonly [number, number, number][] = [
  [0.65, 0.55, 0.80],  // lavender-violet
  [0.28, 0.18, 0.70],  // deep indigo
  [0.45, 0.62, 0.88],  // sky blue
  [0.22, 0.08, 0.55],  // dark blue-violet
];

// ─── Build dye blobs matching the randomized vortex layout ───────────────────

/**
 * Creates DyeBlob entries — one per vortex plus density-zone satellite blobs.
 *
 * Primary blobs (1-to-1 with vortices):
 *   - share the vortex center (spatial correspondence for visual coherence)
 *   - base sigma ≈ vortex.sigma × 0.55 (slightly tighter than the velocity curl)
 *   - warm color for CCW vortices, cool for CW
 *   - intensity scaled by zone density weight (Sub-AC 3.2)
 *
 * Satellite blobs (Sub-AC 3.2 — density zone mapping):
 *   - Generated for high-density zones (weight > HIGH_DENSITY_THRESHOLD).
 *   - High-density zones (weight > 1.6) get 2 satellites; others get 1.
 *   - Satellites are small (sigma 0.03–0.08), randomly colored, low intensity.
 *   - Together with density-modulated primary blobs, satellites make some
 *     screen regions visually "rich" (clusters of overlapping dye patches)
 *     while low-density zones are clean and open — an intentional landscape.
 *
 * Sub-AC 2 additions — irregular blob shapes:
 *   - Aspect ratio: sigmaX ≠ sigmaY (ratio 0.45–2.0) → elliptical footprint
 *   - Rotation: random principal axis orientation [0, 2π) → varied orientations
 *   - Boundary harmonics: 2–3 low-freq angular terms → organic, amoeba-like edges
 *
 * Uses the same PAGE_RNG continuation — reproducible per page load.
 *
 * @param vortices   - The resolved VORTEX_CONFIG array
 * @param rng        - Seeded PRNG (continuation from vortices + density map)
 * @param densityMap - Zone density grid (ZONE_ROWS × ZONE_COLS, row-major)
 */
function buildDyeBlobsFromVortices(
  vortices: Vortex[],
  rng: () => number,
  densityMap: DensityZone[],
): DyeBlob[] {
  const TWO_PI = Math.PI * 2.0;
  const blobs: DyeBlob[] = [];

  // ── Helper: build harmonics array with a shuffled freq pool ──────────────
  function buildHarmonics(count: number, maxAmp: number): BlobHarmonic[] {
    const freqPool = [2, 3, 4, 5];
    for (let fi = freqPool.length - 1; fi > 0; fi--) {
      const fj = Math.floor(rng() * (fi + 1));
      const tmp = freqPool[fi]; freqPool[fi] = freqPool[fj]; freqPool[fj] = tmp;
    }
    const result: BlobHarmonic[] = [];
    for (let h = 0; h < count; h++) {
      result.push({
        freq:  freqPool[h],
        phase: rng() * TWO_PI,
        amp:   rngRange(rng, 0.05, maxAmp),
      });
    }
    return result;
  }

  // ── Primary blobs: 1-to-1 with vortices ──────────────────────────────────
  for (let i = 0; i < vortices.length; i++) {
    const v = vortices[i];
    const isWarm  = v.omega >= 0;                        // CCW → warm, CW → cool
    const palette = isWarm ? WARM_COLORS : COOL_COLORS;
    const pick    = Math.floor(rng() * palette.length);
    const [r, g, b] = palette[pick];

    // ── Base radius: 45–65% of vortex sigma ─────────────────────────────────
    const blobSigmaBase = v.sigma * rngRange(rng, 0.45, 0.65);

    // ── Aspect ratio (Sub-AC 2a): sigmaY/sigmaX in [0.45, 2.0] ─────────────
    const aspectRatio = rngRange(rng, 0.45, 2.00);
    const sqrtAR = Math.sqrt(aspectRatio);
    const sigmaX = blobSigmaBase / sqrtAR;
    const sigmaY = blobSigmaBase * sqrtAR;

    // ── Rotation (Sub-AC 2a): random principal-axis direction ───────────────
    const rotation = rng() * TWO_PI;

    // ── Boundary harmonics (Sub-AC 2b): 2–3 low-frequency angular terms ─────
    const nHarmonics = i === 0 ? 2 : rngInt(rng, 2, 3);
    const maxAmp     = i === 0 ? 0.12 : 0.18;
    const harmonics  = buildHarmonics(nHarmonics, maxAmp);

    // ── Base intensity by tier ───────────────────────────────────────────────
    let intensity: number;
    if (i === 0) {
      intensity = rngRange(rng, 0.80, 0.92);
    } else if (i < 3) {
      intensity = rngRange(rng, 0.60, 0.80);
    } else {
      intensity = rngRange(rng, 0.40, 0.65);
    }

    // ── Sub-AC 3.2: zone density modulation ──────────────────────────────────
    //
    // Look up the density weight for this blob's zone.
    // weight ∈ [~0.14, ~2.40], mean = 1.0.
    //
    // Linear map: weight → multiplier in [0.60, 1.30]
    //   multiplier = 0.60 + 0.70 × clamp((weight − 0.2) / 1.6, 0, 1)
    //
    // Effect:
    //   · High-density zone (weight 2.0) → multiplier ≈ 1.26 → richer, opaque blob
    //   · Sparse zone       (weight 0.3) → multiplier ≈ 0.64 → translucent blob
    //
    // The dominant blob (i === 0) uses a narrower range [0.75, 1.15] to
    // preserve its structural role regardless of zone weight.
    const zw = getDensityWeight(v.cx, v.cy, densityMap);
    const densityMod = i === 0
      ? 0.75 + 0.40 * Math.min(1.0, Math.max(0.0, (zw - 0.2) / 1.6))
      : 0.60 + 0.70 * Math.min(1.0, Math.max(0.0, (zw - 0.2) / 1.6));
    intensity = Math.min(0.95, intensity * densityMod);

    blobs.push({ cx: v.cx, cy: v.cy, sigmaX, sigmaY, rotation, harmonics, r, g, b, intensity });
  }

  // ── Satellite blobs for high-density zones (Sub-AC 3.2) ──────────────────
  //
  // Zones with weight > HIGH_DENSITY_THRESHOLD receive 1–2 extra small blobs
  // placed randomly within the zone boundary. These "fill in" the visual
  // richness of dense regions, making the density difference unmistakable
  // even after the fluid solver has mixed the initial conditions.
  //
  // Satellite properties:
  //   - sigma 0.03–0.08 (small patches, not dominant masses)
  //   - intensity 0.35–0.60, boosted by zone weight
  //   - 2 harmonics with amplitude ≤ 0.15 (gentle organic edge)
  //   - random warm or cool color (independent of local vortex spin)
  //
  // PAD_Z keeps satellites away from the very edge of their zone cell so
  // blobs cannot straddle a zone boundary and "leak" density into neighbors.
  const HIGH_DENSITY_THRESHOLD = 1.25;
  const PAD_Z = 0.04;

  for (const zone of densityMap) {
    if (zone.weight < HIGH_DENSITY_THRESHOLD) continue;

    // More satellites for very high-density zones
    const nSatellites = zone.weight > 1.60 ? 2 : 1;

    const xMin = zone.col / ZONE_COLS;
    const xMax = (zone.col + 1) / ZONE_COLS;
    const yMin = zone.row / ZONE_ROWS;
    const yMax = (zone.row + 1) / ZONE_ROWS;

    for (let s = 0; s < nSatellites; s++) {
      const cx = rngRange(rng, xMin + PAD_Z, xMax - PAD_Z);
      const cy = rngRange(rng, yMin + PAD_Z, yMax - PAD_Z);

      const isWarm = rng() < 0.50;
      const palette = isWarm ? WARM_COLORS : COOL_COLORS;
      const pick    = Math.floor(rng() * palette.length);
      const [r, g, b] = palette[pick];

      const sigmaBase = rngRange(rng, 0.030, 0.080);
      const ar        = rngRange(rng, 0.60, 1.80);
      const sqrtAR    = Math.sqrt(ar);
      const sigmaX    = sigmaBase / sqrtAR;
      const sigmaY    = sigmaBase * sqrtAR;
      const rotation  = rng() * TWO_PI;
      const harmonics = buildHarmonics(2, 0.15);

      // Intensity boosted by zone weight (satellites amplify the zone richness)
      const rawIntensity = rngRange(rng, 0.35, 0.60);
      const intensity    = Math.min(0.90, rawIntensity * Math.min(1.50, zone.weight));

      blobs.push({ cx, cy, sigmaX, sigmaY, rotation, harmonics, r, g, b, intensity });
    }
  }

  // ── Sub-AC 3.3: post-placement validation + repair pass ──────────────────
  validateAndRepairBlobLayout(blobs, densityMap, vortices.length, rng);

  return blobs;
}

// ─── Blob layout validation constants (Sub-AC 3.3) ────────────────────────────

/**
 * Minimum center-to-center distance between any two dye blobs (normalized [0,1]).
 *
 * Smaller than MIN_VORTEX_SPACING (0.18) — dye blobs tolerate more overlap
 * than velocity vortex cores; smooth blending makes overlap visually rich.
 * Primary blobs at vortex centers already respect vortex spacing (≥ 0.18);
 * this threshold prevents satellite blobs from collapsing onto each other.
 *
 * At 0.06: blobs must be separated by at least 6% of canvas width (~60px
 * at 1024 dye-grid resolution).  Allows ~4 non-overlapping blobs per zone
 * cell (cell width ≈ 0.293), which is more than we ever generate.
 */
export const MIN_BLOB_SPACING = 0.06;

/**
 * Maximum post-placement validation + re-randomization passes.
 *
 * Each pass: detect violations → relocate → re-check.
 * 3 passes resolves effectively all practically reachable violation
 * patterns given the low blob density (≤ 27 total blobs on a 1×1 domain).
 * Budget beyond 3 gives diminishing returns and measurable init overhead.
 */
export const MAX_VALIDATION_PASSES = 3;

/**
 * Low-density zone threshold — zones with weight below this are "sparse"
 * regions that should contain few blobs.
 * Symmetric counterpart to HIGH_DENSITY_THRESHOLD = 1.25.
 */
const LOW_DENSITY_THRESHOLD = 0.70;

/**
 * Maximum blobs allowed in a sparse zone (weight < LOW_DENSITY_THRESHOLD).
 *
 * Primary blobs at vortex centers are exempt — their positions are already
 * constrained by the stratified 3×3 grid.  This cap applies only to
 * satellite blobs accidentally generated in sparse zones.
 * Value 1: a sparse zone may host at most one satellite blob (typically
 * the primary vortex blob already occupies the zone count).
 */
const MAX_BLOBS_IN_SPARSE_ZONE = 1;

/**
 * Minimum zone weight for relocation targets.
 *
 * When a blob is relocated, only zones with weight ≥ this threshold are
 * considered valid landing zones.  Keeps relocated blobs out of zones that
 * are even sparser than the one they were evicted from.
 */
const RELOCATION_MIN_WEIGHT = 0.80;

/** Padding from zone boundary used when re-positioning blobs (normalized). */
const RELOCATION_BORDER = 0.03;

// ─── Spacing violation detector ───────────────────────────────────────────────

/**
 * Returns the set of blob indices that violate the minimum spacing constraint.
 *
 * Algorithm: O(N²) pairwise scan.  For each conflicting pair (i < j):
 *   · If j ≥ skipN (satellite) → mark j as the violator.
 *   · If j < skipN but i ≥ skipN → mark i (primary forces the satellite out).
 *   · Both < skipN → both primary anchors, cannot be relocated; skip.
 *
 * Primary blobs (index < skipN) are never marked — they are velocity-vortex
 * anchors whose positions are already distance-validated in buildRandomVortices.
 *
 * @param blobs   - Full dye blob array (primary + satellite)
 * @param minDist - Minimum allowed center-to-center distance (normalized)
 * @param skipN   - Primary blob count; indices < skipN are anchors
 * @returns Sorted array of violating indices (all ≥ skipN)
 */
function findSpacingViolations(
  blobs: DyeBlob[],
  minDist: number,
  skipN: number,
): number[] {
  const violations = new Set<number>();
  const minDist2 = minDist * minDist;

  for (let i = 0; i < blobs.length; i++) {
    for (let j = i + 1; j < blobs.length; j++) {
      const dx = blobs[i].cx - blobs[j].cx;
      const dy = blobs[i].cy - blobs[j].cy;
      if (dx * dx + dy * dy < minDist2) {
        if (j >= skipN) {
          violations.add(j);             // satellite j too close to anything before it
        } else if (i >= skipN) {
          violations.add(i);             // satellite i too close to primary j (rare)
        }
        // Both primary (i < skipN && j < skipN): cannot relocate — leave them
      }
    }
  }

  return [...violations].sort((a, b) => a - b);
}

// ─── Density violation detector ───────────────────────────────────────────────

/**
 * Returns blob indices that violate the density constraint.
 *
 * A zone with weight < LOW_DENSITY_THRESHOLD is a sparse region; it may
 * contain at most MAX_BLOBS_IN_SPARSE_ZONE total blobs.  Excess blobs
 * (scanning from highest index downward so primaries are always kept)
 * are returned as violators.
 *
 * Scanning from highest index first ensures satellite blobs are evicted
 * before primary blobs when a sparse zone is over-populated.
 *
 * @param blobs      - Full dye blob array
 * @param densityMap - Zone density grid (ZONE_ROWS × ZONE_COLS, row-major)
 * @param skipN      - Primary blob count — indices < skipN are never evicted
 * @returns Sorted array of violating satellite indices (all ≥ skipN)
 */
function findDensityViolations(
  blobs: DyeBlob[],
  densityMap: DensityZone[],
  skipN: number,
): number[] {
  // Build per-zone blob counts and zone-index lookup
  const zoneCounts = new Array<number>(ZONE_ROWS * ZONE_COLS).fill(0);
  const zoneOf = blobs.map((b) => {
    const col = Math.min(ZONE_COLS - 1, Math.floor(b.cx * ZONE_COLS));
    const row = Math.min(ZONE_ROWS - 1, Math.floor(b.cy * ZONE_ROWS));
    return row * ZONE_COLS + col;
  });
  for (const z of zoneOf) zoneCounts[z]++;

  const violations: number[] = [];

  // Scan satellites from highest index to lowest to evict later-placed blobs first
  for (let i = blobs.length - 1; i >= skipN; i--) {
    const z = zoneOf[i];
    const zone = densityMap[z];
    if (zone.weight < LOW_DENSITY_THRESHOLD && zoneCounts[z] > MAX_BLOBS_IN_SPARSE_ZONE) {
      violations.push(i);
      zoneCounts[z]--; // mark as "virtually removed" for subsequent iterations
    }
  }

  // Return in ascending order so higher-priority (lower-index) blobs relocate first
  return violations.sort((a, b) => a - b);
}

// ─── Blob repositioner ────────────────────────────────────────────────────────

/**
 * Attempts to move a single dye blob to a valid position that satisfies both
 * spacing and density constraints.
 *
 * Strategy:
 *   1. Collect zones with weight ≥ RELOCATION_MIN_WEIGHT as eligible targets.
 *   2. Randomly pick one zone and sample a position inside it.
 *   3. Check Euclidean spacing against all other blobs.
 *   4. Accept on first valid sample; retry up to MAX_PLACEMENT_ATTEMPTS times.
 *   5. If no valid sample found → leave blob in place (next validation pass
 *      may resolve the constraint as other blobs are relocated first).
 *
 * This is a best-effort relocation: the caller (validateAndRepairBlobLayout)
 * iterates up to MAX_VALIDATION_PASSES times to handle cascading effects.
 *
 * @param idx        - Index of the blob to relocate in `blobs`
 * @param blobs      - Full blob array (mutated in-place on success)
 * @param densityMap - Zone density grid (for eligible zone filtering)
 * @param rng        - Seeded PRNG
 */
function relocateBlob(
  idx: number,
  blobs: DyeBlob[],
  densityMap: DensityZone[],
  rng: () => number,
): void {
  // Eligible target zones: medium-to-high density only
  const eligibleZones = densityMap.filter((z) => z.weight >= RELOCATION_MIN_WEIGHT);
  // Fallback: if no zone qualifies (highly unlikely), allow any zone
  const targetZones = eligibleZones.length > 0 ? eligibleZones : densityMap;

  // Spacing check against all blobs except the one being moved
  const others = blobs.filter((_, i) => i !== idx);
  const minDist2 = MIN_BLOB_SPACING * MIN_BLOB_SPACING;

  for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
    // Pick a random eligible zone
    const zone = targetZones[Math.floor(rng() * targetZones.length)];

    const xMin = zone.col / ZONE_COLS + RELOCATION_BORDER;
    const xMax = (zone.col + 1) / ZONE_COLS - RELOCATION_BORDER;
    const yMin = zone.row / ZONE_ROWS + RELOCATION_BORDER;
    const yMax = (zone.row + 1) / ZONE_ROWS - RELOCATION_BORDER;

    const cx = rngRange(rng, xMin, xMax);
    const cy = rngRange(rng, yMin, yMax);

    // Accept the candidate only if it clears all other blobs
    let spacingOk = true;
    for (const o of others) {
      const dx = cx - o.cx;
      const dy = cy - o.cy;
      if (dx * dx + dy * dy < minDist2) {
        spacingOk = false;
        break;
      }
    }

    if (spacingOk) {
      blobs[idx] = { ...blobs[idx], cx, cy };
      return;
    }
  }
  // Could not find a valid position — leave the blob in place;
  // subsequent validation passes or the layout budget cap will handle it.
}

// ─── Post-placement validation pass (Sub-AC 3.3) ─────────────────────────────

/**
 * Post-placement layout validation and iterative repair.
 *
 * Runs up to MAX_VALIDATION_PASSES iterations over the blob array.
 * Each iteration:
 *   1. Detect spacing violations  — blobs whose centers are < MIN_BLOB_SPACING apart.
 *   2. Detect density violations  — satellite blobs in sparse zones beyond the cap.
 *   3. Merge and de-duplicate the two violation sets.
 *   4. Relocate each violating blob via relocateBlob().
 *   5. Early-exit when no violations remain.
 *
 * Rationale for iteration:
 *   Moving one blob may create or resolve violations for neighbouring blobs.
 *   Re-checking the full layout after each relocation batch converges to a
 *   globally consistent state without requiring a full constraint solver.
 *
 * Primary blobs (index < nPrimary) are never relocated — they are anchored
 * to their vortex centers and already satisfy spacing via buildRandomVortices.
 *
 * @param blobs    - Blob array (mutated in-place)
 * @param densityMap - Zone density grid
 * @param nPrimary - Number of primary anchor blobs (never re-randomized)
 * @param rng      - Seeded PRNG (consumed in-place; continues PAGE_RNG chain)
 */
function validateAndRepairBlobLayout(
  blobs: DyeBlob[],
  densityMap: DensityZone[],
  nPrimary: number,
  rng: () => number,
): void {
  for (let pass = 0; pass < MAX_VALIDATION_PASSES; pass++) {
    const spacingViolations = findSpacingViolations(blobs, MIN_BLOB_SPACING, nPrimary);
    const densityViolations  = findDensityViolations(blobs, densityMap, nPrimary);

    // Merge and de-duplicate violation sets
    const allViolations = [
      ...new Set([...spacingViolations, ...densityViolations]),
    ].sort((a, b) => a - b);

    // No violations — layout is valid; exit early
    if (allViolations.length === 0) break;

    // Relocate each violating satellite blob
    for (const idx of allViolations) {
      relocateBlob(idx, blobs, densityMap, rng);
    }
  }
}

/**
 * Randomised dye blobs — primary set (1-to-1 with VORTEX_CONFIG) plus
 * density-zone satellite blobs for high-density zones (Sub-AC 3.2).
 * Post-placement validation (Sub-AC 3.3) ensures spacing ≥ MIN_BLOB_SPACING
 * and satellite density respects zone weights.
 * Total count = vortex count + number of satellites (0–18 extra).
 */
const DYE_BLOBS: DyeBlob[] = buildDyeBlobsFromVortices(VORTEX_CONFIG, PAGE_RNG, DENSITY_MAP);

/**
 * Band count — drawn once so generateDyeField is deterministic per page load
 * even if called multiple times (canvas resize / re-init).
 * Range: 4.0–5.5 bands, non-integer for pleasant asymmetry.
 */
const PAGE_N_BANDS = 4.0 + PAGE_RNG() * 1.5;

/**
 * Generates the initial dye field as a Float32Array for RGBA32F upload.
 *
 * The dye encodes the visual starting state:
 *   - 4-5 horizontal bands (Jupiter-like zones and belts)
 *   - Gaussian blobs at vortex centers (GRS core, eddy cores)
 *   - Subtle noise texture for organic appearance
 *
 * RGB channels carry raw color intensities; the display shader maps these
 * through the active palette (Jupiter/Lava/Abyss). The palette transform
 * enriches the colors — the raw dye values just need meaningful contrast.
 *
 * A is 1.0 (fully present dye; dissipation fades it over time but starts full).
 *
 * @param width  - Simulation grid width in texels
 * @param height - Simulation grid height in texels
 */
export function generateDyeField(
  width: number,
  height: number
): Float32Array {
  const data = new Float32Array(width * height * 4);

  // ── Band structure ───────────────────────────────────────────────────────────
  // N_BANDS alternating warm/cool bands from bottom to top.
  // Non-integer creates a pleasant asymmetry matching real Jupiter imagery.
  // PAGE_N_BANDS is drawn once at module load (4.0–5.5) for page-load variety.
  const N_BANDS = PAGE_N_BANDS;

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const xn = col / width;
      const yn = row / height;

      // ── Horizontal band base with zone density modulation (Sub-AC 3.2) ──────
      //
      // Zone density weight gently increases band-contrast in high-density
      // regions and reduces it in sparse regions. This gives each zone a
      // distinct "texture tone" that reinforces the blob density gradient:
      //
      //   bandAmp = BASE_AMP × (0.82 + 0.36 × clamp((weight − 0.2) / 1.6, 0, 1))
      //
      // Range: BASE_AMP × [0.82, 1.18]  →  ±18% amplitude variation.
      // Subtle enough to look natural, noticeable enough to divide the screen.
      const zoneDensity  = getDensityWeight(xn, yn, DENSITY_MAP);
      const densityT     = Math.min(1.0, Math.max(0.0, (zoneDensity - 0.2) / 1.6));
      const bandAmp      = 0.45 * (0.82 + 0.36 * densityT);
      const bandValue    = 0.5 + bandAmp * Math.sin(yn * Math.PI * 2.0 * N_BANDS);

      // Band-based raw RGB: warm (high R, low B) for bright bands, cool (low R, high B) for dark
      let r = bandValue * 0.70 + 0.06;
      let g = bandValue * 0.33 + 0.06;
      let b = (1.0 - bandValue) * 0.42 + 0.07;

      // ── Blob overlay (Sub-AC 2: elliptical + perturbed boundaries) ──────────
      //
      // Per blob, we compute a perturbed elliptical distance:
      //
      //   1. Rotate (dx, dy) into the blob's principal axis frame.
      //   2. Scale each axis by its sigma → normalised elliptical distance q.
      //   3. Compute angle φ in the rotated frame for harmonic perturbation.
      //   4. Accumulate angular perturbation: P = 1 + Σ amp_k·sin(freq_k·φ + phase_k)
      //   5. Divide q by P → boundary pushed outward where P > 1 (lobe),
      //      inward where P < 1 (dent).  P clamped to ≥ 0.25 to avoid blow-up.
      //   6. Gaussian weight: w = intensity · exp(−q_perturbed² / 2)
      //
      for (const blob of DYE_BLOBS) {
        const dx = xn - blob.cx;
        const dy = yn - blob.cy;

        // Step 1 — rotate to blob's local axis frame
        const cosA = Math.cos(blob.rotation);
        const sinA = Math.sin(blob.rotation);
        const dxR = dx * cosA + dy * sinA;
        const dyR = -dx * sinA + dy * cosA;

        // Step 2 — elliptical normalised distance (q=1 at the "rim")
        const qx = dxR / blob.sigmaX;
        const qy = dyR / blob.sigmaY;
        const q  = Math.sqrt(qx * qx + qy * qy);

        // Step 3 — angle in rotated frame (only needed when q > 0)
        const phi = q > 1e-9 ? Math.atan2(dyR, dxR) : 0.0;

        // Step 4 — angular boundary perturbation
        let perturbation = 1.0;
        for (const h of blob.harmonics) {
          perturbation += h.amp * Math.sin(h.freq * phi + h.phase);
        }
        // Clamp to keep denominator positive and bounded
        perturbation = Math.max(0.25, perturbation);

        // Step 5 — perturbed distance
        const qP = q / perturbation;

        // Step 6 — Gaussian weight
        const w = blob.intensity * Math.exp(-0.5 * qP * qP);

        // Smooth blend: blob color fades into band color at edges
        r = r * (1.0 - w) + blob.r * w;
        g = g * (1.0 - w) + blob.g * w;
        b = b * (1.0 - w) + blob.b * w;
      }

      // ── Subtle deterministic noise (no random — deterministic = reproducible) ─
      // Trig-hash creates smooth organic texture variation without imports.
      const nx = Math.sin(col * 0.618 + row * 1.414) * Math.cos(col * 1.732 - row * 0.577);
      const noiseAmp = 0.025;
      r = Math.max(0.02, Math.min(0.98, r + nx * noiseAmp));
      g = Math.max(0.02, Math.min(0.98, g + nx * noiseAmp * 0.7));
      b = Math.max(0.02, Math.min(0.98, b + nx * noiseAmp * 0.5));

      const i = (row * width + col) * 4;
      data[i + 0] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 1.0;
    }
  }

  return data;
}

// ─── Zero field utility ────────────────────────────────────────────────────────

/**
 * Generates a zeroed RGBA32F field (for pressure, divergence, vorticity scratch).
 * @param width  - Grid width in texels
 * @param height - Grid height in texels
 */
export function generateZeroField(width: number, height: number): Float32Array {
  return new Float32Array(width * height * 4);
}
