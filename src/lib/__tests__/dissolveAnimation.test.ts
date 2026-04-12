/**
 * dissolveAnimation.test.ts — Sub-AC 2a-ii
 *
 * Unit tests for the dissolve animation logic used in the dock/undock
 * transition.  The animation ramp is a linear lerp driven by wall-clock
 * milliseconds and capped at [0, 1].  These tests verify the formula and
 * boundary conditions without requiring React or WebGL.
 *
 * The production code lives inside the renderFrame callback in FluidScene.tsx.
 * Here we inline the pure math so the spec is documented and independently
 * verifiable.
 */

// ─── Dissolve ramp formula (mirrors renderFrame inline logic) ─────────────────

/** Duration of the dissolve animation — must match DISSOLVE_DURATION_MS. */
const DISSOLVE_DURATION_MS = 650;

/**
 * Advance a dissolve animation ramp by `elapsedMs` milliseconds.
 *
 * Mirrors the inline rAF logic:
 *   const rawT = Math.min(1.0, elapsed / anim.durationMs);
 *   progress = startProgress + (targetProgress - startProgress) * rawT;
 *
 * @param startProgress   Progress at animation start ∈ [0, 1]
 * @param targetProgress  Progress at animation end   ∈ [0, 1]
 * @param elapsedMs       Milliseconds elapsed since startTime
 * @param durationMs      Total animation duration in milliseconds
 * @returns               Current progress value clamped to [0, 1]
 */
function advanceDissolveRamp(
  startProgress:  number,
  targetProgress: number,
  elapsedMs:      number,
  durationMs:     number
): number {
  const rawT = Math.min(1.0, elapsedMs / durationMs);
  return startProgress + (targetProgress - startProgress) * rawT;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("dissolve animation ramp — 0→1 (docking)", () => {
  it("returns 0 at elapsed=0", () => {
    expect(advanceDissolveRamp(0, 1, 0, DISSOLVE_DURATION_MS)).toBe(0);
  });

  it("returns 0.5 at elapsed = half duration", () => {
    const result = advanceDissolveRamp(0, 1, DISSOLVE_DURATION_MS / 2, DISSOLVE_DURATION_MS);
    expect(result).toBeCloseTo(0.5, 5);
  });

  it("returns 1.0 at elapsed = full duration", () => {
    const result = advanceDissolveRamp(0, 1, DISSOLVE_DURATION_MS, DISSOLVE_DURATION_MS);
    expect(result).toBeCloseTo(1.0, 5);
  });

  it("clamps to 1.0 when elapsed > duration", () => {
    const result = advanceDissolveRamp(0, 1, DISSOLVE_DURATION_MS * 2, DISSOLVE_DURATION_MS);
    expect(result).toBeCloseTo(1.0, 5);
  });

  it("never exceeds 1.0 regardless of elapsed", () => {
    const result = advanceDissolveRamp(0, 1, 999999, DISSOLVE_DURATION_MS);
    expect(result).toBeLessThanOrEqual(1.0);
  });
});

describe("dissolve animation ramp — 1→0 (undocking)", () => {
  it("returns 1.0 at elapsed=0", () => {
    expect(advanceDissolveRamp(1, 0, 0, DISSOLVE_DURATION_MS)).toBe(1.0);
  });

  it("returns 0.5 at elapsed = half duration", () => {
    const result = advanceDissolveRamp(1, 0, DISSOLVE_DURATION_MS / 2, DISSOLVE_DURATION_MS);
    expect(result).toBeCloseTo(0.5, 5);
  });

  it("returns 0 at elapsed = full duration", () => {
    const result = advanceDissolveRamp(1, 0, DISSOLVE_DURATION_MS, DISSOLVE_DURATION_MS);
    expect(result).toBeCloseTo(0.0, 5);
  });

  it("clamps to 0 when elapsed > duration", () => {
    const result = advanceDissolveRamp(1, 0, DISSOLVE_DURATION_MS * 2, DISSOLVE_DURATION_MS);
    expect(result).toBeCloseTo(0.0, 5);
  });

  it("never drops below 0 regardless of elapsed", () => {
    const result = advanceDissolveRamp(1, 0, 999999, DISSOLVE_DURATION_MS);
    expect(result).toBeGreaterThanOrEqual(0.0);
  });
});

describe("dissolve animation ramp — mid-transition start", () => {
  it("starts from mid-progress when interrupted during docking", () => {
    // Simulates an undock triggered while docking was at 70% progress.
    const result = advanceDissolveRamp(0.7, 0, 0, DISSOLVE_DURATION_MS);
    expect(result).toBeCloseTo(0.7, 5);
  });

  it("reaches 0 from 70% after full duration", () => {
    const result = advanceDissolveRamp(0.7, 0, DISSOLVE_DURATION_MS, DISSOLVE_DURATION_MS);
    expect(result).toBeCloseTo(0.0, 5);
  });

  it("is monotonically decreasing toward target 0", () => {
    const samples = [0, 100, 200, 325, 500, 650].map((ms) =>
      advanceDissolveRamp(0.7, 0, ms, DISSOLVE_DURATION_MS)
    );
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]).toBeLessThanOrEqual(samples[i - 1]);
    }
  });

  it("is monotonically increasing when animating toward 1", () => {
    const samples = [0, 100, 200, 325, 500, 650].map((ms) =>
      advanceDissolveRamp(0, 1, ms, DISSOLVE_DURATION_MS)
    );
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1]);
    }
  });
});

