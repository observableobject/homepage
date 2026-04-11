/**
 * physicsStore.ts — Runtime-mutable rocket physics constants with pub/sub.
 *
 * Exposes a single mutable `physicsConstants` object that the rAF loops in
 * RocketOverlay and FluidScene read directly each frame (no subscription
 * needed for the render path — just read the live object).
 *
 * React components (PhysicsPanel sliders) mutate via `updatePhysics()` and
 * subscribe to `subscribePhysics()` for re-renders.
 *
 * Separate panel open/close state lets FluidScene's D-key handler and
 * MobileHUD's long-press handler toggle the panel without prop-drilling.
 */

export interface PhysicsConstants {
  /** Passive drag coefficient s⁻¹ — rocket decelerates naturally after thrust. */
  drag: number;
  /** Thrust acceleration UV/s² — how quickly rocket accelerates. */
  thrust: number;
  /** Maximum rocket speed UV/s — upper velocity bound. */
  maxSpeed: number;
  /** Angular velocity rad/frame — rotation rate per frame at 60 fps. */
  rotation: number;
  /** Physics fidelity scalar — multiplies all fluid↔rocket coupling forces. */
  fidelity: number;
  /** Brake drag coefficient s⁻¹ — extra damping when braking. */
  brakeDrag: number;
}

// Defaults matching the calibrated constants in RocketOverlay / rocketStore
const DEFAULTS: Readonly<PhysicsConstants> = {
  drag:     0.32,
  thrust:   0.15,
  maxSpeed: 0.9,
  rotation: 0.055,
  fidelity: 1.0,
  brakeDrag: 3.6,
} as const;

/**
 * Live, mutable physics constants.  Read directly in rAF loops — always
 * reflects the latest slider values without any subscription overhead.
 */
export const physicsConstants: PhysicsConstants = { ...DEFAULTS };

// ─── Physics constants pub/sub ────────────────────────────────────────────────

const constantsListeners = new Set<(c: PhysicsConstants) => void>();

/** Merge partial overrides into physicsConstants and notify subscribers. */
export function updatePhysics(partial: Partial<PhysicsConstants>): void {
  Object.assign(physicsConstants, partial);
  const snapshot = { ...physicsConstants };
  constantsListeners.forEach((fn) => fn(snapshot));
}

/** Subscribe to physics constant changes. Returns unsubscribe fn. */
export function subscribePhysics(
  fn: (c: PhysicsConstants) => void
): () => void {
  constantsListeners.add(fn);
  return () => constantsListeners.delete(fn);
}

/** Reset all constants to their default values. */
export function resetPhysics(): void {
  Object.assign(physicsConstants, DEFAULTS);
  const snapshot = { ...physicsConstants };
  constantsListeners.forEach((fn) => fn(snapshot));
}

// ─── Physics panel open/close state ──────────────────────────────────────────

let panelOpen = false;
const panelListeners = new Set<(open: boolean) => void>();

/** Returns current panel open state (synchronous, no hook needed). */
export function isPanelOpen(): boolean {
  return panelOpen;
}

/** Toggle physics panel open/closed and notify subscribers. */
export function togglePhysicsPanel(): void {
  panelOpen = !panelOpen;
  panelListeners.forEach((fn) => fn(panelOpen));
}

/** Subscribe to panel open/close changes. Returns unsubscribe fn. */
export function subscribePhysicsPanel(
  fn: (open: boolean) => void
): () => void {
  panelListeners.add(fn);
  return () => panelListeners.delete(fn);
}
