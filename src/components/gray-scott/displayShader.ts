/**
 * displayShader.ts — Palette-Based Display Renderer for Gray-Scott Simulation
 *
 * Reads the simulation state texture (R=U, G=V) and maps the V concentration
 * through one of three distinct color palettes to produce the final screen image.
 *
 * Each palette targets a distinct aesthetic and evokes a different biological
 * / physical phenomenon. The V concentration (chemical catalyst) carries all
 * the pattern information — U is redundant for display purposes.
 *
 * Palette 0: "Geidi Prime"    — grayscale infrared, Dune industrial dark
 * Palette 1: "Faded Acid"     — muted desaturated psychedelic
 * Palette 2: "Abyssal"        — bioluminescent deep sea, absolute dark → electric cyan-white
 *
 * The shader scales V by a contrast multiplier to concentrate the color
 * gradient in the active pattern region (most V values in simulation are
 * near 0 or in [0, 0.35]). This prevents washed-out colors.
 */

import { SimQuad } from "./simShader";

// ─── Display Fragment Shader ──────────────────────────────────────────────────

const DISPLAY_FRAG_SRC = `#version 300 es
precision highp float;

uniform sampler2D u_state;
uniform int u_palette;

in vec2 v_uv;
out vec4 fragColor;

// ── Palette 0: Geidi Prime ───────────────────────────────────────────────────
// Dune / Geidi Prime — Harkonnen machine world shot through infrared film.
// Patterns emerge as heat signatures burning out of absolute industrial darkness.
// Infrared photography: foliage blazes white, shadows collapse to void black,
// all warmth stripped out except the faint thermal cast of metal and energy.
// Colors: void black → deep charcoal → carbon steel → infrared-white bloom
//
// The slight warm cast in gray values (R > B by small margin) replicates the
// warm silver-grain tint of orthochromatic infrared film — biological, cold,
// machine-like, without a drop of actual color.
vec3 palette_geidi(float t) {
  if (t < 0.20) {
    // Void — near-total darkness between active pattern structures.
    // Industrial machine world at rest: nothing, no light, no life.
    float s = t / 0.20;
    return mix(
      vec3(0.000, 0.000, 0.000),   // absolute void black
      vec3(0.055, 0.050, 0.045),   // deep charcoal (faint warm undertone)
      s * s * s                     // cubic — void stays void as long as possible
    );
  } else if (t < 0.56) {
    // Charcoal through carbon steel — the industrial texture zone.
    // Pattern filaments and stripes visible as dark machinery on darker ground.
    float s = (t - 0.20) / 0.36;
    return mix(
      vec3(0.055, 0.050, 0.045),   // deep charcoal
      vec3(0.420, 0.400, 0.380),   // carbon steel (warm-gray, industrial)
      s * s                         // quadratic — controlled rise through grays
    );
  } else if (t < 0.83) {
    // Steel to infrared pale — pattern structures crystallize into light.
    // At the Geidi Prime arena: armored skin, polished obsidian, pale sky.
    float s = (t - 0.56) / 0.27;
    return mix(
      vec3(0.420, 0.400, 0.380),   // carbon steel
      vec3(0.840, 0.825, 0.800),   // pale infrared (almost-white, warm-gray)
      s
    );
  } else {
    // Infrared bloom — pattern cores sear into pure thermal white.
    // Chemical reaction peaks: heat signatures, energy discharge,
    // the Harkonnen ornithopter exhaust against a dead-white sky.
    float s = (t - 0.83) / 0.17;
    return mix(
      vec3(0.840, 0.825, 0.800),   // pale infrared
      vec3(1.000, 0.990, 0.972),   // searing infrared-white (slightly warm bloom)
      s * s                         // quadratic — core burns fast to white
    );
  }
}

// ── Palette 1: Faded Acid ────────────────────────────────────────────────────
// A 1970s black-light poster left in the sun — the psychedelic rainbow
// drained of its aggression. Muted olive, dusty chartreuse, faded mauve,
// bleached parchment. Acid-trip hues with saturation dialed to ~40%:
// clearly psychedelic in pattern, organic rather than garish.
//
// Colors: near-black void → dark moss → dusty chartreuse → muted mauve → pale parchment
//
// The gradient mirrors the classic psychedelic rainbow (green → yellow → red/violet)
// but every channel is desaturated by ~50-60% relative to pure hues. The result
// reads as biological — lichen, algal bloom, dried mushroom — rather than neon.
vec3 palette_faded_acid(float t) {
  if (t < 0.22) {
    // Void to dark moss — the deep substrate between pattern structures.
    // Near-black with a faint violet undertone (aged paper, oxidized copper).
    float s = t / 0.22;
    return mix(
      vec3(0.04, 0.04, 0.06),   // near-black with faint violet cast
      vec3(0.12, 0.17, 0.07),   // dark moss green
      s * s                      // quadratic — keeps darks very dark
    );
  } else if (t < 0.48) {
    // Moss to dusty chartreuse — the living growth zone.
    // Like dried lichen on stone or algae at low tide: yellow-green, faded.
    float s = (t - 0.22) / 0.26;
    return mix(
      vec3(0.12, 0.17, 0.07),   // dark moss
      vec3(0.46, 0.50, 0.21),   // dusty chartreuse (desaturated acid yellow-green)
      s
    );
  } else if (t < 0.76) {
    // Chartreuse to faded mauve — the pattern edge where chemistry transitions.
    // Like dried wildflowers: the yellow warms into rose, then cools into violet.
    float s = (t - 0.48) / 0.28;
    return mix(
      vec3(0.46, 0.50, 0.21),   // dusty chartreuse
      vec3(0.58, 0.36, 0.48),   // muted mauve / faded rose-violet
      s
    );
  } else {
    // Mauve to bleached parchment — the bright core of maximum V concentration.
    // Not white-hot — more like sun-bleached cotton or aged bone: warm, tired.
    float s = (t - 0.76) / 0.24;
    return mix(
      vec3(0.58, 0.36, 0.48),   // muted mauve
      vec3(0.88, 0.82, 0.70),   // pale wheat-parchment
      s * s                      // quadratic ease-in — hot core stays tight
    );
  }
}

// ── Palette 2: Abyssal ──────────────────────────────────────────────────────
// The Mariana Trench at midnight — absolute darkness broken only by the cold
// electric fire of bioluminescent organisms. Ctenophores pulsing neon teal,
// dinoflagellate sparks, anglerfish lures drifting through 11km of nothing.
// Chemistry as living light in the deep: reactions trace out creatures that
// have never seen the sun.
//
// Colors: void black → midnight navy → deep ocean teal → vivid electric cyan
//         → searing cyan-white overexposure at pattern cores
//
// The extreme contrast (near-zero darks vs. vivid cyan cores) makes individual
// reaction filaments read like discrete luminescent organisms rather than
// continuous gradients — every branch becomes a creature.
vec3 palette_abyssal(float t) {
  if (t < 0.18) {
    // Absolute abyss — no photon has ever reached here.
    // Void between organisms: pure, total, infinite black.
    float s = t / 0.18;
    return mix(
      vec3(0.000, 0.000, 0.000),   // absolute void
      vec3(0.003, 0.008, 0.022),   // midnight navy (barely perceptible)
      s * s * s                     // cubic — abyss holds as long as possible
    );
  } else if (t < 0.46) {
    // Bioluminescence ignites — cold electric blue-green suffuses water column.
    // The chemistry crosses threshold: organisms switch on like circuit boards.
    float s = (t - 0.18) / 0.28;
    return mix(
      vec3(0.003, 0.008, 0.022),   // midnight navy
      vec3(0.008, 0.280, 0.440),   // deep electric teal (bioluminescent onset)
      s * s                         // quadratic — rapid ignition once it starts
    );
  } else if (t < 0.76) {
    // Full bloom — reaction cores glow at full bioluminescent intensity.
    // Jellyfish mesoglea, ctenophore comb rows, squid photophores firing.
    float s = (t - 0.46) / 0.30;
    return mix(
      vec3(0.008, 0.280, 0.440),   // deep electric teal
      vec3(0.060, 0.800, 0.900),   // vivid cyan (bioluminescent peak)
      s
    );
  } else {
    // Core overexposure — pattern center burns to cyan-white,
    // like staring directly into a ctenophore's comb row under UV.
    float s = (t - 0.76) / 0.24;
    return mix(
      vec3(0.060, 0.800, 0.900),   // vivid cyan
      vec3(0.870, 0.975, 1.000),   // white-blue searing bloom
      s * s                         // quadratic — tight hot core
    );
  }
}

// ── Palette blend uniforms ───────────────────────────────────────────────────
// u_palette_prev: palette index being blended FROM (snapshot at P-key press)
// u_palette_blend: normalised blend progress [0=prev, 1=current]
// When u_palette_blend == 1.0 the prev palette has no visual contribution.
uniform int u_palette_prev;
uniform float u_palette_blend;

void main() {
  float v = texture(u_state, v_uv).g;

  // Remap V into display range — V rarely exceeds 0.35 in simulation,
  // so we scale up to fill the full color gradient range.
  // The 3.0× scale concentrates the gradient in biologically active zones.
  float t = clamp(v * 3.0, 0.0, 1.0);

  // ── Sample the FROM palette (snapshot at time of P-key press) ────────────
  vec3 colorFrom;
  if (u_palette_prev == 0) {
    colorFrom = palette_geidi(t);
  } else if (u_palette_prev == 1) {
    colorFrom = palette_faded_acid(t);
  } else {
    colorFrom = palette_abyssal(t);
  }

  // ── Sample the TO palette (new target after P-key press) ─────────────────
  vec3 colorTo;
  if (u_palette == 0) {
    colorTo = palette_geidi(t);
  } else if (u_palette == 1) {
    colorTo = palette_faded_acid(t);
  } else {
    colorTo = palette_abyssal(t);
  }

  // ── Blend between snapshot (from) and target (to) using timed progress ───
  // u_palette_blend is driven by the JS-side eased interpolator.
  // 0.0 = fully showing snapshot palette, 1.0 = fully showing target palette.
  vec3 color = mix(colorFrom, colorTo, u_palette_blend);

  // Apply subtle gamma correction (linear → sRGB approximation)
  // Most WebGL canvases are in sRGB space — this keeps colors perceptually accurate
  color = pow(max(color, vec3(0.0)), vec3(0.4545));

  fragColor = vec4(color, 1.0);
}`;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface DisplayProgram {
  program: WebGLProgram;
  aPos: number;
  uState: WebGLUniformLocation;
  /** Current (target) palette index uniform */
  uPalette: WebGLUniformLocation;
  /** Previous (snapshot) palette index — FROM state for cross-fade */
  uPalettePrev: WebGLUniformLocation;
  /** Blend progress [0=prev, 1=current] for palette cross-fade */
  uPaletteBlend: WebGLUniformLocation;
}

