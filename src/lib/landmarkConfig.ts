/**
 * landmarkConfig.ts — Landmark Configuration Data Structure
 *
 * Single source of truth for all landmark rendering metadata associated with
 * content sectors (About, Work, Contact).  Landmark rendering systems (radar,
 * sector overlay, dock trigger zone) import from this module rather than
 * duplicating coordinate or visual-style information.
 *
 * ## Design
 *
 * `LANDMARK_CONFIG` maps every `ContentSectorKey` to a `LandmarkConfigEntry`
 * that bundles:
 *   - `col / row`     — Grid coordinates (mirrors `CONTENT_SECTORS` for
 *                       renderer convenience; the canonical position source
 *                       remains `CONTENT_SECTORS` in `sectorSeed.ts`).
 *   - `shapeType`     — Visual shape variant consumed by the landmark renderer.
 *   - `size`          — Normalised radius / scale ∈ (0, 1].  Renderers may
 *                       multiply by their own pixel budget.
 *   - `label`         — Human-readable display label shown in the HUD and
 *                       dock overlay (e.g. "About", "Work", "Contact").
 *
 * ## Extensibility
 *
 * - Adding a new content sector: add its key to `CONTENT_SECTORS` in
 *   `sectorSeed.ts`, then add a matching entry here.
 * - Adding new visual metadata fields: extend `LandmarkMeta` — the
 *   `LandmarkConfigEntry` type is derived automatically.
 * - Changing shape variants: extend `LandmarkShapeType`.  Renderers switch on
 *   this union so TypeScript will surface unhandled cases.
 *
 * ## Usage
 *
 * ```ts
 * import { LANDMARK_CONFIG, getLandmarkEntry } from '@/lib/landmarkConfig';
 *
 * // Direct access (type-safe key)
 * const about = LANDMARK_CONFIG.about;
 * console.log(about.label);      // "About"
 * console.log(about.shapeType);  // "ring"
 *
 * // Runtime lookup with unknown key
 * const entry = getLandmarkEntry('work');  // LandmarkConfigEntry | null
 * ```
 *
 * @module
 */

import { CONTENT_SECTORS, ContentSectorKey } from './sectorSeed';

// ─── Shape Type ───────────────────────────────────────────────────────────────

/**
 * Visual shape variants for landmark renderers.
 *
 * Each variant corresponds to a distinct geometry / shader path:
 *
 * | Value     | Appearance                                     |
 * |-----------|------------------------------------------------|
 * | `'ring'`  | Pulsing concentric ring — "About" sector       |
 * | `'beacon'`| Vertical light column with halo — "Contact"    |
 * | `'gate'`  | Rectangular arch / portal — "Work" sector      |
 *
 * Extend this union when adding new shape renderers.  All switch statements
 * over `LandmarkShapeType` should include an exhaustive-check (`never`) branch
 * so TypeScript surfaces unhandled additions.
 */
export type LandmarkShapeType = 'ring' | 'beacon' | 'gate';

// ─── Landmark Metadata ────────────────────────────────────────────────────────

/**
 * Visual and labelling metadata for a single landmark.
 *
 * These fields drive the landmark renderer — they describe *how* to draw the
 * landmark, not *where* (coordinates live in `LandmarkConfigEntry`).
 */
export interface LandmarkMeta {
  /**
   * Geometry / shader variant to render for this landmark.
   * Renderers switch on this value to select the appropriate draw path.
   */
  shapeType: LandmarkShapeType;

  /**
   * Normalised size scalar ∈ (0, 1].
   *
   * `1.0` = maximum landmark footprint (renderer-defined absolute size).
   * Renderers scale their pixel budget by this value, so a `size` of `0.6`
   * renders at 60% of the maximum landmark footprint.
   */
  size: number;

  /**
   * Human-readable display label.
   *
   * Shown in:
   *   - Radar HUD (tooltip / arrow label)
   *   - Dock overlay header
   *   - Any future mini-map or sector info panel
   */
  label: string;
}

// ─── Config Entry ─────────────────────────────────────────────────────────────

/**
 * Full landmark descriptor for one content sector.
 *
 * Combines the grid coordinates (mirrored from `CONTENT_SECTORS` for renderer
 * convenience) with the visual metadata defined in `LandmarkMeta`.
 */
