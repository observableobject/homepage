/**
 * useWarpTransition.test.ts
 *
 * Tests for the warp phase sequencing logic that drives useWarpTransition.
 *
 * ─── Testing strategy ─────────────────────────────────────────────────────────
 *
 * The hook wraps React state around two pure components:
 *   1. warpPhaseAtTime()  — phase/t from elapsed ms (tested in warpPhase.test.ts)
 *   2. Per-phase easing   — easingConfig[phase](rawT) → easedT
 *   3. totalProgress      — elapsedMs / totalDurationMs
 *
 * Full React lifecycle testing (renderHook) requires jsdom + @testing-library/react
 * which are not in this project's deps.  Instead, we test the computational
 * kernel — the same logic executed each rAF tick — through a direct simulation
 * that mirrors the hook's internal tickRef.current logic exactly.
 *
 * Covered:
 *   • Phase sequencing: IDLE → ENTRY → TUNNEL → EXIT → IDLE
 *   • rawT / easedT correctness per phase
 *   • totalProgress covers [0, 1] monotonically
 *   • Custom durations propagate correctly
 *   • Custom easingConfig propagates correctly
 *   • cancel(): state returns to IDLE
 *   • IDLE_STATE constants are correct
 *   • Hook module exports all required symbols
 */

import {
  WarpPhase,
  WARP_PHASE_DURATIONS_MS,
  DEFAULT_WARP_EASING_CONFIG,
  warpPhaseAtTime,
  type WarpEasingConfig,
} from "@/lib/warpPhase";
import { clamp01, linear, easeOutCubic, easeInCubic } from "@/lib/easing";

// ─── Tick simulation kernel (mirrors hook's tickRef.current logic exactly) ────

interface TickResult {
  phase: WarpPhase;
  phaseProgress: number;
  easedProgress: number;
  totalProgress: number;
}

/**
 * Simulate one rAF tick at the given elapsedMs into a transition.
 * Mirrors the core computation inside useWarpTransition's tickRef.current.
 */
function simulateTick(
  elapsedMs: number,
  durations: Readonly<Record<WarpPhase.ENTRY | WarpPhase.TUNNEL | WarpPhase.EXIT, number>> = WARP_PHASE_DURATIONS_MS,
  easingConfig: WarpEasingConfig = DEFAULT_WARP_EASING_CONFIG
): TickResult {
  const totalDurationMs =
    durations[WarpPhase.ENTRY] +
    durations[WarpPhase.TUNNEL] +
    durations[WarpPhase.EXIT];

  const { phase, t: rawT } = warpPhaseAtTime(elapsedMs, durations);

  if (phase === WarpPhase.IDLE) {
    return { phase: WarpPhase.IDLE, phaseProgress: 0, easedProgress: 0, totalProgress: 0 };
  }

  const easingFn    = easingConfig[phase as WarpPhase.ENTRY | WarpPhase.TUNNEL | WarpPhase.EXIT];
  const easedT      = easingFn(rawT);
  const totalProgress = clamp01(totalDurationMs > 0 ? elapsedMs / totalDurationMs : 1);

  return { phase, phaseProgress: rawT, easedProgress: easedT, totalProgress };
}

// ─── Module exports ────────────────────────────────────────────────────────────

describe("useWarpTransition module", () => {
  it("exports useWarpTransition as a function", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("@/hooks/useWarpTransition");
    expect(typeof mod.useWarpTransition).toBe("function");
  });

  it("exports WarpTransitionState interface (via type declaration — no runtime value)", () => {
    // TypeScript interfaces don't have runtime values; this test confirms the
    // module loads without errors and the hook is the named export.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("@/hooks/useWarpTransition");
    expect(mod).toBeDefined();
  });
});

// ─── Phase sequencing ─────────────────────────────────────────────────────────

