/**
 * paletteStore.ts — Lightweight palette state pub/sub
 *
 * Bridges the imperative WebGL simulation loop (which mutates refs directly,
 * no React re-renders) and React components that need to respond to palette
 * changes (e.g. EmailIcon accent color).
 *
 * Not a full state manager — just a module-level singleton with subscribe/notify.
 * Chosen over React context because the palette changes originate deep inside
 * a rAF loop and do not go through React state at all.
 *
 * Palette index map (mirrors fluid/shaders.ts DISPLAY_FRAG palettes):
 *   0 = "Jovian"     — mahogany → ochre → cream → amber (Jupiter GRS)
 *   1 = "Magma"      — indigo-black → magenta → amber → cream (lava lamp)
 *   2 = "CloudAtlas" — void → midnight → cerulean → white (Earth from orbit)
 *   3 = "Aurora"     — black → violet → emerald → electric teal → cyan (Northern Lights)
 *   4 = "Ember"      — black-red → ruby → orange → gold → pale ivory (Burning Embers)
 *   5 = "Abyss"      — black → navy → bioluminescent cyan → white (Deep Ocean)
 *   6 = "Rainbow"    — dark violet base → full ROYGBIV spectrum (Full Spectrum)
 */

export type PaletteIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const PALETTE_COUNT = 7 as const;

// ─── Accent color definitions ─────────────────────────────────────────────────
//
// Each accent is a representative highlight color from the mid-bright zone of
// the corresponding fluid palette. Used by UI overlays (EmailIcon) to harmonise
// with the active simulation aesthetic.
//
// Source: DISPLAY_FRAG palette functions in fluid/shaders.ts (t ≈ 0.60-0.80):
//   Jovian     — palette_jovian  t≈0.75: warm cream-tan    → #F4DC9F
//   Magma      — palette_magma   t≈0.60: hot amber gold    → #F5B932
//   CloudAtlas — palette_cloud   t≈0.55: clear cerulean    → #78BEF0
//   Aurora     — palette_aurora  t≈0.55: vivid aurora green → #00E678
//   Ember      — palette_ember   t≈0.65: blazing orange    → #FA8C14
//   Abyss      — palette_abyss   t≈0.70: biolum cyan-teal  → #00E6D2
//   Rainbow    — palette_rainbow t≈0.65: vivid lime green  → #3CFF50
//
// All values are RGBA CSS strings so components can apply transparency.

export interface PaletteAccent {
  /** Primary accent color as CSS hex string */
  color: string;
  /** Translucent variant for borders / glows */
  colorAlpha: (alpha: number) => string;
  /** Raw RGB components [0-255] for custom alpha compositions */
  r: number;
  g: number;
  b: number;
}

export const PALETTE_ACCENTS: readonly PaletteAccent[] = [
  // 0: Jovian — warm cream (Jupiter atmospheric band highlight)
  // palette_jovian at t≈0.75: mix(ochre, cream) ≈ rgb(244, 220, 160)
  {
    color: "#F4DC9F",
    r: 244,
    g: 220,
    b: 160,
    colorAlpha: (a) => `rgba(244, 220, 160, ${a})`,
  },
  // 1: Magma — amber gold (lava lamp molten highlight)
  // palette_magma at t≈0.60: mix(magenta, amber) peak ≈ rgb(245, 185, 50)
  {
    color: "#F5B932",
    r: 245,
    g: 185,
    b: 50,
    colorAlpha: (a) => `rgba(245, 185, 50, ${a})`,
  },
  // 2: CloudAtlas — cerulean (Earth atmosphere / nebula highlight)
  // palette_cloud at t≈0.55: mid cerulean ≈ rgb(120, 190, 240)
  {
    color: "#78BEF0",
    r: 120,
    g: 190,
    b: 240,
    colorAlpha: (a) => `rgba(120, 190, 240, ${a})`,
  },
  // 3: Aurora — vivid aurora green (Northern Lights mid-band peak)
  // palette_aurora at t≈0.55: near-peak emerald-teal ≈ rgb(0, 230, 120)
  {
    color: "#00E678",
    r: 0,
    g: 230,
    b: 120,
    colorAlpha: (a) => `rgba(0, 230, 120, ${a})`,
  },
  // 4: Ember — blazing orange (burning embers at peak heat)
  // palette_ember at t≈0.65: mix(orange, gold) ≈ rgb(250, 140, 20)
  {
    color: "#FA8C14",
    r: 250,
    g: 140,
    b: 20,
    colorAlpha: (a) => `rgba(250, 140, 20, ${a})`,
  },
  // 5: Abyss — bioluminescent cyan-teal (deep ocean glow)
  // palette_abyss at t≈0.70: peak biolum ≈ rgb(0, 230, 210)
  {
    color: "#00E6D2",
    r: 0,
    g: 230,
    b: 210,
    colorAlpha: (a) => `rgba(0, 230, 210, ${a})`,
  },
  // 6: Rainbow — vivid lime-green (mid-spectrum peak, hue ≈ 120°)
  // palette_rainbow at t≈0.65: HSV hue ≈ 0.32 (green) at full brightness ≈ rgb(60, 255, 80)
  {
    color: "#3CFF50",
    r: 60,
    g: 255,
    b: 80,
    colorAlpha: (a) => `rgba(60, 255, 80, ${a})`,
  },
] as const;

// ─── Store ────────────────────────────────────────────────────────────────────

type PaletteListener = (index: PaletteIndex) => void;

let _current: PaletteIndex = 0; // matches DEFAULT_PALETTE_INDEX in fluid/params.ts (Jupiter)
const _listeners = new Set<PaletteListener>();

/**
 * Notify all subscribers that the palette has changed.
 * Called by FluidScene when the P key cycles the palette.
 * Safe to call from inside a rAF loop — just iterates a Set.
 */
export function notifyPaletteChange(index: PaletteIndex): void {
  _current = index;
  for (const fn of _listeners) {
    fn(index);
  }
}

/**
 * Get the current active palette index.
 * Useful for reading initial state on component mount.
 */
export function getPaletteIndex(): PaletteIndex {
  return _current;
}

/**
 * Get the accent for the current active palette.
 */
export function getPaletteAccent(): PaletteAccent {
  return PALETTE_ACCENTS[_current];
}

/**
 * Subscribe to palette changes. Returns an unsubscribe function.
 *
 * @example
 * useEffect(() => {
 *   const unsub = subscribePalette(setIdx);
 *   return unsub;
 * }, []);
 */
export function subscribePalette(fn: PaletteListener): () => void {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}
