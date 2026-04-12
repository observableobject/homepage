/**
 * sectorPalette.ts — Deterministic sector color palette generator
 *
 * Sub-AC 7b-i: Given a sector seed, produce a unique 3–5 color palette
 * with hue anchoring, hue-drift harmony, and lightness-contrast enforcement.
 *
 * Design goals:
 *   - Purely deterministic — same sector seed always produces the same palette
 *   - Each sector looks visually distinct (wide hue coverage, varied harmony types)
 *   - Gradient-friendly output: stops ordered dark→light, suitable for GPU gradient mapping
 *   - Contrast enforcement: adjacent stop lightness always differs by ≥ MIN_L_DELTA
 *   - Hue anchoring: a single anchor hue drives the whole palette via a harmony strategy
 *   - Zero side-effects, no React, no WebGL — pure utility
 *
 * Usage:
 * ```ts
 * import { sectorPalette, sectorPaletteFromCoords } from '@/lib/sectorPalette';
 *
 * // From raw seed (use when you already have a sectorSeed value):
 * const palette = sectorPalette(sectorSeed(3, 1));
 * palette.stops[0].hex   // darkest stop, CSS hex
 * palette.accent.css     // primary accent, CSS color string
 *
 * // Convenience: derive directly from grid coordinates:
 * const palette = sectorPaletteFromCoords(3, 1);
 * ```
 *
 * Palette anatomy (gradient from dark → light):
 *   stop[0]      : near-black background tint   (L ≈  4–12,  S ≈ 20–45)
 *   stop[1]      : deep accent with full sat     (L ≈ 22–38,  S ≈ 65–100)
 *   stop[2]      : (4+ stops) mid tone           (L ≈ 42–60,  S ≈ 65–100)
 *   stop[n-2]    : (5 stops)  mid-bright         (L ≈ 63–76,  S ≈ 55–85)
 *   stop[n-1]    : near-white highlight           (L ≈ 83–96,  S ≈ 10–38)
 *
 * Harmony strategies (one selected per sector via seed):
 *   0 – Monochromatic : all stops share anchor hue, vary lightness only
 *   1 – Analogous     : hue drifts ≤ ±50° across stops (adjacent on colour wheel)
 *   2 – Split-comp    : anchor + (anchor+150°) + (anchor+210°) spread
 *   3 – Triadic       : hue at 0°, 120°, 240° from anchor
 *   4 – Complementary : anchor alternates with anchor+180°
 */

import { sectorSeed, SectorRng, subSeed, SUB_SEED } from '@/lib/sectorSeed';

// ─── Constants ────────────────────────────────────────────────────────────────

/** Minimum lightness delta between adjacent stops (contrast enforcement). */
const MIN_L_DELTA = 18;

/** Minimum absolute hue difference between adjacent non-monochromatic stops. */
const MIN_H_DELTA = 12;

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * A single color stop with full HSL, RGB, and CSS representations.
 * All values are pre-computed so consumers never need color-math.
 */
export interface PaletteColor {
  /** Hue in degrees [0, 360). */
  h: number;
  /** Saturation in percent [0, 100]. */
  s: number;
  /** Lightness in percent [0, 100]. */
  l: number;
  /** Normalised red component [0, 1]. */
  r: number;
  /** Normalised green component [0, 1]. */
  g: number;
  /** Normalised blue component [0, 1]. */
  b: number;
  /** CSS hex string, e.g. "#A3F0C2". */
  hex: string;
  /** CSS color string, e.g. "hsl(142, 80%, 60%)". */
  css: string;
  /**
   * Convenience function returning a CSS rgba() string with the given alpha.
   * Useful for glow / border overlays.
   *
   * @param alpha  Opacity ∈ [0, 1].
   */
  rgba: (alpha: number) => string;
}

/**
 * Harmony strategy identifier.
 * Exported so callers can check which strategy was applied (e.g. for debug).
 */
export type HarmonyStrategy =
  | 'monochromatic'
  | 'analogous'
  | 'split-complementary'
  | 'triadic'
  | 'complementary';

/**
 * Complete color palette for a single sector.
 *
 * Stops are ordered darkest (index 0) → lightest (index count-1) and are
 * suitable for direct use as a 1-D gradient texture or CSS gradient stops.
 */
export interface SectorPalette {
  /** Seed that generated this palette (same as `sectorSeed(col, row)`). */
  seed: number;
  /** Number of color stops (3, 4, or 5). */
  count: number;
  /** Color stops ordered from darkest to lightest. */
  stops: readonly PaletteColor[];
  /** Anchor hue in degrees [0, 360) — the palette's chromatic identity. */
  anchorHue: number;
  /** Harmony strategy applied to distribute hues across stops. */
  harmony: HarmonyStrategy;
  /**
   * Primary accent: the most visually prominent mid-bright stop.
   * Suitable for UI highlights, radar arrows, dock overlays.
   * Alias for the penultimate stop on 4-5 stop palettes, stop[1] on 3-stop.
   */
  accent: PaletteColor;
  /**
   * Background color — the darkest stop.
   * Alias for stops[0].
   */
  background: PaletteColor;
}

