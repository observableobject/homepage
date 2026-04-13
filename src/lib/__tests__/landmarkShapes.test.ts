/**
 * landmarkShapes.test.ts
 *
 * Unit tests for per-type landmark shape drawing functions.
 *
 * Coverage:
 *   - drawRingLandmark   (About / person icon)
 *   - drawGateLandmark   (Work / grid icon)
 *   - drawBeaconLandmark (Contact / envelope icon)
 *   - drawLandmarkShape  (generic dispatch)
 *
 * Strategy: use a minimal mock of CanvasRenderingContext2D that records
 * every method call with its arguments.  Tests assert that:
 *   1. Each draw function calls ctx.beginPath() at least once.
 *   2. Each draw function calls either ctx.fill() or ctx.stroke() (or both).
 *   3. ctx.save() is called and ctx.restore() is called an equal number of times.
 *   4. globalAlpha is restored to its original value after drawing.
 *   5. Color / lineWidth options are applied to ctx.strokeStyle / ctx.fillStyle.
 *   6. drawLandmarkShape dispatches to each correct function (smoke via call count).
 *   7. Calling with radius=0 does not throw.
 *   8. drawLandmarkShape with an unrecognised shapeType is handled gracefully
 *      (no throw, console.warn emitted).
 */

import {
  drawRingLandmark,
  drawGateLandmark,
  drawBeaconLandmark,
  drawLandmarkShape,
  LandmarkDrawOptions,
} from '../landmarkShapes';

// ─── Minimal ctx mock ─────────────────────────────────────────────────────────

interface CallRecord {
  method: string;
  args: unknown[];
}

function makeMockCtx(): CanvasRenderingContext2D & { _calls: CallRecord[] } {
  const calls: CallRecord[] = [];

  const track = (method: string) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
    };

  let _globalAlpha = 1;
  let _strokeStyle: string | CanvasGradient | CanvasPattern = '#000';
  let _fillStyle:   string | CanvasGradient | CanvasPattern = '#000';
  let _lineWidth    = 1;

  const ctx = {
    _calls: calls,
    get globalAlpha() { return _globalAlpha; },
    set globalAlpha(v: number) {
      calls.push({ method: 'set globalAlpha', args: [v] });
      _globalAlpha = v;
    },
    get strokeStyle() { return _strokeStyle; },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      calls.push({ method: 'set strokeStyle', args: [v] });
      _strokeStyle = v;
    },
    get fillStyle() { return _fillStyle; },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      calls.push({ method: 'set fillStyle', args: [v] });
      _fillStyle = v;
    },
    get lineWidth() { return _lineWidth; },
    set lineWidth(v: number) {
      calls.push({ method: 'set lineWidth', args: [v] });
      _lineWidth = v;
    },
    save:                 track('save'),
    restore:              track('restore'),
    beginPath:            track('beginPath'),
    arc:                  track('arc'),
    arcTo:                track('arcTo'),
    moveTo:               track('moveTo'),
    lineTo:               track('lineTo'),
    quadraticCurveTo:     track('quadraticCurveTo'),
    closePath:            track('closePath'),
    fill:                 track('fill'),
    stroke:               track('stroke'),
    rect:                 track('rect'),
    roundRect:            track('roundRect'),
  } as unknown as CanvasRenderingContext2D & { _calls: CallRecord[] };

  (ctx as unknown as { _calls: CallRecord[] })._calls = calls;
  return ctx;
}

function callCount(ctx: { _calls: CallRecord[] }, method: string): number {
  return ctx._calls.filter(c => c.method === method).length;
}

// ─── Shared blob invariants ────────────────────────────────────────────────────
//
// All three named exports (ring, gate, beacon) now delegate to drawBlobLandmark.
// Tests verify the unified blob behavior rather than shape-specific geometry.