export type PaletteIndex = 0 | 1 | 2;
export const PALETTE_COUNT = 3 as const;

/**
 * Default palette index loaded on page initialization.
 *
 * Palette map:
 *   0 = "Geidi Prime"  — grayscale infrared, Dune industrial dark
 *   1 = "Faded Acid"   — muted desaturated psychedelic (default)
 *   2 = "Abyssal"      — bioluminescent deep-sea, electric cyan-white
 *
 * Change this single constant to alter which palette loads on first visit.
 */
export const DEFAULT_PALETTE_INDEX: PaletteIndex = 1;

// ─── WebGL Helpers ────────────────────────────────────────────────────────────

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("[DisplayShader] createShader failed");
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`[DisplayShader] Shader compile error:\n${info}`);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vert: WebGLShader,
  frag: WebGLShader
): WebGLProgram {
  const prog = gl.createProgram();
  if (!prog) throw new Error("[DisplayShader] createProgram failed");
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`[DisplayShader] Program link error:\n${info}`);
  }
  return prog;
}

// ─── Shared Vertex Shader Source ──────────────────────────────────────────────
// Same as sim shader vertex shader — kept here for self-contained display module.
const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Compiles and links the display (color palette) shader program.
 * Returns null on failure.
 */
export function createDisplayProgram(
  gl: WebGL2RenderingContext
): DisplayProgram | null {
  try {
    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, DISPLAY_FRAG_SRC);
    const program = linkProgram(gl, vert, frag);
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    const uState = gl.getUniformLocation(program, "u_state");
    const uPalette = gl.getUniformLocation(program, "u_palette");
    const uPalettePrev = gl.getUniformLocation(program, "u_palette_prev");
    const uPaletteBlend = gl.getUniformLocation(program, "u_palette_blend");
    if (!uState || !uPalette || !uPalettePrev || !uPaletteBlend) {
      throw new Error("[DisplayShader] Required uniforms not found");
    }

    return {
      program,
      aPos: gl.getAttribLocation(program, "a_pos"),
      uState,
      uPalette,
      uPalettePrev,
      uPaletteBlend,
    };
  } catch (e) {
    console.error("[DisplayShader] Failed to create display program:", e);
    return null;
  }
}

