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
    save:       track('save'),
    restore:    track('restore'),
    beginPath:  track('beginPath'),
    arc:        track('arc'),
    arcTo:      track('arcTo'),
    moveTo:     track('moveTo'),
    lineTo:     track('lineTo'),
    closePath:  track('closePath'),
    fill:       track('fill'),
    stroke:     track('stroke'),
    rect:       track('rect'),
    roundRect:  track('roundRect'),
  } as unknown as CanvasRenderingContext2D & { _calls: CallRecord[] };

  (ctx as unknown as { _calls: CallRecord[] })._calls = calls;
  return ctx;
}

function callCount(ctx: { _calls: CallRecord[] }, method: string): number {
  return ctx._calls.filter(c => c.method === method).length;
}

// ─── drawRingLandmark (About / person icon) ───────────────────────────────────

describe('drawRingLandmark()', () => {
  it('does not throw with typical inputs', () => {
    const ctx = makeMockCtx();
    expect(() => drawRingLandmark(ctx, 100, 100, 24)).not.toThrow();
  });

  it('does not throw with radius=0', () => {
    const ctx = makeMockCtx();
    expect(() => drawRingLandmark(ctx, 0, 0, 0)).not.toThrow();
  });

  it('calls beginPath at least once', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'beginPath')).toBeGreaterThanOrEqual(1);
  });

  it('calls arc (head + shoulders)', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24);
    // Expects two arcs: one for head, one for shoulders
    expect(callCount(ctx, 'arc')).toBeGreaterThanOrEqual(2);
  });

  it('calls fill for the head circle', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'fill')).toBeGreaterThanOrEqual(1);
  });

  it('calls stroke for the shoulders', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'stroke')).toBeGreaterThanOrEqual(1);
  });

  it('calls save and restore equally', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'save')).toBe(callCount(ctx, 'restore'));
  });

  it('applies color option to strokeStyle', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24, { color: '#ff0000' });
    const strokeCalls = ctx._calls.filter(c => c.method === 'set strokeStyle');
    expect(strokeCalls.some(c => c.args[0] === '#ff0000')).toBe(true);
  });

  it('applies color option to fillStyle', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24, { color: '#ff0000' });
    const fillCalls = ctx._calls.filter(c => c.method === 'set fillStyle');
    expect(fillCalls.some(c => c.args[0] === '#ff0000')).toBe(true);
  });

  it('applies lineWidth option', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24, { lineWidth: 3 });
    const lwCalls = ctx._calls.filter(c => c.method === 'set lineWidth');
    expect(lwCalls.some(c => c.args[0] === 3)).toBe(true);
  });

  it('restores globalAlpha to 1 after drawing with default options', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('restores globalAlpha when alpha option is provided', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 100, 100, 24, { alpha: 0.5 });
    expect(ctx.globalAlpha).toBe(1);
  });
});

// ─── drawGateLandmark (Work / grid icon) ──────────────────────────────────────

describe('drawGateLandmark()', () => {
  it('does not throw with typical inputs', () => {
    const ctx = makeMockCtx();
    expect(() => drawGateLandmark(ctx, 100, 100, 24)).not.toThrow();
  });

  it('does not throw with radius=0', () => {
    const ctx = makeMockCtx();
    expect(() => drawGateLandmark(ctx, 0, 0, 0)).not.toThrow();
  });

  it('calls fill 9 times (3×3 grid)', () => {
    const ctx = makeMockCtx();
    drawGateLandmark(ctx, 100, 100, 24);
    // 9 cells in the grid — each calls fill() once
    expect(callCount(ctx, 'fill')).toBe(9);
  });

  it('draws 9 cell paths (roundRect or manual arcs each time)', () => {
    const ctx = makeMockCtx();
    drawGateLandmark(ctx, 100, 100, 24);
    // Each cell uses either roundRect (1 call) or manual arc paths.
    // Either way, there should be exactly 9 fill calls.
    expect(callCount(ctx, 'fill')).toBe(9);
  });

  it('calls save and restore equally', () => {
    const ctx = makeMockCtx();
    drawGateLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'save')).toBe(callCount(ctx, 'restore'));
  });

  it('applies color option to fillStyle', () => {
    const ctx = makeMockCtx();
    drawGateLandmark(ctx, 100, 100, 24, { color: '#00ff00' });
    const fillCalls = ctx._calls.filter(c => c.method === 'set fillStyle');
    expect(fillCalls.some(c => c.args[0] === '#00ff00')).toBe(true);
  });

  it('restores globalAlpha after drawing', () => {
    const ctx = makeMockCtx();
    drawGateLandmark(ctx, 100, 100, 24);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('restores globalAlpha when alpha option is provided', () => {
    const ctx = makeMockCtx();
    drawGateLandmark(ctx, 100, 100, 24, { alpha: 0.3 });
    expect(ctx.globalAlpha).toBe(1);
  });
});

// ─── drawBeaconLandmark (Contact / envelope icon) ─────────────────────────────