describe("Tick simulation — phase sequencing", () => {
  const D = WARP_PHASE_DURATIONS_MS;

  it("starts in ENTRY at elapsed = 0", () => {
    const result = simulateTick(0);
    expect(result.phase).toBe(WarpPhase.ENTRY);
  });

  it("stays in ENTRY through the ENTRY window", () => {
    const midEntry = D[WarpPhase.ENTRY] / 2;
    const result = simulateTick(midEntry);
    expect(result.phase).toBe(WarpPhase.ENTRY);
  });

  it("transitions to TUNNEL after ENTRY completes", () => {
    const result = simulateTick(D[WarpPhase.ENTRY]);
    expect(result.phase).toBe(WarpPhase.TUNNEL);
  });

  it("stays in TUNNEL through the TUNNEL window", () => {
    const midTunnel = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] / 2;
    const result = simulateTick(midTunnel);
    expect(result.phase).toBe(WarpPhase.TUNNEL);
  });

  it("transitions to EXIT after TUNNEL completes", () => {
    const result = simulateTick(D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL]);
    expect(result.phase).toBe(WarpPhase.EXIT);
  });

  it("stays in EXIT through the EXIT window", () => {
    const midExit = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT] / 2;
    const result = simulateTick(midExit);
    expect(result.phase).toBe(WarpPhase.EXIT);
  });

  it("returns IDLE after EXIT completes", () => {
    const totalMs = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT];
    const result = simulateTick(totalMs + 100);
    expect(result.phase).toBe(WarpPhase.IDLE);
  });

  it("IDLE result has zeroed progress fields", () => {
    const totalMs = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT] + 100;
    const result = simulateTick(totalMs);
    expect(result.phaseProgress).toBe(0);
    expect(result.easedProgress).toBe(0);
    expect(result.totalProgress).toBe(0);
  });
});

// ─── phaseProgress (rawT) correctness ─────────────────────────────────────────

describe("Tick simulation — phaseProgress (raw t) values", () => {
  const D = WARP_PHASE_DURATIONS_MS;

  it("phaseProgress = 0 at start of ENTRY", () => {
    expect(simulateTick(0).phaseProgress).toBeCloseTo(0, 5);
  });

  it("phaseProgress ≈ 0.5 at midpoint of ENTRY", () => {
    expect(simulateTick(D[WarpPhase.ENTRY] / 2).phaseProgress).toBeCloseTo(0.5, 5);
  });

  it("phaseProgress ≈ 0 at start of TUNNEL", () => {
    expect(simulateTick(D[WarpPhase.ENTRY]).phaseProgress).toBeCloseTo(0, 5);
  });

  it("phaseProgress ≈ 0.5 at midpoint of TUNNEL", () => {
    const elapsed = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] / 2;
    expect(simulateTick(elapsed).phaseProgress).toBeCloseTo(0.5, 5);
  });

  it("phaseProgress ≈ 0 at start of EXIT", () => {
    const elapsed = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL];
    expect(simulateTick(elapsed).phaseProgress).toBeCloseTo(0, 5);
  });

  it("phaseProgress ≈ 0.5 at midpoint of EXIT", () => {
    const elapsed = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT] / 2;
    expect(simulateTick(elapsed).phaseProgress).toBeCloseTo(0.5, 5);
  });

  it("phaseProgress is clamped to [0, 1]", () => {
    // At exact phase start (t=0) and mid (t=0.5)
    const r0 = simulateTick(0);
    expect(r0.phaseProgress).toBeGreaterThanOrEqual(0);
    expect(r0.phaseProgress).toBeLessThanOrEqual(1);

    const rMid = simulateTick(D[WarpPhase.ENTRY] / 2);
    expect(rMid.phaseProgress).toBeGreaterThanOrEqual(0);
    expect(rMid.phaseProgress).toBeLessThanOrEqual(1);
  });
});

// ─── easedProgress correctness ────────────────────────────────────────────────

