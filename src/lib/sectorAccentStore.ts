/**
 * sectorAccentStore.ts — Active sector palette accent pub/sub
 *
 * Bridges the sector transition system (which updates sector coordinates in
 * a rAF loop / imperative code) and React UI components that need to reflect
 * the current sector's color identity — HUD accent, sector label tint,
 * dock/undock overlay glow, etc.
 *
 * Pattern mirrors paletteStore.ts: module-level singleton, subscribe/notify,
 * no React dependency. Safe to call from inside a rAF loop.
 *
 * CSS custom properties are applied to `document.documentElement` on each
 * sector change so that any component can consume:
 *
 *   var(--sector-accent)         — hex color,  e.g. "#A3F0C2"
 *   var(--sector-accent-r)       — integer 0-255
 *   var(--sector-accent-g)       — integer 0-255
 *   var(--sector-accent-b)       — integer 0-255
 *   var(--sector-accent-mid)     — rgba with 0.35 alpha (borders, fills)
 *   var(--sector-accent-glow)    — rgba with 0.50 alpha (glows, shadows)
 *   var(--sector-accent-faint)   — rgba with 0.12 alpha (subtle tints)
 *   var(--sector-bg)             — background tint hex (darkest stop)
 *   var(--sector-bg-r)           — bg red 0-255
 *   var(--sector-bg-g)           — bg green 0-255
 *   var(--sector-bg-b)           — bg blue 0-255
 *
 * Usage:
 * ```ts
 * // Notify on sector change (call from FluidScene / transition system):
 * import { notifySectorAccentChange } from '@/lib/sectorAccentStore';
 * notifySectorAccentChange(col, row);
 *
 * // Subscribe in a React component:
 * import { subscribeSectorAccent, getSectorAccent } from '@/lib/sectorAccentStore';
 * const [accent, setAccent] = useState(getSectorAccent);
 * useEffect(() => subscribeSectorAccent(({ accent }) => setAccent(accent)), []);
 * ```
 */

import { type PaletteColor } from './sectorPalette';
import { HOME_SECTOR } from './sectorSeed';
import { getPaletteIndex, PALETTE_ACCENTS } from './paletteStore';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SectorAccentPayload {
  /** Mid-bright accent color for this sector. */
  accent: PaletteColor;
  /** Darkest stop — near-black background tint. */
  bg: PaletteColor;
  /** Grid column (normalised). */
  col: number;
  /** Grid row (normalised). */
  row: number;
}

export type SectorAccentListener = (payload: SectorAccentPayload) => void;

// ─── Internal state ───────────────────────────────────────────────────────────

let _payload: SectorAccentPayload | null = null;
const _listeners = new Set<SectorAccentListener>();

/**
 * Build a PaletteColor from the current global palette accent (0-255 RGB).
 * All sectors share the same accent so the "universe" color scheme is uniform.
 */
function _paletteColorFromGlobal(): { accent: PaletteColor; bg: PaletteColor } {
  const pa = PALETTE_ACCENTS[getPaletteIndex()];
  const r01 = pa.r / 255, g01 = pa.g / 255, b01 = pa.b / 255;
  const accent: PaletteColor = {
    h: 0, s: 80, l: 60,
    r: r01, g: g01, b: b01,
    hex: pa.color,
    css: pa.color,
    rgba: (alpha) => pa.colorAlpha(alpha),
  };
  // Near-black background tint — same across all palettes for deep-space feel
  const bg: PaletteColor = {
    h: 0, s: 10, l: 5,
    r: 0.06, g: 0.06, b: 0.08,
    hex: '#0f0f14',
    css: '#0f0f14',
    rgba: (alpha) => `rgba(15, 15, 20, ${alpha})`,
  };
  return { accent, bg };
}

/** Lazy-initialise with the current global palette on first read. */
function _ensureInit(): SectorAccentPayload {
  if (_payload === null) {
    const [hc, hr] = HOME_SECTOR;
    const { accent, bg } = _paletteColorFromGlobal();
    _payload = { accent, bg, col: hc, row: hr };
    _applyCssVars(_payload);
  }
  return _payload;
}

// ─── CSS variable injection ───────────────────────────────────────────────────

