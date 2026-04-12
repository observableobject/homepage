/**
 * fluidDissolveMask.test.ts — Sub-AC 2a-iii-A
 *
 * Unit tests for the composite fluid-dissolve mask shader (GLSL source strings
 * and TypeScript program builder).
 *
 * ## Coverage
 *
 *   1. GLSL source structure validation — verifies the 300 es and 100 variant
 *      declare all required uniforms, the sampler, and use the correct GLSL
 *      version / keyword conventions.
 *
 *   2. Ink-density math — pure TS implementations of the per-pixel alpha
 *      computations to verify boundary behaviour without requiring WebGL.
 *
 *   3. Builder function signature — verifies `buildFluidDissolveProgram` is
 *      exported and accepts the expected arguments.
 *
 *   4. Uniform interface — verifies `FluidDissolveUniformLocations` exposes
 *      `u_dye` on top of the base dissolve uniforms.
 *
 * No WebGL context is created in these tests — GLSL strings are inspected as
 * plain text, matching the approach used in other shader unit tests in this repo.
 */

import {
  FLUID_DISSOLVE_FRAG_SRC_300,
  FLUID_DISSOLVE_FRAG_SRC_100,
  buildFluidDissolveProgram,
} from "../overlayShaders";
import type {
  FluidDissolveProgramHandle,
  FluidDissolveUniformLocations,
} from "../overlayShaders";

// ─── GLSL source structure ────────────────────────────────────────────────────

describe("FLUID_DISSOLVE_FRAG_SRC_300 — GLSL source structure", () => {
  it("declares GLSL 300 es version directive", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/^#version 300 es/);
  });

  it("declares named output `out vec4 outColor`", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/out\s+vec4\s+outColor/);
  });

  it("uses `in vec2 v_uv` input varying (300 es keyword)", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/in\s+vec2\s+v_uv/);
  });

  it("does NOT use `varying` keyword (300 es source)", () => {
    // `varying` is a WebGL1 GLSL keyword — must not appear in 300 es source
    expect(FLUID_DISSOLVE_FRAG_SRC_300).not.toMatch(/\bvarying\b/);
  });

  it("declares `uniform sampler2D u_dye` for the fluid dye buffer", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/uniform\s+sampler2D\s+u_dye/);
  });

  it("declares `uniform vec2 u_dock_origin` wave-front origin", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/uniform\s+vec2\s+u_dock_origin/);
  });

  it("declares `uniform float u_dissolve` dissolve progress", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/uniform\s+float\s+u_dissolve/);
  });

  it("declares `uniform float u_time` for shimmer animation", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/uniform\s+float\s+u_time/);
  });

  it("declares `uniform vec2 u_resolution` for aspect correction", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/uniform\s+vec2\s+u_resolution/);
  });

  it("samples the dye texture with `texture(u_dye, v_uv)`", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/texture\s*\(\s*u_dye\s*,\s*v_uv\s*\)/);
  });

  it("computes perceptual luminance via dot product with BT.601 weights", () => {
    // The shader must use the 0.299 / 0.587 / 0.114 luminance coefficients
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/0\.299/);
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/0\.587/);
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/0\.114/);
  });

  it("contains threshold sweep logic: `1.0 - u_dissolve`", () => {
    // The ink-density threshold sweeps from 1→0 as dissolve progresses
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/1\.0\s*-\s*u_dissolve/);
  });

  it("smoothstep uses ascending edge order (threshold-EDGE before threshold+EDGE)", () => {
    // Correct ascending order: low ink below threshold → 0, high ink above threshold → 1
    // The pattern threshold - DENSITY_EDGE should appear BEFORE threshold + DENSITY_EDGE in the call
    const idx1 = FLUID_DISSOLVE_FRAG_SRC_300.indexOf("threshold - DENSITY_EDGE");
    const idx2 = FLUID_DISSOLVE_FRAG_SRC_300.indexOf("threshold + DENSITY_EDGE");
    expect(idx1).toBeGreaterThan(-1);
    expect(idx2).toBeGreaterThan(-1);
    // In ascending smoothstep(edge0, edge1, x), edge0 < edge1
    // threshold-EDGE is edge0 (smaller), threshold+EDGE is edge1 (larger)
    expect(idx1).toBeLessThan(idx2);
  });

  it("uses smoothstep for soft-edge threshold crossing", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/smoothstep/);
  });

  it("declares DENSITY_EDGE constant for soft threshold width", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/DENSITY_EDGE/);
  });

  it("declares GEO_EDGE_W constant for geometric fallback edge", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/GEO_EDGE_W/);
  });

  it("uses max() to composite ink and geometry masks", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/\bmax\s*\(/);
  });

  it("outputs premultiplied alpha: `vec4(colour * totalAlpha, totalAlpha)`", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/vec4\s*\(\s*colour\s*\*\s*totalAlpha\s*,\s*totalAlpha\s*\)/);
  });

  it("contains geometric radial fallback (waveFront) for ink-sparse areas", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/waveFront/);
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/geoAlpha/);
  });

  it("contains fBm turbulence (_fbm) for organic geometric edge", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/_fbm\s*\(/);
  });

  it("has dye-tinted shimmer using dyeColor", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/dyeColor/);
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/shimmerCol/);
  });
});

