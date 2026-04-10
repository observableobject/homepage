/**
 * Gray-Scott Reaction-Diffusion Parameter Presets
 *
 * The Gray-Scott model simulates two chemicals U and V reacting:
 *
 *   ∂U/∂t = Du·∇²U  −  U·V²  +  F·(1−U)
 *   ∂V/∂t = Dv·∇²V  +  U·V²  −  (F+k)·V
 *
 * Parameters:
 *   F  — feed rate: how fast chemical U is replenished from reservoir
 *   k  — kill rate: how fast chemical V is removed from the system
 *   Du — diffusion coefficient of U (activator spreads faster)
 *   Dv — diffusion coefficient of V (inhibitor, typically Du/2)
 *   dt — time step (affects simulation speed and stability)
 *   stepsPerFrame — GPU passes per animation frame (throughput multiplier)
 *
 * The F-k parameter plane contains distinct "species" of pattern:
 * each preset targets a specific region of this plane, producing
 * patterns that genuinely resemble biological and physical phenomena.
 *
 * Primary reference: Pearson, J.E. (1993). "Complex patterns in a
 * simple system." Science 261(5118): 189–192.
 * Parameter map: http://mrob.com/pub/comp/xmorphia/
 */

export interface GrayScottPreset {
  /** Unique identifier used for keybinding cycling and URL state */
  id: string;

  /** Human-readable name (not shown on screen — internal only) */
  name: string;

  /** What biological/physical phenomenon this resembles */
  description: string;

  /** Feed rate — replenishment of U from external reservoir [0.01–0.10] */
  F: number;

  /** Kill rate — removal of V from system [0.04–0.07] */
  k: number;

  /**
   * Diffusion coefficient of chemical U (the "activator").
   * Standard value: 0.2097 (normalized so du+dv ≈ 0.315).
   * Higher = smoother, more diffuse patterns.
   */
  Du: number;

  /**
   * Diffusion coefficient of chemical V (the "inhibitor").
   * Typically Du/2. Lower Dv relative to Du drives self-organization.
   */
  Dv: number;

  /**
   * Integration time step. Keep ≤ 1.0 for numerical stability.
   * Smaller dt = more accurate but slower convergence.
   */
  dt: number;

  /**
   * Number of simulation steps computed per rendered frame.
   * Higher = patterns evolve faster visually. Range: 4–16.
   * Mobile should halve this for performance.
   */
  stepsPerFrame: number;

  /**
   * Initial seeding strategy for this preset.
   * 'random'  — scattered noise seeds across the grid
   * 'center'  — single seed at center, patterns grow outward
   * 'grid'    — periodic grid of seeds, fills faster
   */
  seedStrategy: 'random' | 'center' | 'grid';

  /**
   * Suggested interaction seed radius (in UV grid pixels).
   * Mouse/touch clicks drop V seeds of this radius.
   */
  seedRadius: number;
}

