/**
 * blobPhysics.ts — Module-level physics store for viewport-bouncing blobs.
 *
 * Architecture
 * ─────────────
 * This module owns the canonical physics state for all blobs. It is a plain
 * module singleton (no React state, no Zustand) so it can be read/written
 * from both React components and R3F useFrame callbacks without overhead.
 *
 * Physics model
 * ─────────────
 * - Attractor gravity: each frame, blobs accelerate toward the gravity attractor
 *   (mouse cursor on desktop, or gyroscope direction on mobile — AC 4/5).
 * - Directional gravity: additive directional force (gyroscope tilt — AC 4).
 * - Damping: gentle velocity reduction each frame for stable oscillation.
 * - Elastic edge bouncing: blobs reflect off all 4 viewport edges (AC 8/9).
 *
 * Consumers
 * ─────────
 * - BlobPhysicsController: calls stepPhysics() each frame, reads getBlobs()
 *   to drive Three.js group positions.
 * - Click handler (AC 6): calls splitBlob() to split on click.
 * - Gyroscope hook (AC 4): passes directional gravity into stepPhysics().
 */

// ─── Constants ────────────────────────────────────────────────────────────────

/** Maximum number of concurrent blobs. Enforced in addBlob / splitBlob. */
export const MAX_BLOBS = 128;

/**
 * Minimum visual radius (world units). Splitting a blob whose radius
 * would produce children below this threshold is blocked.
 * Corresponds to roughly 10% of the initial blob radius (1.5).
 */
export const MIN_BLOB_RADIUS = 0.15;

/** Default initial blob radius in world units. */
export const DEFAULT_BLOB_RADIUS = 1.5;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface BlobPhysicsState {
  /** Unique stable identifier. */
  id: string;
  /** World-space position in XY plane (z is always 0 for 2D physics). */
  position: { x: number; y: number };
  /** World-space velocity (units/second). */
  velocity: { x: number; y: number };
  /**
   * Visual radius in world units.
   * Physics collision uses this for edge bounce clamping.
   * NOTE: BlobDeformation applies mobile scaling (×0.5) on top of this.
   */
  radius: number;
  /** How many times this blob has been split from its original. */
  generation: number;
}

// ─── Module-level state ───────────────────────────────────────────────────────

let _blobs: BlobPhysicsState[] = [];
let _nextId = 1;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Returns the current live blob array.
 * Read directly — do not mutate the returned array, only read it.
 * Physics step mutates blob objects in-place for zero GC pressure.
 */
export function getBlobs(): readonly BlobPhysicsState[] {
  return _blobs;
}

/** Number of active blobs. */
export function getBlobCount(): number {
  return _blobs.length;
}

/**
 * Initialise the physics store with a single resting blob.
 * Safe to call multiple times — skips if blobs already exist.
 * Call once on component mount.
 */
export function initBlobs(radius = DEFAULT_BLOB_RADIUS): void {
  if (_blobs.length > 0) return;
  _blobs.push({
    id: `blob-${_nextId++}`,
    position: { x: 0, y: 0 },
    velocity: { x: 0.4, y: 0.5 },
    radius,
    generation: 0,
  });
}

/**
 * Reset the physics store (e.g. on unmount or test teardown).
 * Creates one fresh blob at centre.
 */
export function resetBlobs(radius = DEFAULT_BLOB_RADIUS): void {
  _blobs = [];
  _nextId = 1;
  initBlobs(radius);
}

/**
 * Add an arbitrary blob to the store.
 * Returns the added blob, or null if MAX_BLOBS would be exceeded.
 */
export function addBlob(
  state: Omit<BlobPhysicsState, 'id'>
): BlobPhysicsState | null {
  if (_blobs.length >= MAX_BLOBS) return null;
  const blob: BlobPhysicsState = { id: `blob-${_nextId++}`, ...state };
  _blobs.push(blob);
  return blob;
}

/**
 * Split a blob in two.
 *
 * - Parent radius halved, child born at same position with same radius.
 * - Both blobs receive opposite velocity kicks to fly apart.
 * - Returns [parent, child] on success.
 * - Returns null if:
 *     • blob id not found
 *     • resulting child radius < MIN_BLOB_RADIUS (too small)
 *     • MAX_BLOBS would be exceeded
 */
export function splitBlob(
  id: string
): [BlobPhysicsState, BlobPhysicsState] | null {
  const idx = _blobs.findIndex((b) => b.id === id);
  if (idx === -1) return null;

  const parent = _blobs[idx];
  const newRadius = parent.radius * 0.5;

  if (newRadius < MIN_BLOB_RADIUS) return null;
  if (_blobs.length >= MAX_BLOBS) return null;

  // Random kick direction so children fly apart naturally
  const kickAngle = Math.random() * Math.PI * 2;
  const kickSpeed = 1.8;

  // Resize parent in-place
  parent.radius = newRadius;
  parent.generation += 1;
  parent.velocity.x += Math.cos(kickAngle) * kickSpeed;
  parent.velocity.y += Math.sin(kickAngle) * kickSpeed;

  // Create child at same position, opposite kick
  const child: BlobPhysicsState = {
    id: `blob-${_nextId++}`,
    position: { x: parent.position.x, y: parent.position.y },
    velocity: {
      x: parent.velocity.x - Math.cos(kickAngle) * kickSpeed * 2,
      y: parent.velocity.y - Math.sin(kickAngle) * kickSpeed * 2,
    },
    radius: newRadius,
    generation: parent.generation,
  };

  _blobs.push(child);
  return [parent, child];
}

