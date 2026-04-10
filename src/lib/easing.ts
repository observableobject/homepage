/**
 * Pure easing and interpolation utilities.
 *
 * All functions accept t ∈ [0, 1] and return an interpolated scalar.
 * No simulation dependencies — safe to import anywhere.
 *
 * Naming follows the CSS / W3C easing spec conventions.
 */

// ---------------------------------------------------------------------------
// Linear interpolation
// ---------------------------------------------------------------------------

/**
 * Linear interpolation between a and b.
 * lerp(0, 1, t) === t
 */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Inverse lerp — given a value v in [a, b], returns t ∈ [0, 1].
 * Returns 0 when a === b to avoid division by zero.
 */
export function inverseLerp(a: number, b: number, v: number): number {
  const range = b - a;
  return range === 0 ? 0 : (v - a) / range;
}

/**
 * Clamps t to [0, 1] before lerping.
 */
export function lerpClamped(a: number, b: number, t: number): number {
  return lerp(a, b, clamp01(t));
}

// ---------------------------------------------------------------------------
// Scalar easing functions — each maps t ∈ [0, 1] → [0, 1]
// ---------------------------------------------------------------------------

/** Clamp helper — keeps t inside [0, 1]. */
export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/** Linear — no easing. */
export function linear(t: number): number {
  return t;
}

/** Quadratic ease-in — accelerates from zero. */
export function easeIn(t: number): number {
  return t * t;
}

/** Quadratic ease-out — decelerates to zero. */
export function easeOut(t: number): number {
  return t * (2 - t);
}

/** Quadratic ease-in-out — accelerates then decelerates. */
export function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}

// ---------------------------------------------------------------------------
// Higher-order easing (cubic, quart, quint)
// ---------------------------------------------------------------------------

/** Cubic ease-in. */
export function easeInCubic(t: number): number {
  return t * t * t;
}

/** Cubic ease-out. */
export function easeOutCubic(t: number): number {
  const u = t - 1;
  return u * u * u + 1;
}

/** Cubic ease-in-out. */
export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1;
}

/** Quartic ease-in. */
export function easeInQuart(t: number): number {
  return t * t * t * t;
}

/** Quartic ease-out. */
export function easeOutQuart(t: number): number {
  const u = t - 1;
  return 1 - u * u * u * u;
}

/** Quartic ease-in-out. */
export function easeInOutQuart(t: number): number {
  return t < 0.5 ? 8 * t * t * t * t : 1 - 8 * (t - 1) * (t - 1) * (t - 1) * (t - 1);
}

// ---------------------------------------------------------------------------
// Cubic-bezier curve (matching CSS cubic-bezier())
// ---------------------------------------------------------------------------

/**
 * Solve the cubic-bezier parametric curve at progress `x`.
 *
 * Control points P1 = (x1, y1) and P2 = (x2, y2); P0 = (0,0) and P3 = (1,1).
 * x1 and x2 must be in [0, 1] (CSS constraint).
 *
 * Uses Newton–Raphson iteration to invert X(t) → t, then returns Y(t).
 * Accurate to ~1e-7 for well-formed inputs.
 *
 * Presets matching CSS keywords:
 *   ease         cubicBezier(0.25, 0.1, 0.25, 1.0)
 *   ease-in      cubicBezier(0.42, 0,    1.0,  1.0)
 *   ease-out     cubicBezier(0.0,  0,    0.58, 1.0)
 *   ease-in-out  cubicBezier(0.42, 0,    0.58, 1.0)
 */
export function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): (t: number) => number {
  // Precompute polynomial coefficients for X and Y.
  // B(t) = C1*t + C2*t² + C3*t³  (shifted so P0=0, P3=1)
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  function sampleX(t: number): number {
    return ((ax * t + bx) * t + cx) * t;
  }

  function sampleY(t: number): number {
    return ((ay * t + by) * t + cy) * t;
  }

  function sampleDerivativeX(t: number): number {
    return (3 * ax * t + 2 * bx) * t + cx;
  }

  function getTForX(x: number): number {
    // Newton–Raphson with fallback bisection.
    let t = x; // initial guess

    for (let i = 0; i < 8; i++) {
      const currentX = sampleX(t) - x;
      if (Math.abs(currentX) < 1e-7) return t;
      const d = sampleDerivativeX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= currentX / d;
    }

    // Bisection fallback
    let lo = 0;
    let hi = 1;
    t = x;

    if (t < lo) return lo;
    if (t > hi) return hi;

    while (lo < hi) {
      const mid = (lo + hi) / 2;
      const xMid = sampleX(mid);
      if (Math.abs(xMid - x) < 1e-7) return mid;
      if (xMid < x) lo = mid;
      else hi = mid;
    }

    return t;
  }

  return function (progress: number): number {
    if (progress === 0) return 0;
    if (progress === 1) return 1;
    return sampleY(getTForX(progress));
  };
}

// ---------------------------------------------------------------------------
// Smooth-step variants (used extensively in shader/GPU work)
// ---------------------------------------------------------------------------

/** Hermite interpolation — same as GLSL smoothstep(0,1,t). */
export function smoothstep(t: number): number {
  const v = clamp01(t);
  return v * v * (3 - 2 * v);
}

/** Ken Perlin's improved smootherstep — C² continuous. */
export function smootherstep(t: number): number {
  const v = clamp01(t);
  return v * v * v * (v * (v * 6 - 15) + 10);
}

// ---------------------------------------------------------------------------
// Convenience: pre-built CSS-matching cubic-bezier instances
// ---------------------------------------------------------------------------

/** CSS `ease` */
export const cssEase = cubicBezier(0.25, 0.1, 0.25, 1.0);

/** CSS `ease-in` */
export const cssEaseIn = cubicBezier(0.42, 0, 1.0, 1.0);

/** CSS `ease-out` */
export const cssEaseOut = cubicBezier(0.0, 0, 0.58, 1.0);

/** CSS `ease-in-out` */
export const cssEaseInOut = cubicBezier(0.42, 0, 0.58, 1.0);

// ---------------------------------------------------------------------------
// Elastic & bounce (useful for organic spring-like motion)
// ---------------------------------------------------------------------------

/** Elastic ease-out — overshoots then settles. */
export function easeOutElastic(t: number): number {
  if (t === 0) return 0;
  if (t === 1) return 1;
  const p = 0.3;
  return Math.pow(2, -10 * t) * Math.sin(((t - p / 4) * (2 * Math.PI)) / p) + 1;
}

/** Elastic ease-in. */
export function easeInElastic(t: number): number {
  return 1 - easeOutElastic(1 - t);
}

/** Bounce ease-out. */
export function easeOutBounce(t: number): number {
  if (t < 1 / 2.75) {
    return 7.5625 * t * t;
  } else if (t < 2 / 2.75) {
    const u = t - 1.5 / 2.75;
    return 7.5625 * u * u + 0.75;
  } else if (t < 2.5 / 2.75) {
    const u = t - 2.25 / 2.75;
    return 7.5625 * u * u + 0.9375;
  } else {
    const u = t - 2.625 / 2.75;
    return 7.5625 * u * u + 0.984375;
  }
}

/** Bounce ease-in. */
export function easeInBounce(t: number): number {
  return 1 - easeOutBounce(1 - t);
}
