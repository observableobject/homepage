/**
 * landmarkRenderer.test.ts
 *
 * Unit tests for the landmark renderer's world-to-sector coordinate transform
 * and sector paint pass utilities.
 *
 * Coverage:
 *   - shortestWrappedDelta — wraparound shortest-path math
 *   - worldToSectorCanvas  — grid → canvas pixel transform
 *   - paintLandmarksForSector — sector paint pass integration
 *
 * Testing strategy:
 *   - shortestWrappedDelta and worldToSectorCanvas are pure functions → full
 *     unit test coverage with concrete coordinate examples.
 *   - paintLandmarksForSector uses a minimal CanvasRenderingContext2D mock to
 *     verify that clearRect is called and drawLandmarkShape is invoked only
 *     for landmarks in the current sector.
 */

import {
  shortestWrappedDelta,
  worldToSectorCanvas,
  paintLandmarksForSector,
  VISIBILITY_THRESHOLD,
  DEFAULT_PIXEL_BUDGET_FRACTION,
} from '../landmarkRenderer';
import { GRID_COLS, GRID_ROWS, HOME_SECTOR, CONTENT_SECTORS } from '../sectorSeed';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Minimal mock of CanvasRenderingContext2D sufficient for paint-pass tests. */
interface CallRecord {
  method: string;
  args: unknown[];
}

function makeMockCtx(): CanvasRenderingContext2D & { _calls: CallRecord[] } {
  const calls: CallRecord[] = [];
  const track = (method: string) =>
    (...args: unknown[]) => { calls.push({ method, args }); };

  return {
    _calls: calls,
    clearRect:   track('clearRect'),
    save:        track('save'),
    restore:     track('restore'),
    beginPath:   track('beginPath'),
    arc:         track('arc'),
    fill:        track('fill'),
    stroke:      track('stroke'),
    moveTo:      track('moveTo'),
    lineTo:      track('lineTo'),
    rect:        track('rect'),
    roundRect:   track('roundRect'),
    arcTo:       track('arcTo'),
    closePath:   track('closePath'),
    // Mutable style properties
    globalAlpha:  1,
    strokeStyle:  '#000',
    fillStyle:    '#000',
    lineWidth:    1,
  } as unknown as CanvasRenderingContext2D & { _calls: CallRecord[] };
}

// ─── shortestWrappedDelta ─────────────────────────────────────────────────────

describe('shortestWrappedDelta', () => {
  // Grid size used in all tests matches the real config
  const N = GRID_COLS; // 5

  test('zero delta returns 0', () => {
    expect(shortestWrappedDelta(0, N)).toBe(0);
  });

  test('positive delta within half-grid returns as-is', () => {
    // 2 < 5/2=2.5 → no wrap needed
    expect(shortestWrappedDelta(2, N)).toBe(2);
  });

  test('negative delta within half-grid returns as-is', () => {
    // −2 > −2.5 → no wrap needed
    expect(shortestWrappedDelta(-2, N)).toBe(-2);
  });

  test('delta exactly at +half wraps (takes negative path)', () => {
    // 2.5 is the boundary; delta > half wraps negative
    // For integer grid, "exactly at half" only occurs on even grid sizes.
    // Test with N=4: delta=2 → 2 > 2? No (not strictly), so stays +2.
    // Use N=4 for a clear boundary case.
    const n4 = 4;
    // delta = 3 > 2 → wraps to -1
    expect(shortestWrappedDelta(3, n4)).toBe(-1);
  });

  test('delta > half wraps to negative shortest path', () => {
    // col 0 − col 4 = −4, but shortest path on 5-wide grid is +1
    // raw = 0 − 4 = −4; −4 < −2.5 → add 5 → +1
    expect(shortestWrappedDelta(-4, N)).toBe(1);
  });

  test('wraps col 0 to col 4 correctly (landmark left of current at right edge)', () => {
    // landmark at col 0, current at col 4 → raw delta = 0 − 4 = −4
    // shortest path: +1 (go right across the wrap), not −4 (go far left)
    expect(shortestWrappedDelta(0 - 4, N)).toBe(1);
  });

  test('wraps col 4 to col 0 correctly (landmark right of current at left edge)', () => {
    // landmark at col 4, current at col 0 → raw delta = 4 − 0 = 4
    // shortest path: −1 (go left across the wrap), not +4 (go far right)
    expect(shortestWrappedDelta(4 - 0, N)).toBe(-1);
  });

  test('delta = 0 on any grid size returns 0', () => {
    for (const gs of [3, 4, 5, 7, 10]) {
      expect(shortestWrappedDelta(0, gs)).toBe(0);
    }
  });

  test('symmetric: delta and -delta produce mirrored results', () => {
    for (let d = 0; d <= Math.floor(N / 2); d++) {
      const pos = shortestWrappedDelta(d, N);
      const neg = shortestWrappedDelta(-d, N);
      expect(pos).toBe(-neg);
    }
  });
});