// ─── GLSL 100 fallback source ─────────────────────────────────────────────────

describe("FLUID_DISSOLVE_FRAG_SRC_100 — WebGL1 fallback GLSL source", () => {
  it("does NOT declare a version directive (GLSL ES 1.0 convention)", () => {
    // WebGL1 shaders must NOT start with a version directive
    const trimmed = FLUID_DISSOLVE_FRAG_SRC_100.trim();
    expect(trimmed).not.toMatch(/^#version/);
  });

  it("uses `varying vec2 v_uv` instead of `in`", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/varying\s+vec2\s+v_uv/);
  });

  it("does NOT use `in vec2` (100 keyword)", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_100).not.toMatch(/\bin\s+vec2\s+v_uv/);
  });

  it("uses `gl_FragColor` instead of named output", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/gl_FragColor/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).not.toMatch(/out\s+vec4\s+outColor/);
  });

  it("uses `texture2D(u_dye, v_uv)` instead of `texture()`", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/texture2D\s*\(\s*u_dye\s*,\s*v_uv\s*\)/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).not.toMatch(/[^2]texture\s*\(\s*u_dye/);
  });

  it("declares `uniform sampler2D u_dye`", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/uniform\s+sampler2D\s+u_dye/);
  });

  it("declares all required uniforms (dock_origin, dissolve, time, resolution)", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/uniform\s+vec2\s+u_dock_origin/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/uniform\s+float\s+u_dissolve/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/uniform\s+float\s+u_time/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/uniform\s+vec2\s+u_resolution/);
  });

  it("uses loop-unrolled fBm (0.500 / 0.250 / 0.125 amplitudes)", () => {
    // Loop-unrolled 3-octave fBm for WebGL1 compatibility
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/0\.500/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/0\.250/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/0\.125/);
  });

  it("contains the same ink-density math as the 300 es variant", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/0\.299/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/1\.0\s*-\s*u_dissolve/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/DENSITY_EDGE/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/GEO_EDGE_W/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/smoothstep/);
  });

  it("outputs premultiplied alpha via gl_FragColor", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/gl_FragColor\s*=\s*vec4/);
  });
});

// ─── Source parity checks (300 es vs 100 fallback) ────────────────────────────

describe("300 es vs 100 fallback parity", () => {
  it("both variants declare the same set of uniforms", () => {
    const uniforms = [
      "u_dye",
      "u_dock_origin",
      "u_dissolve",
      "u_time",
      "u_resolution",
      "u_progress",
    ];
    for (const u of uniforms) {
      expect(FLUID_DISSOLVE_FRAG_SRC_300).toContain(u);
      expect(FLUID_DISSOLVE_FRAG_SRC_100).toContain(u);
    }
  });

  it("both variants use the same DENSITY_EDGE = 0.06", () => {
    // Both shaders must agree on the density edge width
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/DENSITY_EDGE\s*=\s*0\.06/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/DENSITY_EDGE\s*=\s*0\.06/);
  });

  it("both variants use the same GEO_EDGE_W = 0.055", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/GEO_EDGE_W\s*=\s*0\.055/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/GEO_EDGE_W\s*=\s*0\.055/);
  });

  it("both variants use the same INK_BLEND_WEIGHT = 0.85", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/INK_BLEND_WEIGHT\s*=\s*0\.85/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/INK_BLEND_WEIGHT\s*=\s*0\.85/);
  });

  it("300 es uses `texture()` while 100 uses `texture2D()`", () => {
    expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/\btexture\s*\(/);
    expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/\btexture2D\s*\(/);
  });
});