describe('drawBeaconLandmark()', () => {
  it('does not throw with typical inputs', () => {
    const ctx = makeMockCtx();
    expect(() => drawBeaconLandmark(ctx, 100, 100, 24)).not.toThrow();
  });

  it('does not throw with radius=0', () => {
    const ctx = makeMockCtx();
    expect(() => drawBeaconLandmark(ctx, 0, 0, 0)).not.toThrow();
  });

  it('calls beginPath at least twice (body + flap)', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'beginPath')).toBeGreaterThanOrEqual(2);
  });

  it('calls rect for the envelope body', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'rect')).toBeGreaterThanOrEqual(1);
  });

  it('calls moveTo and lineTo for the V-flap', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'moveTo')).toBeGreaterThanOrEqual(1);
    expect(callCount(ctx, 'lineTo')).toBeGreaterThanOrEqual(2);
  });

  it('calls stroke at least twice (body + flap)', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'stroke')).toBeGreaterThanOrEqual(2);
  });

  it('calls save and restore equally', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24);
    expect(callCount(ctx, 'save')).toBe(callCount(ctx, 'restore'));
  });

  it('applies color option to strokeStyle', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24, { color: '#0000ff' });
    const strokeCalls = ctx._calls.filter(c => c.method === 'set strokeStyle');
    expect(strokeCalls.some(c => c.args[0] === '#0000ff')).toBe(true);
  });

  it('applies lineWidth option', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24, { lineWidth: 2 });
    const lwCalls = ctx._calls.filter(c => c.method === 'set lineWidth');
    expect(lwCalls.some(c => c.args[0] === 2)).toBe(true);
  });

  it('restores globalAlpha after drawing', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('restores globalAlpha when alpha option is provided', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 100, 100, 24, { alpha: 0.7 });
    expect(ctx.globalAlpha).toBe(1);
  });
});

// ─── drawLandmarkShape (generic dispatch) ─────────────────────────────────────

describe('drawLandmarkShape()', () => {
  it('dispatches ring → drawRingLandmark (calls arc ≥2)', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'ring');
    expect(callCount(ctx, 'arc')).toBeGreaterThanOrEqual(2);
  });

  it('dispatches gate → drawGateLandmark (calls fill 9 times)', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'gate');
    expect(callCount(ctx, 'fill')).toBe(9);
  });

  it('dispatches beacon → drawBeaconLandmark (calls rect ≥1)', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'beacon');
    expect(callCount(ctx, 'rect')).toBeGreaterThanOrEqual(1);
  });

  it('passes options through to ring draw', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'ring', { color: '#aabbcc' });
    const strokeCalls = ctx._calls.filter(c => c.method === 'set strokeStyle');
    expect(strokeCalls.some(c => c.args[0] === '#aabbcc')).toBe(true);
  });

  it('passes options through to gate draw', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'gate', { color: '#112233' });
    const fillCalls = ctx._calls.filter(c => c.method === 'set fillStyle');
    expect(fillCalls.some(c => c.args[0] === '#112233')).toBe(true);
  });

  it('passes options through to beacon draw', () => {
    const ctx = makeMockCtx();
    drawLandmarkShape(ctx, 100, 100, 24, 'beacon', { color: '#334455' });
    const strokeCalls = ctx._calls.filter(c => c.method === 'set strokeStyle');
    expect(strokeCalls.some(c => c.args[0] === '#334455')).toBe(true);
  });

  it('does not throw with radius=0 for all shape types', () => {
    const ctx1 = makeMockCtx();
    const ctx2 = makeMockCtx();
    const ctx3 = makeMockCtx();
    expect(() => drawLandmarkShape(ctx1, 0, 0, 0, 'ring')).not.toThrow();
    expect(() => drawLandmarkShape(ctx2, 0, 0, 0, 'gate')).not.toThrow();
    expect(() => drawLandmarkShape(ctx3, 0, 0, 0, 'beacon')).not.toThrow();
  });

  it('handles unknown shapeType without throwing (emits console.warn)', () => {
    const ctx = makeMockCtx();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    // Force an unrecognised value past TypeScript via cast
    expect(() =>
      drawLandmarkShape(ctx, 100, 100, 24, 'unknown' as never)
    ).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(
      '[landmarkShapes] unhandled shapeType:',
      'unknown',
    );
    warnSpy.mockRestore();
  });
});

// ─── Default option values ────────────────────────────────────────────────────

describe('default draw options', () => {
  it('ring uses white (#ffffff) by default', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 50, 50, 16);
    const strokeCalls = ctx._calls.filter(c => c.method === 'set strokeStyle');
    expect(strokeCalls.some(c => c.args[0] === '#ffffff')).toBe(true);
  });

  it('gate uses white (#ffffff) by default', () => {
    const ctx = makeMockCtx();
    drawGateLandmark(ctx, 50, 50, 16);
    const fillCalls = ctx._calls.filter(c => c.method === 'set fillStyle');
    expect(fillCalls.some(c => c.args[0] === '#ffffff')).toBe(true);
  });

  it('beacon uses white (#ffffff) by default', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 50, 50, 16);
    const strokeCalls = ctx._calls.filter(c => c.method === 'set strokeStyle');
    expect(strokeCalls.some(c => c.args[0] === '#ffffff')).toBe(true);
  });

  it('ring default alpha leaves globalAlpha at 1', () => {
    const ctx = makeMockCtx();
    drawRingLandmark(ctx, 50, 50, 16);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('gate default alpha leaves globalAlpha at 1', () => {
    const ctx = makeMockCtx();
    drawGateLandmark(ctx, 50, 50, 16);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('beacon default alpha leaves globalAlpha at 1', () => {
    const ctx = makeMockCtx();
    drawBeaconLandmark(ctx, 50, 50, 16);
    expect(ctx.globalAlpha).toBe(1);
  });
});