// ─── HSL ↔ RGB conversion ─────────────────────────────────────────────────────

/**
 * Convert HSL to normalised RGB [0, 1].
 *
 * Standard CSS HSL conversion algorithm.
 *
 * @param h  Hue [0, 360).
 * @param s  Saturation [0, 100].
 * @param l  Lightness [0, 100].
 * @returns  `{ r, g, b }` each ∈ [0, 1].
 */
export function hslToRgb(
  h: number,
  s: number,
  l: number,
): { r: number; g: number; b: number } {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;

  let r = 0, g = 0, b = 0;
  if      (h < 60)  { r = c; g = x; b = 0; }
  else if (h < 120) { r = x; g = c; b = 0; }
  else if (h < 180) { r = 0; g = c; b = x; }
  else if (h < 240) { r = 0; g = x; b = c; }
  else if (h < 300) { r = x; g = 0; b = c; }
  else              { r = c; g = 0; b = x; }

  return { r: r + m, g: g + m, b: b + m };
}

/**
 * Encode a normalised [0,1] RGB triple to a CSS hex string "#RRGGBB".
 */
function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Build a fully populated `PaletteColor` from HSL components.
 * Normalises hue to [0, 360) before all conversions.
 */
function makePaletteColor(h: number, s: number, l: number): PaletteColor {
  // Normalise hue to [0, 360)
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s));
  const ln = Math.max(0, Math.min(100, l));

  const { r, g, b } = hslToRgb(hn, sn, ln);
  const hex  = rgbToHex(r, g, b);
  const css  = `hsl(${Math.round(hn)}, ${Math.round(sn)}%, ${Math.round(ln)}%)`;
  const r255 = Math.round(r * 255);
  const g255 = Math.round(g * 255);
  const b255 = Math.round(b * 255);

  return {
    h: hn,
    s: sn,
    l: ln,
    r,
    g,
    b,
    hex,
    css,
    rgba: (alpha: number) => `rgba(${r255}, ${g255}, ${b255}, ${alpha})`,
  };
}

// ─── Hue harmony builders ─────────────────────────────────────────────────────

/**
 * Return an array of `count` hues for the given harmony strategy.
 *
 * All returned hues are in [0, 360).
 * The anchor hue is always included as the first element.
 *
 * @internal
 */
function buildHues(
  anchor: number,
  count: number,
  strategy: HarmonyStrategy,
  rng: SectorRng,
): number[] {
  switch (strategy) {
    case 'monochromatic':
      // All stops share the anchor hue — lightness carries all contrast.
      return Array.from({ length: count }, () => anchor);

    case 'analogous': {
      // Hue drifts uniformly across stops by a small per-stop increment.
      // Drift direction and magnitude are randomised per sector.
      const driftPerStop = rng.range(15, 48) * (rng.float() < 0.5 ? 1 : -1);
      return Array.from({ length: count }, (_, i) => anchor + i * driftPerStop);
    }

    case 'split-complementary': {
      // Anchor + two stops offset ±(150 + jitter)° from complement.
      const jitter = rng.range(0, 25);
      const pool = [
        anchor,
        anchor + 150 + jitter,
        anchor + 210 - jitter,
        anchor + 180,           // pure complement (used only if count ≥ 4)
        anchor + 30,            // slight analogous extension
      ];
      return pool.slice(0, count);
    }

    case 'triadic': {
      // Three primary hues at 120° intervals; extras interpolated.
      const offset = rng.range(0, 30);
      const pool = [
        anchor,
        anchor + 120 + offset,
        anchor + 240 - offset,
        anchor + 60,            // fill slot 4
        anchor + 180,           // fill slot 5
      ];
      return pool.slice(0, count);
    }

    case 'complementary': {
      // Alternates between anchor and its complement (+180°).
      const pool = Array.from({ length: count }, (_, i) =>
        i % 2 === 0 ? anchor : anchor + 180,
      );
      return pool;
    }
  }
}

// ─── Lightness distribution ───────────────────────────────────────────────────

/**
 * Build a `count`-length array of lightness values ordered dark → light
 * with contrast enforcement (adjacent Ls differ by ≥ MIN_L_DELTA).
 *
 * @internal
 */