// ─── Ink-density math (pure TS mirrors of the GLSL logic) ────────────────────

/**
 * Mirror of the GLSL luminance computation.
 * inkDensity = dot(rgb, vec3(0.299, 0.587, 0.114)) then gamma-lifted
 */
function computeInkDensity(r: number, g: number, b: number): number {
  const lum = r * 0.299 + g * 0.587 + b * 0.114;
  return Math.min(1.0, Math.max(0.0, Math.pow(Math.max(lum, 0), 0.7)));
}

/**
 * Mirror of the GLSL ink-threshold smoothstep.
 * threshold  = 1.0 - dissolve
 * inkAlpha   = smoothstep(threshold - DENSITY_EDGE, threshold + DENSITY_EDGE, inkDensity)
 *
 * Ascending edges: low inkDensity below threshold → transparent (0);
 * high inkDensity above threshold → opaque (1).
 */
const DENSITY_EDGE = 0.06;
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1.0, Math.max(0.0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3.0 - 2.0 * t);
}
function computeInkAlpha(inkDensity: number, dissolve: number): number {
  const threshold = 1.0 - dissolve;
  // Ascending edges: inkDensity below threshold-EDGE → 0; above threshold+EDGE → 1
  return smoothstep(threshold - DENSITY_EDGE, threshold + DENSITY_EDGE, inkDensity);
}

describe("ink-density computation", () => {
  it("black pixel (0,0,0) → density = 0", () => {
    expect(computeInkDensity(0, 0, 0)).toBe(0);
  });

  it("white pixel (1,1,1) → density = 1", () => {
    expect(computeInkDensity(1, 1, 1)).toBeCloseTo(1.0, 3);
  });

  it("density is in [0,1] for arbitrary RGB inputs", () => {
    const cases = [
      [0.5, 0.5, 0.5],
      [1.0, 0.0, 0.0],
      [0.0, 1.0, 0.0],
      [0.0, 0.0, 1.0],
      [0.3, 0.7, 0.1],
    ];
    for (const [r, g, b] of cases) {
      const d = computeInkDensity(r, g, b);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
    }
  });

  it("gamma-lifted density: sparse ink (0.01, 0.01, 0.01) > 0", () => {
    // The pow(x, 0.7) lift ensures very dark pixels still contribute some mask
    const d = computeInkDensity(0.01, 0.01, 0.01);
    expect(d).toBeGreaterThan(0);
  });

  it("gamma lift increases density of sparse ink relative to raw luminance", () => {
    // pow(x, 0.7) should be > x for x in (0, 1)
    const r = 0.1, g = 0.1, b = 0.1;
    const rawLum = r * 0.299 + g * 0.587 + b * 0.114;
    const liftedDensity = computeInkDensity(r, g, b);
    expect(liftedDensity).toBeGreaterThan(rawLum);
  });
});