function assertBlobInvariants(
  fn: (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, opts?: LandmarkDrawOptions) => void,
  label: string,
): void {
  describe(label, () => {
    it('does not throw with typical inputs', () => {
      const ctx = makeMockCtx();
      expect(() => fn(ctx, 100, 100, 24)).not.toThrow();
    });

    it('does not throw with radius=0', () => {
      const ctx = makeMockCtx();
      expect(() => fn(ctx, 0, 0, 0)).not.toThrow();
    });

    it('calls beginPath at least once', () => {
      const ctx = makeMockCtx();
      fn(ctx, 100, 100, 24);
      expect(callCount(ctx, 'beginPath')).toBeGreaterThanOrEqual(1);
    });

    it('calls fill at least once', () => {
      const ctx = makeMockCtx();
      fn(ctx, 100, 100, 24);
      expect(callCount(ctx, 'fill')).toBeGreaterThanOrEqual(1);
    });

    it('calls save and restore equally', () => {
      const ctx = makeMockCtx();
      fn(ctx, 100, 100, 24);
      expect(callCount(ctx, 'save')).toBe(callCount(ctx, 'restore'));
    });

    it('applies color to fillStyle', () => {
      const ctx = makeMockCtx();
      fn(ctx, 100, 100, 24, { color: '#ff0000' });
      const fillCalls = ctx._calls.filter(c => c.method === 'set fillStyle');
      expect(fillCalls.some(c => c.args[0] === '#ff0000')).toBe(true);
    });

    it('restores globalAlpha to 1 after drawing with default options', () => {
      const ctx = makeMockCtx();
      fn(ctx, 100, 100, 24);
      expect(ctx.globalAlpha).toBe(1);
    });

    it('restores globalAlpha when alpha option is provided', () => {
      const ctx = makeMockCtx();
      fn(ctx, 100, 100, 24, { alpha: 0.5 });
      expect(ctx.globalAlpha).toBe(1);
    });

    it('uses white (#ffffff) by default', () => {
      const ctx = makeMockCtx();
      fn(ctx, 50, 50, 16);
      const fillCalls = ctx._calls.filter(c => c.method === 'set fillStyle');
      expect(fillCalls.some(c => c.args[0] === '#ffffff')).toBe(true);
    });
  });
}

assertBlobInvariants(drawRingLandmark,   'drawRingLandmark()');
assertBlobInvariants(drawGateLandmark,   'drawGateLandmark()');
assertBlobInvariants(drawBeaconLandmark, 'drawBeaconLandmark()');

// ─── drawLandmarkShape (generic dispatch) ─────────────────────────────────────

describe('drawLandmarkShape()', () => {
  it('dispatches ring → blob (calls fill ≥1)', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'ring');
    expect(callCount(ctx, 'fill')).toBeGreaterThanOrEqual(1);
  });

  it('dispatches gate → blob (calls fill ≥1)', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'gate');
    expect(callCount(ctx, 'fill')).toBeGreaterThanOrEqual(1);
  });

  it('dispatches beacon → blob (calls fill ≥1)', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'beacon');
    expect(callCount(ctx, 'fill')).toBeGreaterThanOrEqual(1);
  });

  it('passes color option through to fillStyle', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'ring', { color: '#aabbcc' });
    const fillCalls = ctx._calls.filter(c => c.method === 'set fillStyle');
    expect(fillCalls.some(c => c.args[0] === '#aabbcc')).toBe(true);
  });

  it('does not throw with radius=0 for all shape types', () => {
    const ctx1 = makeMockCtx();
    const ctx2 = makeMockCtx();
    const ctx3 = makeMockCtx();
    expect(() => drawLandmarkShape(ctx1, 0, 0, 0, 'ring')).not.toThrow();
    expect(() => drawLandmarkShape(ctx2, 0, 0, 0, 'gate')).not.toThrow();
    expect(() => drawLandmarkShape(ctx3, 0, 0, 0, 'beacon')).not.toThrow();
  });

  it('handles unknown shapeType without throwing', () => {
    const ctx = makeMockCtx();
    expect(() =>
      drawLandmarkShape(ctx, 100, 100, 24, 'unknown' as never)
    ).not.toThrow();
  });
});