// ═════════════════════════════════════════════════════════════════════════════
// CANONICAL F/k PARAMETER RANGE REFERENCE
// ═════════════════════════════════════════════════════════════════════════════
//
// The Gray-Scott F-k parameter plane partitions into distinct "morphology
// species", each producing qualitatively different pattern types. The taxonomy
// below is adapted from Pearson (1993) and extended by Robert Munafo's
// comprehensive xmorphia map (mrob.com/pub/comp/xmorphia).
//
// Fixed parameters for all zones below (canonical normalization):
//   Du = 0.2097,  Dv = 0.1050,  dt = 1.0
//   Grid: 512×512,  Laplacian: 5-point stencil with wrap-around
//
// Stability constraint: simulation diverges when F+k > 0.17 approximately.
// The active pattern-forming region occupies roughly 0.01 ≤ F ≤ 0.10,
//                                                    0.04 ≤ k ≤ 0.07.
//
// ┌──────────────┬───────────────────┬───────────────────┬─────────────────────────────────────────────────────────────┐
// │ Pearson Type │  F range          │  k range          │  Morphology Description                                     │
// ├──────────────┼───────────────────┼───────────────────┼─────────────────────────────────────────────────────────────┤
// │ α (alpha)    │ 0.050 – 0.060     │ 0.059 – 0.065     │ Stable stripes + scattered spots; coral-like branching      │
// │ β (beta)     │ 0.018 – 0.030     │ 0.049 – 0.055     │ Wide stripes and labyrinthine sheets; turing-stripe onset   │
// │ γ (gamma)    │ 0.022 – 0.035     │ 0.051 – 0.059     │ Stripe/spot coexistence; zebrafish pigmentation             │
// │ δ (delta)    │ 0.022 – 0.035     │ 0.054 – 0.060     │ Dense labyrinthine mazes; puffer-fish / fingerprint whirls  │
// │ ε (epsilon)  │ 0.010 – 0.022     │ 0.040 – 0.052     │ Negative spots (holes in U); bubble-like voids              │
// │ ζ (zeta)     │ 0.070 – 0.085     │ 0.058 – 0.064     │ Traveling soliton worms; dissipative wave trains            │
// │ η (eta)      │ 0.040 – 0.060     │ 0.058 – 0.065     │ Pulsating spots; chaotic oscillations near stability edge   │
// │ θ (theta)    │ 0.038 – 0.048     │ 0.058 – 0.063     │ Spot clusters; cellular aggregates                         │
// │ ι (iota)     │ 0.026 – 0.034     │ 0.056 – 0.061     │ Sparse isolated spots on clean background                  │
// │ κ (kappa)    │ 0.050 – 0.062     │ 0.062 – 0.068     │ Chaotic bubbles / cell-membrane networks                   │
// │ λ (lambda)   │ 0.030 – 0.042     │ 0.062 – 0.068     │ Self-replicating spots; cell division / mitosis             │
// │ μ (mu)       │ 0.042 – 0.060     │ 0.062 – 0.068     │ Worm-spot hybrids; mixed topology                          │
// │ ν (nu)       │ 0.052 – 0.062     │ 0.058 – 0.065     │ Spiral waves; rotating chemical oscillators                │
// │ ξ (xi)       │ 0.014 – 0.022     │ 0.046 – 0.056     │ Uniform oscillation; spatially homogeneous pulsing          │
// │ π (pi)       │ 0.062 – 0.080     │ 0.058 – 0.065     │ Unstable chaotic; rapidly-changing transient patterns       │
// │ ρ (rho)      │ 0.090 – 0.100     │ 0.055 – 0.065     │ Trivial (V→0); above the Hopf bifurcation — no patterns    │
// └──────────────┴───────────────────┴───────────────────┴─────────────────────────────────────────────────────────────┘
//
// MORPHOLOGY → PRESET MAPPING (this codebase):
//
//   PRESET_CORAL     (F=0.0545, k=0.062)  → α   Stable branching coral / fingerprint ridges
//   PRESET_SPOTS     (F=0.035,  k=0.065)  → λ   Self-replicating spots / leopard skin
//   PRESET_WORMS     (F=0.078,  k=0.061)  → ζ   Traveling soliton worms / intestinal villi
//   PRESET_MAZE      (F=0.029,  k=0.057)  → δ   Dense labyrinthine stripes / puffer fish
//   PRESET_MITOSIS   (F=0.0367, k=0.0649) → λ/μ Asymmetric cell division / spiral mitosis
//   PRESET_ZEBRAFISH (F=0.022,  k=0.051)  → γ   Turing stripes / zebrafish pigmentation
//
// BIOLOGICAL ANALOGS & REFERENCES:
//
//   α  (coral/fingerprint) — Turk, G. (1991). Generating textures on arbitrary surfaces.
//      SIGGRAPH '91. Stripes form via short-range activation, long-range inhibition.
//
//   γ  (zebrafish stripes) — Kondo, S. & Asai, R. (1995). "A reaction-diffusion wave on
//      the skin of the marine angelfish Pomacanthus." Nature 376: 765–768.
//      Confirmed experimentally in Danio rerio by Nakamasu et al. (2009).
//
//   δ  (labyrinth/maze)   — Ouyang, Q. & Swinney, H. (1991). "Transition from a uniform
//      state to hexagonal and striped Turing patterns." Nature 352: 610–612.
//
//   λ  (self-replication) — Pearson, J.E. (1993). "Complex patterns in a simple system."
//      Science 261(5118): 189–192. λ-spots are the canonical Gray-Scott discovery.
//
//   ζ  (traveling solitons) — Lee, K.J. et al. (1994). "Experimental observation of
//      self-replicating spots in a reaction–diffusion system." Nature 369: 215–218.
//
// STABILITY BOUNDARIES:
//
//   Lower k bound (~0.040): V cannot be sustained — trivial homogeneous state
//   Upper k bound (~0.072): V annihilated too fast — all patterns die
//   Lower F bound (~0.010): U depleted too fast — patterns collapse inward
//   Upper F bound (~0.100): U replenished too fast — system above bifurcation
//   Optimal dt ≤ 1.0: Euler integration stable for standard Du/Dv above
//   Max safe F+k ≈ 0.17: Beyond this the reaction term dominates diffusion
//
// ─────────────────────────────────────────────────────────────
// PRESET DEFINITIONS
// Tuned against Pearson 1993 parameter map zones.
// All presets use the canonical Gray-Scott normalization where
// Du = 0.2097, Dv = 0.1050 unless otherwise noted.
// ─────────────────────────────────────────────────────────────