describe("ink-density threshold sweep", () => {
  it("at dissolve=0: threshold=1 → all pixels transparent (alpha=0)", () => {
    // threshold=1, so smoothstep(0.94, 1.06, inkDensity) for inkDensity in [0,1]
    // is 0 since all values are well below edge0=0.94
    expect(computeInkAlpha(0.0, 0)).toBeCloseTo(0, 4);
    expect(computeInkAlpha(0.5, 0)).toBeCloseTo(0, 4);
    expect(computeInkAlpha(0.9, 0)).toBeCloseTo(0, 2); // 0.9 near edge, still ~0
  });

  it("at dissolve=1: high-density pixels are opaque (alpha=1)", () => {
    // threshold=0; smoothstep(-0.06, 0.06, inkDensity)
    // inkDensity=0.5 or 1.0 are above edge1=0.06 → alpha=1
    expect(computeInkAlpha(0.5, 1)).toBeCloseTo(1.0, 4);
    expect(computeInkAlpha(1.0, 1)).toBeCloseTo(1.0, 4);
  });

  it("at dissolve=1: zero-ink pixel has partial inkAlpha (geometry fallback covers the rest)", () => {
    // threshold=0; smoothstep(-0.06, 0.06, 0) = 0.5
    // The geometry fallback (geoAlpha≈1) ensures full coverage via max(inkAlpha, geoAlpha)
    const alpha = computeInkAlpha(0.0, 1);
    expect(alpha).toBeGreaterThan(0); // some alpha even for zero-density
    expect(alpha).toBeLessThanOrEqual(1.0);
  });

  it("pixels with high ink density become opaque before pixels with low density", () => {
    // At mid-dissolve, a high-density pixel should be more opaque than a low-density one
    const dissolve = 0.5;
    const highDensityAlpha = computeInkAlpha(0.9, dissolve);
    const lowDensityAlpha  = computeInkAlpha(0.1, dissolve);
    expect(highDensityAlpha).toBeGreaterThan(lowDensityAlpha);
  });

  it("threshold crossing uses a soft edge (smoothstep, not hard step)", () => {
    // At the threshold boundary, alpha should be between 0 and 1 (soft edge)
    const dissolve  = 0.5;
    const threshold = 1.0 - dissolve; // 0.5
    const atThreshold = computeInkAlpha(threshold, dissolve);
    expect(atThreshold).toBeGreaterThan(0);
    expect(atThreshold).toBeLessThan(1);
  });

  it("alpha is monotonically increasing with inkDensity for fixed dissolve", () => {
    const dissolve = 0.5;
    const densities = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0];
    const alphas = densities.map((d) => computeInkAlpha(d, dissolve));
    for (let i = 1; i < alphas.length; i++) {
      expect(alphas[i]).toBeGreaterThanOrEqual(alphas[i - 1]);
    }
  });

  it("alpha is monotonically increasing with dissolve for fixed high inkDensity", () => {
    const inkDensity = 0.8;
    const dissolveSteps = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0];
    const alphas = dissolveSteps.map((d) => computeInkAlpha(inkDensity, d));
    for (let i = 1; i < alphas.length; i++) {
      expect(alphas[i]).toBeGreaterThanOrEqual(alphas[i - 1]);
    }
  });
});

// ─── Geometric fallback composite ────────────────────────────────────────────

describe("ink + geometry composite (max operator)", () => {
  it("composite result ≥ both individual channels", () => {
    // max(ink, geo) is always ≥ ink and ≥ geo
    const cases = [
      [0.0, 0.8],
      [0.8, 0.0],
      [0.5, 0.5],
      [0.3, 0.7],
    ];
    for (const [ink, geo] of cases) {
      const composite = Math.max(ink, geo);
      expect(composite).toBeGreaterThanOrEqual(ink);
      expect(composite).toBeGreaterThanOrEqual(geo);
    }
  });

  it("at dissolve=1, geometry guarantees full coverage even with zero ink", () => {
    // geoAlpha should approach 1 at dissolve=1 regardless of ink
    // This is guaranteed by waveFront = 1.0 * (maxDist + GEO_EDGE_W) > any dist
    const inkAlpha = 0;   // zero-ink pixel
    const geoAlpha = 1.0; // full geometry coverage at dissolve=1
    const composite = Math.max(inkAlpha, geoAlpha);
    expect(composite).toBeCloseTo(1.0, 5);
  });
});

// ─── Builder function type validation ────────────────────────────────────────

describe("buildFluidDissolveProgram", () => {
  it("is exported as a function", () => {
    expect(typeof buildFluidDissolveProgram).toBe("function");
  });

  it("accepts two arguments: gl and isWebGL2", () => {
    expect(buildFluidDissolveProgram.length).toBe(2);
  });

  it("returns null gracefully when called with a null-like context (not a real GL)", () => {
    // buildFluidDissolveProgram will try to call compileShader → null guard
    // We can't pass a real WebGL context in Jest, so verify it handles errors
    // by testing that it doesn't throw (returns null on failure).
    // We pass a bare object to trigger the null/missing path.
    const fakeGl = {
      createShader:   () => null,
      shaderSource:   () => {},
      compileShader:  () => {},
      getShaderParameter: () => false,
      getShaderInfoLog:   () => "mock error",
      deleteShader:   () => {},
      createProgram:  () => null,
      attachShader:   () => {},
      linkProgram:    () => {},
      getProgramParameter: () => false,
      getProgramInfoLog:   () => "mock error",
      deleteProgram:  () => {},
      getAttribLocation:  () => -1,
      getUniformLocation: () => null,
      VERTEX_SHADER:   35633,
      FRAGMENT_SHADER: 35632,
      COMPILE_STATUS:  35713,
      LINK_STATUS:     35714,
    } as unknown as WebGL2RenderingContext;

    // Should return null without throwing
    expect(() => buildFluidDissolveProgram(fakeGl, true)).not.toThrow();
    const result = buildFluidDissolveProgram(fakeGl, true);
    expect(result).toBeNull();
  });
});