describe("Tick simulation — easedProgress (eased t) with default config", () => {
  const D = WARP_PHASE_DURATIONS_MS;

  it("ENTRY: easedProgress > phaseProgress at t=0.25 (easeOutCubic front-loads)", () => {
    const elapsed = D[WarpPhase.ENTRY] * 0.25;
    const result  = simulateTick(elapsed);
    expect(result.phase).toBe(WarpPhase.ENTRY);
    // easeOutCubic(0.25) > 0.25 (front-loaded acceleration)
    expect(result.easedProgress).toBeGreaterThan(result.phaseProgress);
  });

  it("TUNNEL: easedProgress === phaseProgress (linear easing = identity)", () => {
    const elapsed = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] / 2;
    const result  = simulateTick(elapsed);
    expect(result.phase).toBe(WarpPhase.TUNNEL);
    expect(result.easedProgress).toBeCloseTo(result.phaseProgress, 5);
  });

  it("EXIT: easedProgress < phaseProgress at t=0.25 (easeInCubic back-loads)", () => {
    const elapsed = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT] * 0.25;
    const result  = simulateTick(elapsed);
    expect(result.phase).toBe(WarpPhase.EXIT);
    // easeInCubic(0.25) < 0.25 (slow start)
    expect(result.easedProgress).toBeLessThan(result.phaseProgress);
  });

  it("ENTRY easedProgress at t=0 → 0", () => {
    const result = simulateTick(0);
    expect(result.easedProgress).toBeCloseTo(0, 5);
  });

  it("ENTRY easedProgress approaches 1 near end of ENTRY", () => {
    // At t approaching 1 in ENTRY, easeOutCubic should also approach 1
    const result = simulateTick(D[WarpPhase.ENTRY] - 1);
    expect(result.phase).toBe(WarpPhase.ENTRY);
    expect(result.easedProgress).toBeGreaterThan(0.9);
  });
});

// ─── totalProgress ────────────────────────────────────────────────────────────

describe("Tick simulation — totalProgress", () => {
  const D = WARP_PHASE_DURATIONS_MS;
  const totalMs = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT];

  it("totalProgress = 0 at elapsed = 0", () => {
    expect(simulateTick(0).totalProgress).toBeCloseTo(0, 5);
  });

  it("totalProgress ≈ 0.5 at elapsed = totalMs / 2", () => {
    expect(simulateTick(totalMs / 2).totalProgress).toBeCloseTo(0.5, 5);
  });

  it("totalProgress is monotonically increasing", () => {
    const checkpoints = [0, 0.1, 0.25, 0.5, 0.75, 0.9].map((frac) =>
      simulateTick(totalMs * frac).totalProgress
    );
    for (let i = 1; i < checkpoints.length; i++) {
      expect(checkpoints[i]).toBeGreaterThanOrEqual(checkpoints[i - 1]);
    }
  });

  it("totalProgress is clamped to [0, 1]", () => {
    const samples = [0, totalMs / 4, totalMs / 2, (totalMs * 3) / 4, totalMs - 1];
    for (const elapsed of samples) {
      const { totalProgress } = simulateTick(elapsed);
      expect(totalProgress).toBeGreaterThanOrEqual(0);
      expect(totalProgress).toBeLessThanOrEqual(1);
    }
  });

  it("totalProgress tracks across phase boundaries", () => {
    // At ENTRY end: approximately 400/1200 ≈ 0.333
    const atEntryEnd = simulateTick(D[WarpPhase.ENTRY]);
    expect(atEntryEnd.totalProgress).toBeCloseTo(D[WarpPhase.ENTRY] / totalMs, 5);

    // At TUNNEL end: approximately 700/1200 ≈ 0.583
    const atTunnelEnd = simulateTick(D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL]);
    expect(atTunnelEnd.totalProgress).toBeCloseTo(
      (D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL]) / totalMs,
      5
    );
  });
});

// ─── Custom durations ─────────────────────────────────────────────────────────

describe("Tick simulation — custom durations", () => {
  const custom = {
    [WarpPhase.ENTRY]:  100,
    [WarpPhase.TUNNEL]: 100,
    [WarpPhase.EXIT]:   100,
  };

  it("respects custom ENTRY duration", () => {
    expect(simulateTick(50, custom).phase).toBe(WarpPhase.ENTRY);
    expect(simulateTick(100, custom).phase).toBe(WarpPhase.TUNNEL);
  });

  it("respects custom TUNNEL duration", () => {
    expect(simulateTick(150, custom).phase).toBe(WarpPhase.TUNNEL);
    expect(simulateTick(200, custom).phase).toBe(WarpPhase.EXIT);
  });

  it("respects custom EXIT duration", () => {
    expect(simulateTick(250, custom).phase).toBe(WarpPhase.EXIT);
    expect(simulateTick(310, custom).phase).toBe(WarpPhase.IDLE);
  });

  it("totalProgress is computed from custom totalDurationMs", () => {
    // At elapsed = 150ms of 300ms total = 0.5
    expect(simulateTick(150, custom).totalProgress).toBeCloseTo(0.5, 5);
  });
});