export interface LandmarkConfigEntry extends LandmarkMeta {
  /**
   * Grid column — mirrors `CONTENT_SECTORS[key][0]`.
   * Included here so renderers have a single object rather than a pair of
   * imports.  `CONTENT_SECTORS` in `sectorSeed.ts` remains the canonical
   * coordinate source; these values must stay in sync.
   */
  col: number;

  /**
   * Grid row — mirrors `CONTENT_SECTORS[key][1]`.
   */
  row: number;
}

// ─── Config Map Type ──────────────────────────────────────────────────────────

/**
 * Typed map from every `ContentSectorKey` to its `LandmarkConfigEntry`.
 *
 * Using a mapped type ensures that adding a new key to `ContentSectorKey`
 * (via `CONTENT_SECTORS`) triggers a TypeScript error here until a matching
 * entry is added.
 */
export type LandmarkConfigMap = Readonly<Record<ContentSectorKey, LandmarkConfigEntry>>;

// ─── Canonical Config ─────────────────────────────────────────────────────────

/**
 * Landmark configuration — single source of truth for landmark rendering.
 *
 * Every field is `Object.freeze`-d to prevent accidental mutation at runtime.
 * Grid coordinates are derived from `CONTENT_SECTORS` so they stay in sync
 * when sector positions are reconfigured in `sectorSeed.ts`.
 *
 * To relocate a content sector: update `CONTENT_SECTORS` in `sectorSeed.ts`.
 * To change landmark appearance: update the entry below.
 */
export const LANDMARK_CONFIG: LandmarkConfigMap = Object.freeze({
  about: Object.freeze<LandmarkConfigEntry>({
    col:       CONTENT_SECTORS.about[0],
    row:       CONTENT_SECTORS.about[1],
    shapeType: 'ring',
    size:      0.8,
    label:     'About',
  }),

  work: Object.freeze<LandmarkConfigEntry>({
    col:       CONTENT_SECTORS.work[0],
    row:       CONTENT_SECTORS.work[1],
    shapeType: 'gate',
    size:      0.9,
    label:     'Work',
  }),

  contact: Object.freeze<LandmarkConfigEntry>({
    col:       CONTENT_SECTORS.contact[0],
    row:       CONTENT_SECTORS.contact[1],
    shapeType: 'beacon',
    size:      0.7,
    label:     'Contact',
  }),
} satisfies LandmarkConfigMap);

// ─── Lookup Helpers ───────────────────────────────────────────────────────────

/**
 * Return the `LandmarkConfigEntry` for `key`, or `null` if `key` is not a
 * recognised content sector.
 *
 * Prefer direct property access (`LANDMARK_CONFIG.about`) when the key is
 * statically known.  Use this helper for runtime-unknown keys such as those
 * derived from `SectorInfo.content`.
 *
 * @param key  A `ContentSectorKey` string or any unknown string.
 * @returns    The matching entry, or `null`.
 *
 * @example
 * const entry = getLandmarkEntry(sectorInfo.content);
 * if (entry) renderLandmark(entry);
 */
export function getLandmarkEntry(key: string | null | undefined): LandmarkConfigEntry | null {
  if (!key) return null;
  const entry = (LANDMARK_CONFIG as Record<string, LandmarkConfigEntry>)[key];
  return entry ?? null;
}

/**
 * Return all landmark config entries as an ordered array.
 *
 * Iteration order follows insertion order of `LANDMARK_CONFIG` (about, work,
 * contact).  Renderers that need to draw all landmarks in one pass use this
 * rather than `Object.values(LANDMARK_CONFIG)` to benefit from the explicit
 * ordering guarantee.
 *
 * @returns  Immutable array of all `LandmarkConfigEntry` objects.
 */
export function allLandmarkEntries(): ReadonlyArray<LandmarkConfigEntry> {
  return Object.values(LANDMARK_CONFIG) as LandmarkConfigEntry[];
}

/**
 * Type guard — returns true if `key` is a valid `ContentSectorKey` with a
 * corresponding landmark config entry.
 *
 * @example
 * if (isLandmarkKey(sectorInfo.content)) {
 *   const entry = LANDMARK_CONFIG[sectorInfo.content];
 * }
 */
export function isLandmarkKey(key: string | null | undefined): key is ContentSectorKey {
  if (!key) return false;
  return Object.prototype.hasOwnProperty.call(LANDMARK_CONFIG, key);
}
