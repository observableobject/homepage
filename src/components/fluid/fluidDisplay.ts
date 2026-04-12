/**
 * fluidDisplay.ts — Palette-based display renderer for the Navier-Stokes simulation
 *
 * Reads the dye texture (RGB tracer field advected by the fluid) and maps it
 * through one of three color palettes to produce the final screen image.
 *
 * The dye RGB channels are used directly as a "raw color" that gets enriched,
 * darkened, and saturated by the palette transform. Rather than indexing a
 * palette by a single scalar (as in Gray-Scott), here we:
 *   1. Compute luminance of the raw dye
 *   2. Compute saturation/hue-shift using the palette's color matrix
 *   3. Blend based on luminance level through palette gradient stops
 *
 * ─── Palettes ────────────────────────────────────────────────────────────────
 *
 *   Palette 0 — "Jupiter"
 *     Deep amber, terracotta, burnt sienna, cream, ochre.
 *     Replicates NASA Cassini spacecraft imagery of Jupiter's cloud bands.
 *     Dark = deep space / storm shadow, Light = sunlit cloud tops.
 *
 *   Palette 1 — "Lava"
 *     Black, deep crimson, molten orange, bright yellow-orange, white-orange.
 *     Replicates aerial lava flow thermography + lava lamp fluid dynamics.
 *     Dark = cooled crust, Light = exposed molten rock.
 *
 *   Palette 2 — "Abyss"
 *     Absolute black → midnight navy → electric teal → cyan-white bloom.
 *     Replicates deep-sea bioluminescence + Earth cloud systems from orbit.
 *     Dark = void, Light = bioluminescent organisms / sunlit cloud tops.
 *
 * ─── Approach ────────────────────────────────────────────────────────────────
 *
 * Dye RGB is converted to luminance, then the palette function maps luminance
 * to a color gradient. The palette color is further tinted by the raw hue of
 * the dye, giving organic color variation even within a single band.
 *
 * Smooth animated palette cross-fade (u_paletteBlend, u_palettePrev) works
 * identically to the Gray-Scott display shader — JS-side eased interpolator
 * drives the transition.
 */

import { SolverQuad } from "./fluidSolver";

// ─── Vertex Shader ────────────────────────────────────────────────────────────

