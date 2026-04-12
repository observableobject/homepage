/**
 * warpPhase.test.ts — Unit tests for warp phase primitives.
 */

import {
  WarpPhase,
  WARP_PHASE_DURATIONS_MS,
  WARP_TOTAL_DURATION_MS,
  WARP_PEAK_INTENSITY,
  DEFAULT_WARP_EASING_CONFIG,
  warpPhaseAtTime,
  type WarpEasingConfig,
} from "@/lib/warpPhase";

// ─── Enum shape ───────────────────────────────────────────────────────────────

describe("WarpPhase enum", () => {
  it("has IDLE = 0", () => {
    expect(WarpPhase.IDLE).toBe(0);
  });

  it("has ENTRY = 1", () => {
    expect(WarpPhase.ENTRY).toBe(1);
  });

  it("has TUNNEL = 2", () => {
    expect(WarpPhase.TUNNEL).toBe(2);
  });

  it("has EXIT = 3", () => {
    expect(WarpPhase.EXIT).toBe(3);
  });

  it("phases are ordered IDLE < ENTRY < TUNNEL < EXIT", () => {
    expect(WarpPhase.IDLE).toBeLessThan(WarpPhase.ENTRY);
    expect(WarpPhase.ENTRY).toBeLessThan(WarpPhase.TUNNEL);
    expect(WarpPhase.TUNNEL).toBeLessThan(WarpPhase.EXIT);
  });
});

// ─── Timing constants ─────────────────────────────────────────────────────────

describe("WARP_PHASE_DURATIONS_MS", () => {
  it("ENTRY duration is a positive number", () => {
    expect(WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY]).toBeGreaterThan(0);
  });

  it("TUNNEL duration is a positive number", () => {
    expect(WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL]).toBeGreaterThan(0);
  });

  it("EXIT duration is a positive number", () => {
    expect(WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT]).toBeGreaterThan(0);
  });

  it("default values match documented defaults (400/300/500)", () => {
    expect(WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY]).toBe(400);
    expect(WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL]).toBe(300);
    expect(WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT]).toBe(500);
  });
});

describe("WARP_TOTAL_DURATION_MS", () => {
  it("equals sum of ENTRY + TUNNEL + EXIT", () => {
    const expected =
      WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.TUNNEL] +
      WARP_PHASE_DURATIONS_MS[WarpPhase.EXIT];
    expect(WARP_TOTAL_DURATION_MS).toBe(expected);
  });

  it("is within the 1000–2000 ms design constraint", () => {
    expect(WARP_TOTAL_DURATION_MS).toBeGreaterThanOrEqual(1000);
    expect(WARP_TOTAL_DURATION_MS).toBeLessThanOrEqual(2000);
  });

  it("default total is 1200 ms", () => {
    expect(WARP_TOTAL_DURATION_MS).toBe(1200);
  });
});

describe("WARP_PEAK_INTENSITY", () => {
  it("is a positive finite number", () => {
    expect(isFinite(WARP_PEAK_INTENSITY)).toBe(true);
    expect(WARP_PEAK_INTENSITY).toBeGreaterThan(0);
  });

  it("is in the recommended 0.6–1.0 strong tunnel range", () => {
    expect(WARP_PEAK_INTENSITY).toBeGreaterThanOrEqual(0.6);
    expect(WARP_PEAK_INTENSITY).toBeLessThanOrEqual(1.0);
  });
});

// ─── Easing config ────────────────────────────────────────────────────────────

describe("DEFAULT_WARP_EASING_CONFIG", () => {
  it("has easing functions for all active phases", () => {
    expect(typeof DEFAULT_WARP_EASING_CONFIG[WarpPhase.ENTRY]).toBe("function");
    expect(typeof DEFAULT_WARP_EASING_CONFIG[WarpPhase.TUNNEL]).toBe("function");
    expect(typeof DEFAULT_WARP_EASING_CONFIG[WarpPhase.EXIT]).toBe("function");
  });

  it("all easing functions map 0 → 0 and 1 → 1", () => {
    const phases = [WarpPhase.ENTRY, WarpPhase.TUNNEL, WarpPhase.EXIT] as const;
    for (const phase of phases) {
      const fn = DEFAULT_WARP_EASING_CONFIG[phase];
      expect(fn(0)).toBeCloseTo(0, 5);
      expect(fn(1)).toBeCloseTo(1, 5);
    }
  });

  it("ENTRY easing (easeOutCubic) rises faster than linear at t=0.25", () => {
    // easeOutCubic front-loads the acceleration
    const entryEase = DEFAULT_WARP_EASING_CONFIG[WarpPhase.ENTRY];
    expect(entryEase(0.25)).toBeGreaterThan(0.25);
  });

  it("TUNNEL easing (linear) is identity", () => {
    const tunnelEase = DEFAULT_WARP_EASING_CONFIG[WarpPhase.TUNNEL];
    expect(tunnelEase(0.5)).toBeCloseTo(0.5, 5);
    expect(tunnelEase(0.25)).toBeCloseTo(0.25, 5);
    expect(tunnelEase(0.75)).toBeCloseTo(0.75, 5);
  });

  it("EXIT easing (easeInCubic) rises slower than linear at t=0.25 (starts slow)", () => {
    // easeInCubic back-loads the acceleration (slow start, fast end)
    const exitEase = DEFAULT_WARP_EASING_CONFIG[WarpPhase.EXIT];
    expect(exitEase(0.25)).toBeLessThan(0.25);
  });
});