/**
 * Renders the current simulation state to the screen using the given palette,
 * optionally cross-fading from a previous palette snapshot.
 *
 * Binds null framebuffer (screen), sets viewport to full canvas,
 * draws a full-screen quad with palette color mapping.
 *
 * @param gl           - Active WebGL2 context
 * @param dp           - Compiled display program
 * @param quad         - Full-screen quad (shared with sim shader)
 * @param stateTexture - RGBA32F simulation state texture to display
 * @param paletteIdx   - Target palette index (0, 1, or 2) — the TO state
 * @param canvasWidth  - Canvas width in physical pixels
 * @param canvasHeight - Canvas height in physical pixels
 * @param prevPaletteIdx - Snapshot palette index captured at P-press (FROM state).
 *                         Defaults to paletteIdx (no blend; fully showing target).
 * @param paletteBlendT  - Blend progress [0=prev, 1=current]. Default 1 (no blend).
 */
export function renderDisplay(
  gl: WebGL2RenderingContext,
  dp: DisplayProgram,
  quad: SimQuad,
  stateTexture: WebGLTexture,
  paletteIdx: PaletteIndex,
  canvasWidth: number,
  canvasHeight: number,
  prevPaletteIdx: PaletteIndex = paletteIdx,
  paletteBlendT: number = 1.0,
): void {
  // Render to screen (null = default framebuffer)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvasWidth, canvasHeight);

  gl.useProgram(dp.program);

  // Bind simulation state to texture unit 0
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, stateTexture);
  gl.uniform1i(dp.uState, 0);

  // Set current (target) palette — the TO state
  gl.uniform1i(dp.uPalette, paletteIdx);

  // Set previous (snapshot) palette — the FROM state captured at P-press
  gl.uniform1i(dp.uPalettePrev, prevPaletteIdx);

  // Upload timed blend progress: 0 = fully showing snapshot, 1 = fully target
  gl.uniform1f(dp.uPaletteBlend, paletteBlendT);

  // Draw full-screen quad
  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);
}

/**
 * Destroys the display program (does not destroy the quad — shared resource).
 */
export function destroyDisplayProgram(
  gl: WebGL2RenderingContext,
  dp: DisplayProgram
): void {
  gl.deleteProgram(dp.program);
}