/**
 * CORAL — Branching coral / fingerprint patterns
 *
 * Occupies the α-γ boundary of the Pearson map. Chemical V forms
 * persistent branching filaments that grow from seeds and never
 * retract. Resembles coral polyp growth, fingerprint ridges,
 * and vascular branching. Very stable — patterns persist indefinitely.
 *
 * F=0.0545, k=0.062 → Pearson type "α" (stable stripes + spots mix)
 */
export const PRESET_CORAL: GrayScottPreset = {
  id: 'coral',
  name: 'Coral',
  description: 'Branching coral polyps and fingerprint ridges',
  F: 0.0545,
  k: 0.062,
  Du: 0.2097,
  Dv: 0.1050,
  dt: 1.0,
  stepsPerFrame: 8,
  seedStrategy: 'random',
  seedRadius: 6,
};

/**
 * SPOTS — Self-replicating spots / leopard skin
 *
 * Occupies the λ region of the Pearson map. Produces isolated
 * stable spots that spontaneously replicate by dividing —
 * mimicking biological cell division. Creates leopard/jaguar
 * spot patterns and slime-mold aggregation. Satisfying to
 * interact with: dropped seeds split and multiply.
 *
 * F=0.035, k=0.065 → Pearson type "λ" (self-replicating spots)
 */
export const PRESET_SPOTS: GrayScottPreset = {
  id: 'spots',
  name: 'Spots',
  description: 'Self-replicating spots, leopard skin, cell division',
  F: 0.035,
  k: 0.065,
  Du: 0.2097,
  Dv: 0.1050,
  dt: 1.0,
  stepsPerFrame: 8,
  seedStrategy: 'grid',
  seedRadius: 4,
};

/**
 * WORMS — Traveling worms and solitons
 *
 * Occupies the ζ region. V concentrations form elongated,
 * worm-like structures that slowly travel across the domain —
 * true dissipative solitons. Resembles intestinal villi,
 * Liesegang rings, and moving slime-mold tendrils.
 * Mesmerizing in motion: worms persist and wiggle indefinitely.
 *
 * F=0.078, k=0.061 → Pearson type "ζ" (traveling solitons)
 */
export const PRESET_WORMS: GrayScottPreset = {
  id: 'worms',
  name: 'Worms',
  description: 'Traveling soliton worms, intestinal villi, slime mold',
  F: 0.078,
  k: 0.061,
  Du: 0.2097,
  Dv: 0.1050,
  dt: 1.0,
  stepsPerFrame: 10,
  seedStrategy: 'random',
  seedRadius: 5,
};

/**
 * MAZE — Dense labyrinthine stripes
 *
 * Occupies the δ region of the Pearson map. Produces the densest,
 * most intricate stripe networks — a tiling of narrow channels
 * resembling a labyrinth, fingerprint whirls at high density, or
 * the skin patterns of a giant puffer fish. One of the most
 * visually striking patterns in the entire parameter space.
 *
 * F=0.029, k=0.057 → Pearson type "δ" (labyrinthine)
 */
export const PRESET_MAZE: GrayScottPreset = {
  id: 'maze',
  name: 'Maze',
  description: 'Labyrinthine stripes, maze corridors, puffer fish skin',
  F: 0.029,
  k: 0.057,
  Du: 0.2097,
  Dv: 0.1050,
  dt: 1.0,
  stepsPerFrame: 8,
  seedStrategy: 'center',
  seedRadius: 8,
};

/**
 * MITOSIS — Cell division spirals
 *
 * Sits at the edge of the spot-replication region.
 * Spots divide asymmetrically, creating spiral galaxies of
 * daughter cells. Named after its resemblance to biological
 * cell mitosis under a microscope.
 *
 * F=0.0367, k=0.0649 → near Pearson "λ" (mitosis variant)
 */
export const PRESET_MITOSIS: GrayScottPreset = {
  id: 'mitosis',
  name: 'Mitosis',
  description: 'Asymmetric cell division, spiral growth, embryogenesis',
  F: 0.0367,
  k: 0.0649,
  Du: 0.2097,
  Dv: 0.1050,
  dt: 1.0,
  stepsPerFrame: 8,
  seedStrategy: 'random',
  seedRadius: 4,
};