const VERT_SRC = /* glsl */ `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// ─── Display Fragment Shader ──────────────────────────────────────────────────

const DISPLAY_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_dye;
uniform int u_palette;
uniform int u_palettePrev;
uniform float u_paletteBlend;

// ── Palette 0: Jupiter ───────────────────────────────────────────────────────
// Warm ochre-terracotta-cream gradient based on Cassini imagery of Jupiter.
// Shadow depths: deep reddish-brown / amber shadows between cloud bands.
// Cloud tops: warm cream-white, almost overexposed at peaks.
// The mid-tones (terracotta / sienna) are the richest visual zone.
vec3 palette_jupiter(float t, vec3 rawDye) {
  // Tint influence from raw dye hue (10-20% mix for organic variation)
  float dyeLuminance = dot(rawDye, vec3(0.299, 0.587, 0.114));

  vec3 col;
  if (t < 0.18) {
    // Deep shadow — void between storm bands
    float s = t / 0.18;
    col = mix(
      vec3(0.04, 0.025, 0.01),   // near-black with warm brown cast
      vec3(0.14, 0.07, 0.02),    // dark reddish-brown
      s * s
    );
  } else if (t < 0.42) {
    // Lower mid — deep terracotta / Jovian belt color
    float s = (t - 0.18) / 0.24;
    col = mix(
      vec3(0.14, 0.07, 0.02),    // dark reddish-brown
      vec3(0.62, 0.30, 0.08),    // terracotta / burnt sienna
      s
    );
  } else if (t < 0.68) {
    // Upper mid — amber / ochre zone (Jovian zones, lighter belts)
    float s = (t - 0.42) / 0.26;
    col = mix(
      vec3(0.62, 0.30, 0.08),    // terracotta
      vec3(0.88, 0.68, 0.28),    // warm ochre / amber
      s
    );
  } else if (t < 0.88) {
    // Bright — cream / pale cloud tops
    float s = (t - 0.68) / 0.20;
    col = mix(
      vec3(0.88, 0.68, 0.28),    // ochre
      vec3(0.96, 0.90, 0.72),    // warm cream
      s * s
    );
  } else {
    // Overexposed peak — sunlit cloud towers, GRS eye
    float s = (t - 0.88) / 0.12;
    col = mix(
      vec3(0.96, 0.90, 0.72),    // warm cream
      vec3(1.00, 0.97, 0.88),    // near-white with warm tint
      s * s
    );
  }

  // Subtle hue tinting from raw dye (keeps the dye's original color variation)
  col = mix(col, col * (rawDye + 0.5), 0.12);
  return clamp(col, 0.0, 1.0);
}

// ── Palette 1: Lava ──────────────────────────────────────────────────────────
// Black → deep crimson → molten orange → white-orange overexposure.
// Lava lamp / volcanic lava flow thermography.
// Dark regions: cooled crust (pure black, no light)
// Bright regions: fresh exposed magma / white-hot lava
vec3 palette_lava(float t, vec3 rawDye) {
  vec3 col;
  if (t < 0.22) {
    // Black crust — no thermal emission visible
    float s = t / 0.22;
    col = mix(
      vec3(0.00, 0.00, 0.00),    // absolute black
      vec3(0.12, 0.02, 0.01),    // deep dark crimson (barely glowing)
      s * s * s
    );
  } else if (t < 0.48) {
    // Glowing — deep red / dark crimson (hot rock, lava lamp blob core)
    float s = (t - 0.22) / 0.26;
    col = mix(
      vec3(0.12, 0.02, 0.01),    // deep crimson
      vec3(0.70, 0.10, 0.00),    // rich red (incandescent steel, lava)
      s
    );
  } else if (t < 0.70) {
    // Molten — orange-red (fresh lava, lava lamp peak)
    float s = (t - 0.48) / 0.22;
    col = mix(
      vec3(0.70, 0.10, 0.00),    // deep red
      vec3(0.95, 0.42, 0.02),    // molten orange
      s
    );
  } else if (t < 0.88) {
    // Bright molten — yellow-orange (intense heat, lava lamp center)
    float s = (t - 0.70) / 0.18;
    col = mix(
      vec3(0.95, 0.42, 0.02),    // molten orange
      vec3(1.00, 0.82, 0.20),    // bright yellow-orange
      s
    );
  } else {
    // White-hot core overexposure
    float s = (t - 0.88) / 0.12;
    col = mix(
      vec3(1.00, 0.82, 0.20),    // yellow-orange
      vec3(1.00, 0.97, 0.80),    // near-white (white-hot)
      s * s
    );
  }

  // Subtle red tinting from dye variation
  col = mix(col, col * vec3(rawDye.r * 0.4 + 0.8, 1.0, rawDye.b * 0.3 + 0.4), 0.08);
  return clamp(col, 0.0, 1.0);
}

// ── Palette 2: Abyss ────────────────────────────────────────────────────────
// Absolute black → midnight → deep electric teal → cyan-white bloom.
// Deep-sea bioluminescence / Earth cloud systems from orbit.
// Organisms pulse neon teal from total darkness — each pattern = a creature.
vec3 palette_abyss(float t, vec3 rawDye) {
  vec3 col;
  if (t < 0.16) {
    // Absolute void — no photon has ever reached here
    float s = t / 0.16;
    col = mix(
      vec3(0.000, 0.000, 0.000),   // perfect black
      vec3(0.002, 0.006, 0.018),   // midnight (barely perceptible)
      s * s * s
    );
  } else if (t < 0.44) {
    // Ignition — cold electric blue-green suffuses water column
    float s = (t - 0.16) / 0.28;
    col = mix(
      vec3(0.002, 0.006, 0.018),   // midnight
      vec3(0.005, 0.240, 0.400),   // deep electric teal
      s * s
    );
  } else if (t < 0.74) {
    // Full bioluminescent bloom
    float s = (t - 0.44) / 0.30;
    col = mix(
      vec3(0.005, 0.240, 0.400),   // deep electric teal
      vec3(0.050, 0.780, 0.880),   // vivid cyan
      s
    );
  } else {
    // Core overexposure — cyan-white searing bloom
    float s = (t - 0.74) / 0.26;
    col = mix(
      vec3(0.050, 0.780, 0.880),   // vivid cyan
      vec3(0.820, 0.970, 1.000),   // white-blue searing bloom
      s * s
    );
  }

  // Add subtle dye hue tint for color variation within the palette
  col = mix(col, col * (vec3(0.5) + rawDye * 0.5), 0.15);
  return clamp(col, 0.0, 1.0);
}

// ── Palette dispatch ─────────────────────────────────────────────────────────
vec3 applyPalette(int idx, float t, vec3 rawDye) {
  if (idx == 0) return palette_jupiter(t, rawDye);
  if (idx == 1) return palette_lava(t, rawDye);
  return palette_abyss(t, rawDye);
}

void main() {
  vec4 dyeSample = texture(u_dye, v_uv);
  vec3 rawDye = dyeSample.rgb;

  // Compute luminance for palette lookup
  float lum = dot(rawDye, vec3(0.299, 0.587, 0.114));

  // Enhance contrast: push darks darker, brights brighter
  // S-curve: lum^1.4 for shadows, preserves midtones
  float t = clamp(pow(lum, 0.8) * 1.1, 0.0, 1.0);

  // Sample palette (with cross-fade)
  vec3 colorFrom = applyPalette(u_palettePrev, t, rawDye);
  vec3 colorTo   = applyPalette(u_palette,     t, rawDye);
  vec3 color = mix(colorFrom, colorTo, u_paletteBlend);

  // Gamma correction (linear → sRGB)
  color = pow(max(color, vec3(0.0)), vec3(0.4545));

  fragColor = vec4(color, 1.0);
}`;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface FluidDisplayProgram {
  program: WebGLProgram;
  aPos: number;
  uDye: WebGLUniformLocation;
  uPalette: WebGLUniformLocation;
  uPalettePrev: WebGLUniformLocation;
  uPaletteBlend: WebGLUniformLocation;
}