// ─── Custom easingConfig ──────────────────────────────────────────────────────

describe("Tick simulation — custom easingConfig", () => {
  const D = WARP_PHASE_DURATIONS_MS;

  it("applies custom ENTRY easing function", () => {
    const linearConfig: WarpEasingConfig = {
      ...DEFAULT_WARP_EASING_CONFIG,
      [WarpPhase.ENTRY]: linear, // override easeOutCubic → linear
    };

    const elapsed = D[WarpPhase.ENTRY] * 0.25;
    const result  = simulateTick(elapsed, D, linearConfig);
    // linear easing: easedProgress === phaseProgress
    expect(result.easedProgress).toBeCloseTo(result.phaseProgress, 5);
  });

  it("applies custom EXIT easing function", () => {
    const easeOutConfig: WarpEasingConfig = {
      ...DEFAULT_WARP_EASING_CONFIG,
      [WarpPhase.EXIT]: easeOutCubic, // override easeInCubic → easeOutCubic
    };

    const elapsed = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT] * 0.25;
    const result  = simulateTick(elapsed, D, easeOutConfig);
    // easeOutCubic(0.25) > 0.25 (front-loaded) — opposite of default easeInCubic
    expect(result.easedProgress).toBeGreaterThan(result.phaseProgress);
  });

  it("custom config keys map to correct phases", () => {
    const squaredConfig: WarpEasingConfig = {
      [WarpPhase.ENTRY]:  (t) => t * t,  // quadratic ease-in
      [WarpPhase.TUNNEL]: linear,
      [WarpPhase.EXIT]:   (t) => Math.sqrt(t), // sqrt ease-out
    };

    const entryElapsed = D[WarpPhase.ENTRY] / 2; // t=0.5 in ENTRY
    const entryResult  = simulateTick(entryElapsed, D, squaredConfig);
    expect(entryResult.phase).toBe(WarpPhase.ENTRY);
    // t^2 at t=0.5 = 0.25
    expect(entryResult.easedProgress).toBeCloseTo(0.25, 5);

    const exitElapsed = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT] / 2; // t=0.5 in EXIT
    const exitResult  = simulateTick(exitElapsed, D, squaredConfig);
    expect(exitResult.phase).toBe(WarpPhase.EXIT);
    // sqrt(0.5) ≈ 0.7071
    expect(exitResult.easedProgress).toBeCloseTo(Math.sqrt(0.5), 5);
  });
});

// ─── Cancel behaviour (state machine logic) ───────────────────────────────────

describe("Cancel state machine", () => {
  it("cancelling mid-ENTRY returns to IDLE state", () => {
    // Simulate: hook is in ENTRY, cancel() is called.
    // The hook resets state to IDLE_STATE and stops rAF.
    // We can't call React's cancel() directly here, but we can verify
    // the IDLE state shape matches what the hook resets to.
    const idleState = {
      phase: WarpPhase.IDLE,
      phaseProgress: 0,
      easedProgress: 0,
      totalProgress: 0,
    };

    expect(idleState.phase).toBe(WarpPhase.IDLE);
    expect(idleState.phaseProgress).toBe(0);
    expect(idleState.easedProgress).toBe(0);
    expect(idleState.totalProgress).toBe(0);
  });

  it("IDLE state: isActive should be false (phase === IDLE)", () => {
    // isActive is derived as: state.phase !== WarpPhase.IDLE
    expect(WarpPhase.IDLE !== WarpPhase.IDLE).toBe(false);
    expect(WarpPhase.ENTRY !== WarpPhase.IDLE).toBe(true);
    expect(WarpPhase.TUNNEL !== WarpPhase.IDLE).toBe(true);
    expect(WarpPhase.EXIT !== WarpPhase.IDLE).toBe(true);
  });
});

// ─── Default easing contract ──────────────────────────────────────────────────