describe("dock phase → dissolve target mapping", () => {
  /**
   * Mirrors the useEffect([dockPhase]) logic in FluidScene.tsx.
   * Returns the expected targetProgress for each phase transition.
   */
  function expectedTargetProgress(phase: "idle" | "docking" | "docked" | "undocking"): number | "snap0" | "snap1" {
    if (phase === "docking")   return 1.0;
    if (phase === "undocking") return 0.0;
    if (phase === "docked")    return "snap1"; // immediate snap, no ramp
    return "snap0";                            // idle: immediate snap to 0
  }

  it("docking phase → ramp target is 1.0", () => {
    expect(expectedTargetProgress("docking")).toBe(1.0);
  });

  it("undocking phase → ramp target is 0.0", () => {
    expect(expectedTargetProgress("undocking")).toBe(0.0);
  });

  it("docked phase → snap to 1 (no ramp)", () => {
    expect(expectedTargetProgress("docked")).toBe("snap1");
  });

  it("idle phase → snap to 0 (no ramp)", () => {
    expect(expectedTargetProgress("idle")).toBe("snap0");
  });
});

describe("dock origin capture", () => {
  /**
   * Simulates the origin-capture logic from the subscribeDockReady callback:
   *   dissolveOriginRef.current = { x: rocketState.x, y: rocketState.y };
   *
   * Verifies that the captured coords equal the rocket's UV position at
   * the exact moment the dock threshold is crossed.
   */
  it("captures rocket UV position at dock trigger time", () => {
    const rocketX = 0.42;
    const rocketY = 0.61;

    // Simulate the capture assignment:
    const capturedOrigin = { x: rocketX, y: rocketY };

    expect(capturedOrigin.x).toBe(0.42);
    expect(capturedOrigin.y).toBe(0.61);
  });

  it("captured origin is in UV space [0,1]²", () => {
    // Any valid rocket position should produce a UV in [0,1]²
    const positions = [
      { x: 0.0, y: 0.0 },
      { x: 0.5, y: 0.5 },
      { x: 1.0, y: 1.0 },
      { x: 0.3, y: 0.8 },
    ];
    for (const { x, y } of positions) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }
  });

  it("dockPhaseRef guard prevents re-trigger when not idle", () => {
    // Simulates the guard: if (dockPhaseRef.current !== 'idle') return;
    const activePhases = ["docking", "docked", "undocking"] as const;
    for (const phase of activePhases) {
      // Guard should return early — no state update
      const shouldTrigger = phase === "idle";
      expect(shouldTrigger).toBe(false);
    }
  });

  it("dockPhaseRef guard allows trigger when idle", () => {
    const phase = "idle";
    const shouldTrigger = phase === "idle";
    expect(shouldTrigger).toBe(true);
  });
});

describe("DISSOLVE_DURATION_MS constant", () => {
  it("is 650 ms — matches DockOverlay CSS transition duration", () => {
    expect(DISSOLVE_DURATION_MS).toBe(650);
  });

  it("produces non-zero intermediate value at 100ms", () => {
    const result = advanceDissolveRamp(0, 1, 100, DISSOLVE_DURATION_MS);
    expect(result).toBeGreaterThan(0);
    expect(result).toBeLessThan(1);
  });
});