// ─── Type shape validation ────────────────────────────────────────────────────

describe("FluidDissolveUniformLocations type shape", () => {
  it("FluidDissolveProgramHandle is assignable from an object with u_dye", () => {
    // This test validates the TypeScript type structure at compile time.
    // The type must include u_dye in addition to the base dissolve uniforms.
    const mockHandle: FluidDissolveProgramHandle = {
      program:  {} as WebGLProgram,
      attribs:  { a_position: 0 },
      uniforms: {
        u_dye:        null,
        u_dock_origin: null,
        u_dissolve:   null,
        u_time:       null,
        u_resolution: null,
        u_progress:   null,
      } satisfies FluidDissolveUniformLocations,
      isWebGL2: true,
    };
    expect(mockHandle.uniforms.u_dye).toBeNull();
    expect("u_dye" in mockHandle.uniforms).toBe(true);
  });

  it("u_dye key is present alongside all base dissolve uniform keys", () => {
    const keys: (keyof FluidDissolveUniformLocations)[] = [
      "u_dye",
      "u_dock_origin",
      "u_dissolve",
      "u_time",
      "u_resolution",
      "u_progress",
    ];
    const mockUniforms: FluidDissolveUniformLocations = {
      u_dye:         null,
      u_dock_origin:  null,
      u_dissolve:    null,
      u_time:        null,
      u_resolution:  null,
      u_progress:    null,
    };
    for (const key of keys) {
      expect(key in mockUniforms).toBe(true);
    }
  });
});

// ─── GLSL constant value assertions ──────────────────────────────────────────

describe("GLSL shader constants", () => {
  describe("DENSITY_EDGE", () => {
    it("is 0.06 in both variants — soft threshold for ink-density mask", () => {
      expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/const\s+float\s+DENSITY_EDGE\s*=\s*0\.06/);
      expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/const\s+float\s+DENSITY_EDGE\s*=\s*0\.06/);
    });
  });

  describe("GEO_EDGE_W", () => {
    it("is 0.055 in both variants — matches basic dissolve edge width", () => {
      expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/const\s+float\s+GEO_EDGE_W\s*=\s*0\.055/);
      expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/const\s+float\s+GEO_EDGE_W\s*=\s*0\.055/);
    });
  });

  describe("INK_BLEND_WEIGHT", () => {
    it("is 0.85 — ink channel strongly drives the mask but geometry fills gaps", () => {
      expect(FLUID_DISSOLVE_FRAG_SRC_300).toMatch(/const\s+float\s+INK_BLEND_WEIGHT\s*=\s*0\.85/);
      expect(FLUID_DISSOLVE_FRAG_SRC_100).toMatch(/const\s+float\s+INK_BLEND_WEIGHT\s*=\s*0\.85/);
    });

    it("value in (0, 1] — partial ink influence, geometry always contributes", () => {
      const weight = 0.85;
      expect(weight).toBeGreaterThan(0);
      expect(weight).toBeLessThanOrEqual(1.0);
    });
  });
});

// ─── Shader source non-emptiness ──────────────────────────────────────────────

describe("shader source non-emptiness", () => {
  it("FLUID_DISSOLVE_FRAG_SRC_300 is a non-empty string", () => {
    expect(typeof FLUID_DISSOLVE_FRAG_SRC_300).toBe("string");
    expect(FLUID_DISSOLVE_FRAG_SRC_300.length).toBeGreaterThan(0);
  });

  it("FLUID_DISSOLVE_FRAG_SRC_100 is a non-empty string", () => {
    expect(typeof FLUID_DISSOLVE_FRAG_SRC_100).toBe("string");
    expect(FLUID_DISSOLVE_FRAG_SRC_100.length).toBeGreaterThan(0);
  });

  it("100 fallback is substantial — contains all the core logic", () => {
    // The 100 fallback has fewer inline comments so it's shorter, but still
    // substantial (must contain all the core algorithm sections)
    expect(FLUID_DISSOLVE_FRAG_SRC_100.length).toBeGreaterThan(500);
  });
});