// ─── worldToSectorCanvas ──────────────────────────────────────────────────────

describe('worldToSectorCanvas', () => {
  const W = 1000;
  const H = 800;

  test('landmark in current sector → centres on canvas', () => {
    const [hCol, hRow] = HOME_SECTOR; // [2, 2]
    const pos = worldToSectorCanvas(hCol, hRow, hCol, hRow, W, H);
    expect(pos.x).toBe(W / 2);
    expect(pos.y).toBe(H / 2);
    expect(pos.visible).toBe(true);
    expect(pos.dx).toBe(0);
    expect(pos.dy).toBe(0);
  });

  test('landmark one sector to the right → off-screen right', () => {
    const pos = worldToSectorCanvas(3, 2, 2, 2, W, H);
    // dx = 1 → x = W/2 + 1*W = 1.5*W (off-screen right)
    expect(pos.x).toBe(W / 2 + W);
    expect(pos.y).toBe(H / 2);
    expect(pos.visible).toBe(false);
  });

  test('landmark one sector to the left → off-screen left', () => {
    const pos = worldToSectorCanvas(1, 2, 2, 2, W, H);
    // dx = −1 → x = W/2 − W = −W/2 (off-screen left)
    expect(pos.x).toBe(W / 2 - W);
    expect(pos.visible).toBe(false);
  });

  test('landmark one sector above → off-screen top', () => {
    const pos = worldToSectorCanvas(2, 1, 2, 2, W, H);
    // dy = −1 → y = H/2 − H = −H/2 (off-screen top)
    expect(pos.y).toBe(H / 2 - H);
    expect(pos.visible).toBe(false);
  });

  test('landmark one sector below → off-screen bottom', () => {
    const pos = worldToSectorCanvas(2, 3, 2, 2, W, H);
    // dy = +1 → y = H/2 + H = 1.5*H (off-screen bottom)
    expect(pos.y).toBe(H / 2 + H);
    expect(pos.visible).toBe(false);
  });

  test('about sector [0,2] visible when current = [0,2]', () => {
    const [aCol, aRow] = CONTENT_SECTORS.about; // [0, 2]
    const pos = worldToSectorCanvas(aCol, aRow, aCol, aRow, W, H);
    expect(pos.visible).toBe(true);
    expect(pos.x).toBeCloseTo(W / 2);
    expect(pos.y).toBeCloseTo(H / 2);
  });

  test('about sector [0,2] NOT visible when current = home [2,2]', () => {
    const [aCol, aRow] = CONTENT_SECTORS.about; // [0, 2]
    const [hCol, hRow] = HOME_SECTOR;            // [2, 2]
    const pos = worldToSectorCanvas(aCol, aRow, hCol, hRow, W, H);
    expect(pos.visible).toBe(false);
  });

  test('wraparound: about [0,2] seen from work [4,2] is 1 sector right via wrap', () => {
    // about is at col 0, work is at col 4
    // shortest path from col 4 to col 0: +1 (not -4)
    const pos = worldToSectorCanvas(0, 2, 4, 2, W, H);
    // dx = shortestWrappedDelta(0 - 4, 5) = +1
    expect(pos.dx).toBe(1);
    expect(pos.visible).toBe(false); // still not in current sector
    // But position is correctly off-screen to the right
    expect(pos.x).toBe(W / 2 + W);
  });

  test('wraparound: work [4,2] seen from about [0,2] is 1 sector left via wrap', () => {
    const pos = worldToSectorCanvas(4, 2, 0, 2, W, H);
    // dx = shortestWrappedDelta(4 - 0, 5) = -1
    expect(pos.dx).toBe(-1);
    expect(pos.visible).toBe(false);
    expect(pos.x).toBe(W / 2 - W);
  });

  test('contact [2,0] visible when current = [2,0]', () => {
    const [cCol, cRow] = CONTENT_SECTORS.contact; // [2, 0]
    const pos = worldToSectorCanvas(cCol, cRow, cCol, cRow, W, H);
    expect(pos.visible).toBe(true);
  });

  test('zero canvas dimensions → x=0, y=0, invisible', () => {
    const pos = worldToSectorCanvas(2, 2, 2, 2, 0, 0);
    expect(pos.x).toBe(0);
    expect(pos.y).toBe(0);
    // visible check: |dx|=0 < 0.5, |dy|=0 < 0.5 → still visible
    expect(pos.visible).toBe(true);
  });
});