function buildLightnesses(count: number, rng: SectorRng): number[] {
  // Named lightness bands for up to 5 stops (dark → light).
  // Ranges define the target zone; rng picks within each zone.
  const bands: Array<[number, number]> = [
    [4,  13],   // stop 0 — background tint (near black)
    [22, 40],   // stop 1 — deep accent
    [43, 61],   // stop 2 — mid tone
    [63, 76],   // stop 3 — mid-bright
    [83, 96],   // stop 4 — highlight (near white)
  ];

  // Pick the last `count` bands (always include the extreme ends).
  // For count=3: use bands [0, 2, 4]
  // For count=4: use bands [0, 1, 3, 4]
  // For count=5: use all bands [0, 1, 2, 3, 4]
  let indices: number[];
  switch (count) {
    case 3:  indices = [0, 2, 4]; break;
    case 4:  indices = [0, 1, 3, 4]; break;
    default: indices = [0, 1, 2, 3, 4]; break;
  }

  const lightnesses = indices.map(i => rng.range(bands[i][0], bands[i][1]));

  // Contrast enforcement: ensure each adjacent pair differs by ≥ MIN_L_DELTA.
  // If a pair is too close, nudge the lighter stop up (clamped to 97) or
  // the darker stop down (clamped to 2) to restore contrast.
  for (let i = 1; i < lightnesses.length; i++) {
    const delta = lightnesses[i] - lightnesses[i - 1];
    if (delta < MIN_L_DELTA) {
      const deficit = MIN_L_DELTA - delta;
      // Try to push lighter stop up first, then pull darker stop down.
      const pushUp = Math.min(deficit, 97 - lightnesses[i]);
      lightnesses[i] += pushUp;
      const remaining = deficit - pushUp;
      if (remaining > 0) {
        lightnesses[i - 1] = Math.max(2, lightnesses[i - 1] - remaining);
      }
    }
  }

  return lightnesses;
}

// ─── Saturation distribution ──────────────────────────────────────────────────

/**
 * Build a `count`-length array of saturations.
 * Dark and light stops have reduced saturation; mid stops are fully saturated.
 *
 * @internal
 */
function buildSaturations(
  count: number,
  baseSat: number,
  lightnesses: number[],
): number[] {
  return lightnesses.map((l) => {
    if (l < 20) {
      // Near-black: reduce saturation to keep it from looking garish.
      return Math.min(baseSat * 0.40, 50);
    } else if (l > 80) {
      // Near-white: reduce saturation to avoid over-tinting highlights.
      return Math.min(baseSat * 0.35, 40);
    } else {
      // Mid-tones: full saturation drives the accent character.
      return baseSat;
    }
  });
}

// ─── Hue distance enforcement ─────────────────────────────────────────────────

/**
 * Clamp the hue distance between adjacent non-monochromatic stops to ≥ MIN_H_DELTA.
 * If two adjacent hues are too close on the colour wheel, nudge the second one.
 *
 * @internal
 */
function enforceHueSpacing(hues: number[], strategy: HarmonyStrategy): number[] {
  if (strategy === 'monochromatic') return hues; // all same hue — skip

  const result = [...hues];
  for (let i = 1; i < result.length; i++) {
    const prev = ((result[i - 1] % 360) + 360) % 360;
    const curr = ((result[i]     % 360) + 360) % 360;
    // Angular distance on the colour wheel (shortest arc).
    let diff = curr - prev;
    if (diff > 180)  diff -= 360;
    if (diff < -180) diff += 360;
    if (Math.abs(diff) < MIN_H_DELTA) {
      // Nudge current hue away from previous by MIN_H_DELTA in the same direction.
      const sign = diff >= 0 ? 1 : -1;
      result[i] = prev + sign * MIN_H_DELTA;
    }
  }
  return result;
}

// ─── Harmony strategy selector ────────────────────────────────────────────────

const HARMONY_STRATEGIES: readonly HarmonyStrategy[] = [
  'monochromatic',
  'analogous',
  'analogous',           // weight analogous 2× (most organic-looking for fluid sims)
  'split-complementary',
  'triadic',
  'complementary',
] as const;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Generate a deterministic 3–5 stop color palette from a raw 32-bit sector seed.
 *
 * All derived values (hue, saturation, lightness, harmony strategy, stop count)
 * use orthogonal sub-seed streams to avoid inter-parameter correlation.
 *
 * @param seed  32-bit unsigned integer from `sectorSeed(col, row)`.
 * @returns     Fully populated `SectorPalette` ready for rendering.
 *
 * @example
 * import { sectorSeed } from '@/lib/sectorSeed';
 * import { sectorPalette } from '@/lib/sectorPalette';
 *
 * const palette = sectorPalette(sectorSeed(3, 1));
 * const bgColor = palette.background.hex;  // e.g. "#0a0512"
 * const accent  = palette.accent.css;      // e.g. "hsl(280, 82%, 58%)"
 */