describe("WarpEasingConfig type conformance", () => {
  it("custom config can override individual phases", () => {
    const customEase = (t: number) => t * t; // easeIn quad
    const custom: WarpEasingConfig = {
      ...DEFAULT_WARP_EASING_CONFIG,
      [WarpPhase.ENTRY]: customEase,
    };
    expect(custom[WarpPhase.ENTRY]).toBe(customEase);
    expect(custom[WarpPhase.TUNNEL]).toBe(DEFAULT_WARP_EASING_CONFIG[WarpPhase.TUNNEL]);
    expect(custom[WarpPhase.EXIT]).toBe(DEFAULT_WARP_EASING_CONFIG[WarpPhase.EXIT]);
  });
});

// ─── warpPhaseAtTime helper ───────────────────────────────────────────────────

describe("warpPhaseAtTime", () => {
  const D = WARP_PHASE_DURATIONS_MS;

  it("returns IDLE at negative elapsed", () => {
    const { phase, t } = warpPhaseAtTime(-1);
    expect(phase).toBe(WarpPhase.IDLE);
    expect(t).toBe(0);
  });

  it("returns ENTRY at elapsed = 0", () => {
    const { phase, t } = warpPhaseAtTime(0);
    expect(phase).toBe(WarpPhase.ENTRY);
    expect(t).toBe(0);
  });

  it("returns ENTRY with t=0.5 at halfway through ENTRY", () => {
    const { phase, t } = warpPhaseAtTime(D[WarpPhase.ENTRY] / 2);
    expect(phase).toBe(WarpPhase.ENTRY);
    expect(t).toBeCloseTo(0.5, 5);
  });

  it("returns ENTRY with t=1 at end of ENTRY (boundary exclusive to TUNNEL)", () => {
    // At exact ENTRY end, should still be in ENTRY with t=1
    const { phase, t } = warpPhaseAtTime(D[WarpPhase.ENTRY] - 1);
    expect(phase).toBe(WarpPhase.ENTRY);
    expect(t).toBeGreaterThan(0.9);
  });

  it("returns TUNNEL at start of TUNNEL phase", () => {
    const { phase, t } = warpPhaseAtTime(D[WarpPhase.ENTRY]);
    expect(phase).toBe(WarpPhase.TUNNEL);
    expect(t).toBeCloseTo(0, 5);
  });

  it("returns TUNNEL with t=0.5 at halfway through TUNNEL", () => {
    const { phase, t } = warpPhaseAtTime(D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] / 2);
    expect(phase).toBe(WarpPhase.TUNNEL);
    expect(t).toBeCloseTo(0.5, 5);
  });

  it("returns EXIT at start of EXIT phase", () => {
    const { phase, t } = warpPhaseAtTime(D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL]);
    expect(phase).toBe(WarpPhase.EXIT);
    expect(t).toBeCloseTo(0, 5);
  });

  it("returns EXIT with t=0.5 at halfway through EXIT", () => {
    const elapsed = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT] / 2;
    const { phase, t } = warpPhaseAtTime(elapsed);
    expect(phase).toBe(WarpPhase.EXIT);
    expect(t).toBeCloseTo(0.5, 5);
  });

  it("returns IDLE past total duration", () => {
    const { phase } = warpPhaseAtTime(WARP_TOTAL_DURATION_MS + 100);
    expect(phase).toBe(WarpPhase.IDLE);
  });

  it("returns IDLE at exactly total duration", () => {
    const { phase } = warpPhaseAtTime(WARP_TOTAL_DURATION_MS);
    expect(phase).toBe(WarpPhase.IDLE);
  });

  it("accepts custom durations override", () => {
    const custom = { [WarpPhase.ENTRY]: 100, [WarpPhase.TUNNEL]: 100, [WarpPhase.EXIT]: 100 };
    const { phase: p1 } = warpPhaseAtTime(50, custom);
    expect(p1).toBe(WarpPhase.ENTRY);
    const { phase: p2 } = warpPhaseAtTime(150, custom);
    expect(p2).toBe(WarpPhase.TUNNEL);
    const { phase: p3 } = warpPhaseAtTime(250, custom);
    expect(p3).toBe(WarpPhase.EXIT);
    const { phase: p4 } = warpPhaseAtTime(310, custom);
    expect(p4).toBe(WarpPhase.IDLE);
  });

  it("handles zero-duration ENTRY gracefully — skips to TUNNEL at elapsed=0", () => {
    // With ENTRY duration = 0, elapsedMs=0 is NOT < entryEnd (0 < 0 = false),
    // so the phase is TUNNEL immediately.  This is correct: zero-duration entry
    // is "instantly complete" and we skip straight to TUNNEL.
    const zeroDurations = { [WarpPhase.ENTRY]: 0, [WarpPhase.TUNNEL]: 200, [WarpPhase.EXIT]: 200 };
    const { phase, t } = warpPhaseAtTime(0, zeroDurations);
    expect(phase).toBe(WarpPhase.TUNNEL);
    expect(t).toBeCloseTo(0, 5);
  });
});
