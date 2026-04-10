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
 * Palette index map (mirrors displayShader.ts PaletteIndex):
 *   0 = "Geidi Prime"  — grayscale infrared, dark industrial
 *   1 = "Faded Acid"   — muted desaturated psychedelic (default)
 *   2 = "Abyssal"      — bioluminescent deep sea, electric cyan
 */

export type PaletteIndex = 0 | 1 | 2;
export const PALETTE_COUNT = 3 as const;

// ─── Accent color definitions ─────────────────────────────────────────────────
//
// Each accent is a representative "highlight" color extracted from the
// corresponding palette's bright zone. Used by UI overlays (EmailIcon)
// to harmonise with the active simulation aesthetic.
//
// Source values:
//   Geidi Prime — palette_geidi t≈0.75: carbon steel → pale infrared
//     → vec3(0.630, 0.612, 0.590) → #A19C97 warm steel-gray
//   Faded Acid  — palette_faded_acid t≈0.60: dusty chartreuse → muted mauve
//     → vec3(0.52, 0.43, 0.34) but leaning chartreuse → #8C9B50 olive-green
//   Abyssal     — palette_abyssal t≈0.65: deep teal → vivid cyan
//     → vec3(0.030, 0.540, 0.670) → #0FB8D8 electric teal-cyan
//
// All values are RGBA CSS strings so components can apply transparency.

export interface PaletteAccent {
  /** Primary accent color as CSS hex or rgb string */
  color: string;
  /** Lighter translucent variant for borders / glows */
  colorAlpha: (alpha: number) => string;
  /** Raw RGB components for custom alpha compositions */
  r: number;
  g: number;
  b: number;
}

export const PALETTE_ACCENTS: readonly PaletteAccent[] = [
  // 0: Geidi Prime — warm infrared steel
  {
    color: "#C4BAA8",
    r: 196,
    g: 186,
    b: 168,
    colorAlpha: (a) => `rgba(196, 186, 168, ${a})`,
  },
  // 1: Faded Acid — dusty chartreuse / olive (default palette)
  {
    color: "#8C9B50",
    r: 140,
    g: 155,
    b: 80,
    colorAlpha: (a) => `rgba(140, 155, 80, ${a})`,
  },
  // 2: Abyssal — electric bioluminescent cyan
  {
    color: "#0FC8E8",
    r: 15,
    g: 200,
    b: 232,
    colorAlpha: (a) => `rgba(15, 200, 232, ${a})`,
  },
] as const;

// ─── Store ────────────────────────────────────────────────────────────────────

type PaletteListener = (index: PaletteIndex) => void;

let _current: PaletteIndex = 1; // matches DEFAULT_PALETTE_INDEX in displayShader.ts
const _listeners = new Set<PaletteListener>();

/**
 * Notify all subscribers that the palette has changed.
 * Called by GrayScottScene when the P key cycles the palette.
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