/**
 * Apply sector palette accent as CSS custom properties on :root.
 *
 * Called automatically on every sector change so any component can use
 * `var(--sector-accent)` etc. in inline styles or Tailwind arbitrary values.
 *
 * Safe to call on the server (document check) — no-ops during SSR.
 */
function _applyCssVars(p: SectorAccentPayload): void {
  if (typeof document === 'undefined') return;

  const { accent, bg } = p;
  const ar = Math.round(accent.r * 255);
  const ag = Math.round(accent.g * 255);
  const ab = Math.round(accent.b * 255);
  const br = Math.round(bg.r * 255);
  const bg_g = Math.round(bg.g * 255);
  const bb = Math.round(bg.b * 255);

  const root = document.documentElement;
  root.style.setProperty('--sector-accent',       accent.hex);
  root.style.setProperty('--sector-accent-r',     String(ar));
  root.style.setProperty('--sector-accent-g',     String(ag));
  root.style.setProperty('--sector-accent-b',     String(ab));
  root.style.setProperty('--sector-accent-mid',   `rgba(${ar}, ${ag}, ${ab}, 0.35)`);
  root.style.setProperty('--sector-accent-glow',  `rgba(${ar}, ${ag}, ${ab}, 0.50)`);
  root.style.setProperty('--sector-accent-faint', `rgba(${ar}, ${ag}, ${ab}, 0.12)`);
  root.style.setProperty('--sector-bg',           bg.hex);
  root.style.setProperty('--sector-bg-r',         String(br));
  root.style.setProperty('--sector-bg-g',         String(bg_g));
  root.style.setProperty('--sector-bg-b',         String(bb));
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Notify all subscribers that the active sector has changed.
 *
 * Derives the sector palette from coordinates, updates CSS custom properties
 * on :root, then fans out to all registered listeners.
 *
 * Safe to call every frame — palette derivation is O(1) pure arithmetic;
 * CSS property updates are only applied when the sector actually changes
 * (caller is responsible for debouncing if needed, but the cost is low).
 *
 * @param col  Target sector column (wrapped mod GRID_COLS internally).
 * @param row  Target sector row   (wrapped mod GRID_ROWS internally).
 */
/**
 * Notify all subscribers that the active sector has changed.
 *
 * Uses the current global palette accent (not per-sector colors) so all
 * sectors share the same color scheme.  Pressing P changes the global palette
 * which propagates to every sector uniformly via `notifyGlobalPaletteAccent`.
 */
export function notifySectorAccentChange(col: number, row: number): void {
  const { accent, bg } = _paletteColorFromGlobal();
  _payload = { accent, bg, col, row };
  _applyCssVars(_payload);
  for (const fn of _listeners) {
    fn(_payload);
  }
}

/**
 * Re-broadcast the current accent after a global palette change (P key).
 *
 * Call this whenever the active palette index changes so UI components
 * (DockOverlay, SectorLabel, MobileHUD) update their accent tint immediately.
 */
export function notifyGlobalPaletteAccent(): void {
  const col = _payload?.col ?? HOME_SECTOR[0];
  const row = _payload?.row ?? HOME_SECTOR[1];
  notifySectorAccentChange(col, row);
}

/**
 * Get the current sector palette accent payload.
 * Initialises with the home sector palette if called before any notify.
 */
export function getSectorAccentPayload(): SectorAccentPayload {
  return _ensureInit();
}

/**
 * Get just the accent PaletteColor for the active sector.
 * Convenience shorthand for `getSectorAccentPayload().accent`.
 */
export function getSectorAccent(): PaletteColor {
  return _ensureInit().accent;
}

/**
 * Get just the background PaletteColor for the active sector.
 * Convenience shorthand for `getSectorAccentPayload().bg`.
 */
export function getSectorBg(): PaletteColor {
  return _ensureInit().bg;
}

/**
 * Subscribe to sector accent changes.
 * Returns an unsubscribe function — call it in useEffect cleanup.
 *
 * The listener is called immediately if the store is already initialised,
 * but NOT on the initial subscribe call — read initial state via
 * `getSectorAccent()` / `getSectorAccentPayload()`.
 *
 * @example
 * useEffect(() => {
 *   return subscribeSectorAccent(({ accent }) => setAccent(accent));
 * }, []);
 */
export function subscribeSectorAccent(fn: SectorAccentListener): () => void {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}