/**
 * ZEBRAFISH — Turing stripes
 *
 * Reproduces the pattern-forming mechanism first proposed by
 * Alan Turing in 1952 and later verified in zebrafish pigmentation.
 * Produces parallel stripes that break into spots at boundaries —
 * exactly as seen in zebrafish (Danio rerio) and angelfish skin.
 *
 * F=0.022, k=0.051 → Pearson type "β/γ" boundary (stripe formation)
 */
export const PRESET_ZEBRAFISH: GrayScottPreset = {
  id: 'zebrafish',
  name: 'Zebrafish',
  description: 'Turing stripes, zebrafish pigmentation, angelfish bands',
  F: 0.022,
  k: 0.051,
  Du: 0.2097,
  Dv: 0.1050,
  dt: 1.0,
  stepsPerFrame: 6,
  seedStrategy: 'random',
  seedRadius: 7,
};

// ─────────────────────────────────────────────────────────────
// PRESET REGISTRY & CYCLING
// ─────────────────────────────────────────────────────────────

/**
 * All available presets in display/cycling order.
 * The P key cycles forward through this array.
 * Order: most visually striking first → more subtle last.
 */
export const GRAY_SCOTT_PRESETS: readonly GrayScottPreset[] = [
  PRESET_CORAL,
  PRESET_SPOTS,
  PRESET_WORMS,
  PRESET_MAZE,
  PRESET_MITOSIS,
  PRESET_ZEBRAFISH,
] as const;

/**
 * Default preset loaded on page initialization.
 * Coral chosen for its immediate visual richness on a blank canvas.
 */
export const DEFAULT_PRESET = PRESET_CORAL;

/**
 * Look up a preset by id. Returns DEFAULT_PRESET if not found.
 */
export function getPresetById(id: string): GrayScottPreset {
  return GRAY_SCOTT_PRESETS.find((p) => p.id === id) ?? DEFAULT_PRESET;
}

/**
 * Get the next preset in the cycling order (wraps around).
 * Used by the P key binding.
 */
export function getNextPreset(current: GrayScottPreset): GrayScottPreset {
  const idx = GRAY_SCOTT_PRESETS.findIndex((p) => p.id === current.id);
  const nextIdx = (idx + 1) % GRAY_SCOTT_PRESETS.length;
  return GRAY_SCOTT_PRESETS[nextIdx];
}

/**
 * Get the previous preset in the cycling order (wraps around).
 */
export function getPrevPreset(current: GrayScottPreset): GrayScottPreset {
  const idx = GRAY_SCOTT_PRESETS.findIndex((p) => p.id === current.id);
  const prevIdx = (idx - 1 + GRAY_SCOTT_PRESETS.length) % GRAY_SCOTT_PRESETS.length;
  return GRAY_SCOTT_PRESETS[prevIdx];
}

// ─────────────────────────────────────────────────────────────
// SIMULATION CONSTANTS
// Fixed physical constants shared across all presets.
// ─────────────────────────────────────────────────────────────

/**
 * Grid resolution for the ping-pong render targets.
 * 512×512 gives excellent detail while fitting in GPU texture memory.
 * Mobile may halve this to 256×256 for performance.
 */
export const GRID_SIZE = 512 as const;

/**
 * Number of ping-pong render target pairs.
 * Always 2: read from A while writing to B, then swap.
 */
export const PING_PONG_COUNT = 2 as const;

/**
 * Initial concentration of U (activator) everywhere in the grid.
 * Standard initialization: U=1 everywhere, V=0 (clean reactor).
 * Seeds inject local V concentrations to start reactions.
 */
export const INITIAL_U = 1.0 as const;

/**
 * Initial concentration of V (inhibitor) — zero except at seeds.
 */
export const INITIAL_V = 0.0 as const;

/**
 * Perturbation amplitude for random initial noise on U.
 * Small noise prevents the simulation from staying in the
 * trivial (U=1, V=0) fixed point.
 */
export const INIT_NOISE_AMPLITUDE = 0.05 as const;

/**
 * Seed concentration of V when user clicks/touches.
 * Value of 1.0 = saturate V at seed location.
 */
export const INTERACTION_SEED_V = 1.0 as const;

/**
 * Seed concentration of U when user clicks/touches.
 * Set to 0 at seed — depletes activator to bootstrap reaction.
 */
export const INTERACTION_SEED_U = 0.0 as const;