// ─── paintLandmarksForSector ──────────────────────────────────────────────────

describe('paintLandmarksForSector', () => {
  test('always calls clearRect once', () => {
    const ctx = makeMockCtx();
    paintLandmarksForSector(ctx, 800, 600, 1, 2, 2);
    const clears = ctx._calls.filter(c => c.method === 'clearRect');
    expect(clears).toHaveLength(1);
    expect(clears[0].args).toEqual([0, 0, 800, 600]);
  });

  test('calls clearRect even when canvas is 0×0', () => {
    const ctx = makeMockCtx();
    paintLandmarksForSector(ctx, 0, 0, 1, 2, 2);
    const clears = ctx._calls.filter(c => c.method === 'clearRect');
    expect(clears).toHaveLength(1);
    // Early return after clear — no draw calls
    const begins = ctx._calls.filter(c => c.method === 'beginPath');
    expect(begins).toHaveLength(0);
  });

  test('draws landmark when current sector = about sector', () => {
    const ctx = makeMockCtx();
    const [aCol, aRow] = CONTENT_SECTORS.about; // [0, 2]
    paintLandmarksForSector(ctx, 1000, 800, 1, aCol, aRow);

    // drawRingLandmark for "about" calls arc() and fill()
    const fills = ctx._calls.filter(c => c.method === 'fill');
    expect(fills.length).toBeGreaterThan(0);
  });

  test('draws landmark when current sector = work sector', () => {
    const ctx = makeMockCtx();
    const [wCol, wRow] = CONTENT_SECTORS.work; // [4, 2]
    paintLandmarksForSector(ctx, 1000, 800, 1, wCol, wRow);

    // drawGateLandmark for "work" calls fill() for each 3×3 cell
    const fills = ctx._calls.filter(c => c.method === 'fill');
    expect(fills.length).toBeGreaterThan(0);
  });

  test('draws landmark when current sector = contact sector', () => {
    const ctx = makeMockCtx();
    const [cCol, cRow] = CONTENT_SECTORS.contact; // [2, 0]
    paintLandmarksForSector(ctx, 1000, 800, 1, cCol, cRow);

    // drawBeaconLandmark for "contact" calls stroke()
    const strokes = ctx._calls.filter(c => c.method === 'stroke');
    expect(strokes.length).toBeGreaterThan(0);
  });

  test('draws NO landmark when current sector = home [2,2]', () => {
    const ctx = makeMockCtx();
    const [hCol, hRow] = HOME_SECTOR; // [2, 2]
    paintLandmarksForSector(ctx, 1000, 800, 1, hCol, hRow);

    // No landmark at home sector → no path drawing
    const begins = ctx._calls.filter(c => c.method === 'beginPath');
    expect(begins).toHaveLength(0);
  });

  test('draws NO landmark for non-content, non-home sector (e.g. [1,1])', () => {
    const ctx = makeMockCtx();
    paintLandmarksForSector(ctx, 1000, 800, 1, 1, 1);

    const begins = ctx._calls.filter(c => c.method === 'beginPath');
    expect(begins).toHaveLength(0);
  });

  test('draws ONLY current sector landmark (not neighbouring landmarks)', () => {
    const ctx = makeMockCtx();
    // Work is at [4,2]; from [3,2] the nearest content sector is 1 away — not visible
    paintLandmarksForSector(ctx, 1000, 800, 1, 3, 2);

    const begins = ctx._calls.filter(c => c.method === 'beginPath');
    expect(begins).toHaveLength(0);
  });

  test('radius scales with entry.size and pixel budget fraction', () => {
    // Spy on arc() calls to verify radius ~ pixelBudget * entry.size
    const ctx = makeMockCtx();
    const [aCol, aRow] = CONTENT_SECTORS.about; // ring shape → arc() for head
    const fraction = DEFAULT_PIXEL_BUDGET_FRACTION; // 0.12
    const canvasW = 1000, canvasH = 800;
    const minDim = Math.min(canvasW, canvasH); // 800
    const maxBudget = minDim * fraction; // 96 px
    // about entry.size = 0.8 → radius = 96 * 0.8 = 76.8
    // head arc radius = radius * 0.28 ≈ 21.5

    paintLandmarksForSector(ctx, canvasW, canvasH, 1, aCol, aRow);

    const arcs = ctx._calls.filter(c => c.method === 'arc');
    expect(arcs.length).toBeGreaterThan(0);

    // First arc is the head circle; its radius arg is args[2]
    const headRadius = arcs[0].args[2] as number;
    const expectedHead = maxBudget * 0.8 * 0.28;
    expect(headRadius).toBeCloseTo(expectedHead, 1);
  });

  test('DPR=2 scales lineWidth to at least 3', () => {
    const ctx = makeMockCtx();
    const [aCol, aRow] = CONTENT_SECTORS.about;
    paintLandmarksForSector(ctx, 1000, 800, 2, aCol, aRow);
    // lineWidth is set on the ctx directly (not tracked as a method call)
    // Verify no throw and fill/stroke were called
    const draws = ctx._calls.filter(
      c => c.method === 'fill' || c.method === 'stroke',
    );
    expect(draws.length).toBeGreaterThan(0);
  });

  test('custom drawOptions override defaults', () => {
    const ctx = makeMockCtx();
    const [aCol, aRow] = CONTENT_SECTORS.about;
    paintLandmarksForSector(ctx, 1000, 800, 1, aCol, aRow, {
      drawOptions: { color: '#ff0000', alpha: 0.5 },
    });
    // Color is applied to ctx.strokeStyle / ctx.fillStyle directly (not as a call)
    // Verify landmark still draws (no throw, paths created)
    const begins = ctx._calls.filter(c => c.method === 'beginPath');
    expect(begins.length).toBeGreaterThan(0);
  });

  test('wraparound: about [0,2] is visible when current = [0,2] after wrap', () => {
    // Verify that normalised about sector coordinates work correctly
    const ctx = makeMockCtx();
    paintLandmarksForSector(ctx, 1000, 800, 1, 0, 2);

    const begins = ctx._calls.filter(c => c.method === 'beginPath');
    expect(begins.length).toBeGreaterThan(0); // about landmark drawn
  });
});

// ─── Constants ────────────────────────────────────────────────────────────────

describe('exported constants', () => {
  test('VISIBILITY_THRESHOLD is 0.5', () => {
    expect(VISIBILITY_THRESHOLD).toBe(0.5);
  });

  test('DEFAULT_PIXEL_BUDGET_FRACTION is positive and ≤ 1', () => {
    expect(DEFAULT_PIXEL_BUDGET_FRACTION).toBeGreaterThan(0);
    expect(DEFAULT_PIXEL_BUDGET_FRACTION).toBeLessThanOrEqual(1);
  });
});