/**
 * Remove a blob by id. No-op if not found.
 */
export function removeBlob(id: string): void {
  const idx = _blobs.findIndex((b) => b.id === id);
  if (idx !== -1) _blobs.splice(idx, 1);
}

// ─── Physics step ─────────────────────────────────────────────────────────────

/**
 * Physics constants — tuned for a fluid, interactive feel.
 *
 * ATTRACTOR_STRENGTH: How hard the mouse "pulls" blobs per second.
 *   3.5 gives snappy but not sticky attraction.
 *
 * DIRECTIONAL_STRENGTH: Force scale for gyroscope tilt (m/s² NDC → world).
 *
 * DAMPING: Fraction of velocity lost per second. 0.12 gives gentle deceleration
 *   that allows blobs to oscillate near the mouse without going infinite.
 *
 * ELASTICITY: Fraction of velocity retained after wall bounce. 0.82 = slightly
 *   inelastic so blobs don't ping-pong forever.
 */
const ATTRACTOR_STRENGTH = 3.5;
const DIRECTIONAL_STRENGTH = 5.0;
const DAMPING = 0.12;
const ELASTICITY = 0.82;

/**
 * stepPhysics — advance all blobs by one time-step.
 *
 * Call from R3F useFrame each frame. The function mutates blob objects
 * in-place for zero allocation (no GC pressure at 60fps).
 *
 * Physics priority (AC 9: edge bounce wins over gravity):
 *   1. Apply attractor / directional gravity → update velocity
 *   2. Damp velocity
 *   3. Integrate position
 *   4. Clamp to viewport bounds + reflect velocity (bounce wins)
 *
 * @param attractorX   - World-space X of gravity attractor (mouse)
 * @param attractorY   - World-space Y of gravity attractor
 * @param attractorActive - Whether attractor is currently live
 * @param directionalGX - Directional gravity X (gyroscope NDC; 0 on desktop)
 * @param directionalGY - Directional gravity Y
 * @param halfW        - Half viewport width in world units
 * @param halfH        - Half viewport height in world units
 * @param dt           - Frame delta time in seconds
 */
export function stepPhysics(
  attractorX: number,
  attractorY: number,
  attractorActive: boolean,
  directionalGX: number,
  directionalGY: number,
  halfW: number,
  halfH: number,
  dt: number
): void {
  // Hard-cap dt to prevent tunneling on tab focus / lag spikes
  const clampedDt = Math.min(dt, 0.05);

  for (const blob of _blobs) {
    // ── 1. Attractor gravity (mouse / touch) ───────────────────────────────
    if (attractorActive) {
      const dx = attractorX - blob.position.x;
      const dy = attractorY - blob.position.y;
      const dist = Math.sqrt(dx * dx + dy * dy);

      if (dist > 0.05) {
        // Linear attractor: constant-magnitude pull toward the cursor.
        // (Inverse-square would cause instability when mouse is very close.)
        const factor = ATTRACTOR_STRENGTH * clampedDt;
        blob.velocity.x += (dx / dist) * factor;
        blob.velocity.y += (dy / dist) * factor;
      }
    }

    // ── 2. Directional gravity (gyroscope tilt — supplied by AC 4 hook) ───
    blob.velocity.x += directionalGX * DIRECTIONAL_STRENGTH * clampedDt;
    blob.velocity.y += directionalGY * DIRECTIONAL_STRENGTH * clampedDt;

    // ── 3. Velocity damping ────────────────────────────────────────────────
    // Frame-rate independent: pow(1-damping, dt) decays at the same rate
    // regardless of whether we're running at 30fps or 120fps.
    const dampFactor = Math.pow(1 - DAMPING, clampedDt * 60);
    blob.velocity.x *= dampFactor;
    blob.velocity.y *= dampFactor;

    // ── 4. Integrate position ──────────────────────────────────────────────
    blob.position.x += blob.velocity.x * clampedDt;
    blob.position.y += blob.velocity.y * clampedDt;

    // ── 5. Edge bounce — wins over gravity (AC 8 / AC 9) ──────────────────
    // Clamp position to viewport bounds and reflect velocity.
    // We run this AFTER integration so the constraint is always enforced last.
    const boundX = halfW - blob.radius;
    const boundY = halfH - blob.radius;

    // Guard against degenerate bounds (blob larger than viewport)
    const clampedBX = Math.max(boundX, 0);
    const clampedBY = Math.max(boundY, 0);

    if (blob.position.x > clampedBX) {
      blob.position.x = clampedBX;
      blob.velocity.x = -Math.abs(blob.velocity.x) * ELASTICITY;
    } else if (blob.position.x < -clampedBX) {
      blob.position.x = -clampedBX;
      blob.velocity.x = Math.abs(blob.velocity.x) * ELASTICITY;
    }

    if (blob.position.y > clampedBY) {
      blob.position.y = clampedBY;
      blob.velocity.y = -Math.abs(blob.velocity.y) * ELASTICITY;
    } else if (blob.position.y < -clampedBY) {
      blob.position.y = -clampedBY;
      blob.velocity.y = Math.abs(blob.velocity.y) * ELASTICITY;
    }
  }
}