export function sectorPalette(seed: number): SectorPalette {
  // ── Derive orthogonal sub-seeds ──────────────────────────────────────────
  //
  // Each sub-seed is derived from the base seed + a fixed sub-index via Wang
  // finalisation. This ensures independent randomness for hue, saturation,
  // stop-count, and harmony strategy — varying hue doesn't accidentally shift
  // the stop count or saturation base.

  const hueRng    = new SectorRng(subSeed(seed, 'PALETTE_HUE'));
  const satRng    = new SectorRng(subSeed(seed, 'PALETTE_SATURATION'));
  // Dedicated sub-seeds for stop count + harmony, and lightness jitter.
  const layoutRng = new SectorRng(subSeed(seed, 'PALETTE_SCHEME'));
  const lightRng  = new SectorRng(subSeed(seed, 'PALETTE_LIGHTNESS'));

  // ── Stop count: 3, 4, or 5 ───────────────────────────────────────────────
  const count = layoutRng.intRange(3, 5);

  // ── Anchor hue ───────────────────────────────────────────────────────────
  const anchorHue = hueRng.range(0, 360);

  // ── Harmony strategy ─────────────────────────────────────────────────────
  const harmony = layoutRng.pick(HARMONY_STRATEGIES);

  // ── Build hues (using satRng for drift randomness in analogous/split) ────
  const rawHues    = buildHues(anchorHue, count, harmony, satRng);
  const spacedHues = enforceHueSpacing(rawHues, harmony);

  // ── Base saturation ───────────────────────────────────────────────────────
  // Higher base saturation → more vivid palette.  Range tuned for fluid sim
  // aesthetics: wide enough for variation, floored at 60 for vividness.
  const baseSat = satRng.range(62, 98);

  // ── Lightness distribution ────────────────────────────────────────────────
  const lightnesses   = buildLightnesses(count, lightRng);
  const saturations   = buildSaturations(count, baseSat, lightnesses);

  // ── Assemble stops ────────────────────────────────────────────────────────
  const stops: PaletteColor[] = Array.from({ length: count }, (_, i) =>
    makePaletteColor(spacedHues[i], saturations[i], lightnesses[i]),
  );

  // ── Accent: penultimate stop on 4–5 palettes; stop[1] on 3-stop ──────────
  const accentIdx = count >= 4 ? count - 2 : 1;
  const accent     = stops[accentIdx];
  const background = stops[0];

  return {
    seed,
    count,
    stops,
    anchorHue,
    harmony,
    accent,
    background,
  };
}

/**
 * Convenience wrapper — generate a palette directly from sector grid coordinates.
 *
 * Coordinates are wrapped modulo the grid size (same as `sectorSeed`), so
 * negative or out-of-range values resolve correctly.
 *
 * @param col  Sector column (may be negative or ≥ GRID_COLS).
 * @param row  Sector row   (may be negative or ≥ GRID_ROWS).
 *
 * @example
 * const palette = sectorPaletteFromCoords(0, 2); // 'about' sector
 * const palette = sectorPaletteFromCoords(2, 2); // home sector
 */
export function sectorPaletteFromCoords(col: number, row: number): SectorPalette {
  return sectorPalette(sectorSeed(col, row));
}

// ─── CSS gradient helpers ─────────────────────────────────────────────────────

/**
 * Build a CSS `linear-gradient()` string from all palette stops.
 * Stops are evenly distributed from 0% to 100%.
 *
 * @param palette   Source palette.
 * @param direction CSS gradient direction (default `"to right"`).
 *
 * @example
 * const grad = paletteToCssGradient(sectorPaletteFromCoords(3, 1));
 * // → "linear-gradient(to right, #0a0512 0%, #3d0a5e 33%, ...)"
 */
export function paletteToCssGradient(
  palette: SectorPalette,
  direction = 'to right',
): string {
  const stops = palette.stops
    .map((c, i) => {
      const pct = Math.round((i / (palette.count - 1)) * 100);
      return `${c.hex} ${pct}%`;
    })
    .join(', ');
  return `linear-gradient(${direction}, ${stops})`;
}

/**
 * Extract raw [R, G, B] stop data suitable for uploading to a WebGL 1-D
 * gradient texture (one texel per stop, interleaved RGB bytes).
 *
 * @param palette  Source palette.
 * @returns        `Uint8Array` of length `palette.count * 3`.
 *
 * @example
 * const texData = paletteToTexData(palette);
 * gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, palette.count, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, texData);
 */
export function paletteToTexData(palette: SectorPalette): Uint8Array {
  const data = new Uint8Array(palette.count * 3);
  palette.stops.forEach((c, i) => {
    data[i * 3]     = Math.round(c.r * 255);
    data[i * 3 + 1] = Math.round(c.g * 255);
    data[i * 3 + 2] = Math.round(c.b * 255);
  });
  return data;
}