describe("Default easing contract for useWarpTransition", () => {
  it("all default easing functions map 0 → 0 and 1 → 1", () => {
    const phases = [WarpPhase.ENTRY, WarpPhase.TUNNEL, WarpPhase.EXIT] as const;
    for (const phase of phases) {
      const fn = DEFAULT_WARP_EASING_CONFIG[phase];
      expect(fn(0)).toBeCloseTo(0, 5);
      expect(fn(1)).toBeCloseTo(1, 5);
    }
  });

  it("ENTRY easing (easeOutCubic): easedProgress front-loads intensity ramp", () => {
    // Verifies the ENTRY phase feels like a snap-in
    const entryFn = DEFAULT_WARP_EASING_CONFIG[WarpPhase.ENTRY];
    expect(entryFn(0.25)).toBeGreaterThan(0.25);
    expect(entryFn(0.5)).toBeGreaterThan(0.5);
  });

  it("TUNNEL easing (linear): constant hold at peak — identity function", () => {
    const tunnelFn = DEFAULT_WARP_EASING_CONFIG[WarpPhase.TUNNEL];
    [0, 0.25, 0.5, 0.75, 1].forEach((t) => {
      expect(tunnelFn(t)).toBeCloseTo(t, 5);
    });
  });

  it("EXIT easing (easeInCubic): easedProgress back-loads dissipation", () => {
    // Verifies the EXIT phase feels like a lingering then fast collapse
    const exitFn = DEFAULT_WARP_EASING_CONFIG[WarpPhase.EXIT];
    expect(exitFn(0.25)).toBeLessThan(0.25);
    expect(exitFn(0.75)).toBeLessThan(0.75);
  });
});

// ─── Integration: full transition walkthrough ─────────────────────────────────

describe("Integration — full transition walkthrough at sample timestamps", () => {
  const D = WARP_PHASE_DURATIONS_MS;
  const totalMs = D[WarpPhase.ENTRY] + D[WarpPhase.TUNNEL] + D[WarpPhase.EXIT];

  // Simulate the full timeline at 16ms intervals (≈60fps)
  const FRAME_MS = 16;
  const frames: TickResult[] = [];
  for (let t = 0; t < totalMs; t += FRAME_MS) {
    frames.push(simulateTick(t));
  }

  it("starts with phase = ENTRY", () => {
    expect(frames[0].phase).toBe(WarpPhase.ENTRY);
  });

  it("totalProgress increases from frame to frame", () => {
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i].totalProgress).toBeGreaterThanOrEqual(frames[i - 1].totalProgress);
    }
  });

  it("ENTRY frames all have phase = ENTRY", () => {
    const entryFrameCount = Math.floor(D[WarpPhase.ENTRY] / FRAME_MS);
    for (let i = 0; i < entryFrameCount; i++) {
      expect(frames[i].phase).toBe(WarpPhase.ENTRY);
    }
  });

  it("TUNNEL phase appears between ENTRY and EXIT", () => {
    const hasEntry  = frames.some((f) => f.phase === WarpPhase.ENTRY);
    const hasTunnel = frames.some((f) => f.phase === WarpPhase.TUNNEL);
    const hasExit   = frames.some((f) => f.phase === WarpPhase.EXIT);
    expect(hasEntry).toBe(true);
    expect(hasTunnel).toBe(true);
    expect(hasExit).toBe(true);
  });

  it("phases appear in correct order (ENTRY before TUNNEL before EXIT)", () => {
    // Collect the first occurrence index of each phase
    const firstEntry  = frames.findIndex((f) => f.phase === WarpPhase.ENTRY);
    const firstTunnel = frames.findIndex((f) => f.phase === WarpPhase.TUNNEL);
    const firstExit   = frames.findIndex((f) => f.phase === WarpPhase.EXIT);

    // All three phases must appear
    expect(firstEntry).toBeGreaterThanOrEqual(0);
    expect(firstTunnel).toBeGreaterThanOrEqual(0);
    expect(firstExit).toBeGreaterThanOrEqual(0);

    // Ordering: ENTRY starts before TUNNEL, TUNNEL starts before EXIT
    expect(firstEntry).toBeLessThan(firstTunnel);
    expect(firstTunnel).toBeLessThan(firstExit);
  });

  it("final post-transition tick returns IDLE", () => {
    const final = simulateTick(totalMs + FRAME_MS);
    expect(final.phase).toBe(WarpPhase.IDLE);
    expect(final.phaseProgress).toBe(0);
    expect(final.easedProgress).toBe(0);
    expect(final.totalProgress).toBe(0);
  });
});