export type PaletteIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const PALETTE_COUNT = 7 as const;

/**
 * Default palette loaded on page init.
 * 0 = Jupiter, 1 = Lava, 2 = Abyss, 3 = Aurora, 4 = Ember, 5 = Abyss2, 6 = Rainbow
 */
export const DEFAULT_PALETTE_INDEX: PaletteIndex = 0;

/** Palette names for display / debugging */
export const PALETTE_NAMES: Record<PaletteIndex, string> = {
  0: "Jupiter",
  1: "Lava",
  2: "Abyss",
  3: "Aurora",
  4: "Ember",
  5: "Abyss",
  6: "Rainbow",
};

// ─── WebGL Helpers ────────────────────────────────────────────────────────────

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error("[FluidDisplay] createShader failed");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`[FluidDisplay] Shader compile error:\n${log}`);
  }
  return s;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vert: WebGLShader,
  frag: WebGLShader
): WebGLProgram {
  const prog = gl.createProgram();
  if (!prog) throw new Error("[FluidDisplay] createProgram failed");
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`[FluidDisplay] Program link error:\n${log}`);
  }
  return prog;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Compiles and links the fluid display shader program.
 * Returns null on failure.
 */
export function createFluidDisplayProgram(
  gl: WebGL2RenderingContext
): FluidDisplayProgram | null {
  try {
    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, DISPLAY_FRAG);
    const prog = linkProgram(gl, vert, frag);
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    const uDye = gl.getUniformLocation(prog, "u_dye");
    const uPalette = gl.getUniformLocation(prog, "u_palette");
    const uPalettePrev = gl.getUniformLocation(prog, "u_palettePrev");
    const uPaletteBlend = gl.getUniformLocation(prog, "u_paletteBlend");

    if (!uDye || !uPalette || !uPalettePrev || !uPaletteBlend) {
      throw new Error("[FluidDisplay] Required uniforms not found");
    }

    return {
      program: prog,
      aPos: gl.getAttribLocation(prog, "a_pos"),
      uDye,
      uPalette,
      uPalettePrev,
      uPaletteBlend,
    };
  } catch (e) {
    console.error("[FluidDisplay] Failed to create display program:", e);
    return null;
  }
}

/**
 * Renders the current dye texture with the active palette.
 *
 * By default renders directly to the screen (null framebuffer). Pass
 * `targetFbo` to redirect output into an offscreen render target — the
 * caller is responsible for binding the target FBO's texture for any
 * subsequent post-process composite pass.
 *
 * @param gl           - Active WebGL2 context
 * @param dp           - Compiled display program
 * @param quad         - Full-screen quad (shared with solver)
 * @param dyeTexture   - RGBA32F dye texture from fluid state
 * @param paletteIdx   - Target palette (TO state)
 * @param canvasW      - Canvas width in physical pixels
 * @param canvasH      - Canvas height in physical pixels
 * @param prevPalette  - Previous palette (FROM state, for cross-fade)
 * @param blendT       - Blend progress [0=prev, 1=current]
 * @param targetFbo    - Optional offscreen framebuffer; null renders to screen
 */
export function renderFluidDisplay(
  gl: WebGL2RenderingContext,
  dp: FluidDisplayProgram,
  quad: SolverQuad,
  dyeTexture: WebGLTexture,
  paletteIdx: PaletteIndex,
  canvasW: number,
  canvasH: number,
  prevPalette: PaletteIndex = paletteIdx,
  blendT = 1.0,
  targetFbo: WebGLFramebuffer | null = null
): void {
  // Bind the target framebuffer — null writes to the screen canvas,
  // a non-null FBO redirects to an offscreen render target (post-process pass 1).
  gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
  gl.viewport(0, 0, canvasW, canvasH);

  gl.useProgram(dp.program);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, dyeTexture);
  gl.uniform1i(dp.uDye, 0);

  gl.uniform1i(dp.uPalette, paletteIdx);
  gl.uniform1i(dp.uPalettePrev, prevPalette);
  gl.uniform1f(dp.uPaletteBlend, blendT);

  gl.bindVertexArray(quad.vao);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.bindVertexArray(null);
}

/** Destroys the display program GPU resources. */
export function destroyFluidDisplayProgram(
  gl: WebGL2RenderingContext,
  dp: FluidDisplayProgram
): void {
  gl.deleteProgram(dp.program);
}
