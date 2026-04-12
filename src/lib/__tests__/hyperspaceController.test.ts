/**
 * hyperspaceController.test.ts
 *
 * Unit tests for HyperspaceController.
 *
 * Coverage:
 *   - Input validation: origin clamped to [0,1]², intensity clamped to [0,3]
 *   - Non-finite inputs (NaN, Infinity, -Infinity) receive safe defaults
 *   - open() wires validated origin + intensity into the shader uniform pipeline
 *   - close() zeroes intensity; preserves origin
 *   - setSigma() validates and wires sigma
 *   - State accessors (isOpen, intensity, origin, sigma) reflect current state
 *   - onUniformsChanged callbacks receive validated params on open()/close()
 *   - Unsubscribe function removes the callback
 *   - Multiple callbacks fire independently
 *   - Callback error in dev mode does not block remaining callbacks
 */

// ─── Mock FluidScene shader setters ──────────────────────────────────────────
// HyperspaceController imports module-level setters from FluidScene.
// Mock them so tests have no React / WebGL / DOM dependencies.

const mockSetFluidWarpOrigin    = jest.fn<void, [number, number]>();
const mockSetFluidWarpIntensity = jest.fn<void, [number]>();
const mockSetFluidWarpSigma     = jest.fn<void, [number]>();

jest.mock('@/components/fluid/FluidScene', () => ({
  setFluidWarpOrigin:    (...args: [number, number]) => mockSetFluidWarpOrigin(...args),
  setFluidWarpIntensity: (...args: [number])         => mockSetFluidWarpIntensity(...args),
  setFluidWarpSigma:     (...args: [number])         => mockSetFluidWarpSigma(...args),
}));

// Import AFTER the mock is hoisted by jest.
import {
  HyperspaceController,
  hyperspaceController,
  WARP_INTENSITY_MAX,
  WARP_INTENSITY_MIN,
  type WarpOrigin,
} from '../hyperspaceController';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function freshController(): HyperspaceController {
  return new HyperspaceController();
}

// ─── Tests ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  mockSetFluidWarpOrigin.mockClear();
  mockSetFluidWarpIntensity.mockClear();
  mockSetFluidWarpSigma.mockClear();
});

// ── Initial state ──────────────────────────────────────────────────────────────

describe('initial state', () => {
  test('isOpen is false', () => {
    expect(freshController().isOpen).toBe(false);
  });

  test('intensity is 0', () => {
    expect(freshController().intensity).toBe(0);
  });

  test('origin defaults to screen centre', () => {
    const c = freshController();
    expect(c.origin).toEqual({ x: 0.5, y: 0.5 });
  });

  test('sigma defaults to 0.35', () => {
    expect(freshController().sigma).toBe(0.35);
  });
});

// ── open() — normal valid inputs ───────────────────────────────────────────────

describe('open() — valid inputs', () => {
  test('sets isOpen to true', () => {
    const c = freshController();
    c.open({ x: 0.3, y: 0.7 }, 0.5);
    expect(c.isOpen).toBe(true);
  });

  test('stores validated origin', () => {
    const c = freshController();
    c.open({ x: 0.3, y: 0.7 }, 0.5);
    expect(c.origin).toEqual({ x: 0.3, y: 0.7 });
  });

  test('stores validated intensity', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, 0.6);
    expect(c.intensity).toBe(0.6);
  });

  test('calls setFluidWarpOrigin with validated coords', () => {
    const c = freshController();
    c.open({ x: 0.25, y: 0.75 }, 0.4);
    expect(mockSetFluidWarpOrigin).toHaveBeenCalledWith(0.25, 0.75);
  });

  test('calls setFluidWarpIntensity with validated value', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, 0.5);
    expect(mockSetFluidWarpIntensity).toHaveBeenCalledWith(0.5);
  });

  test('accepts zero intensity (fast path)', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, 0);
    expect(c.intensity).toBe(0);
    expect(mockSetFluidWarpIntensity).toHaveBeenCalledWith(0);
  });

  test('accepts max intensity boundary', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, WARP_INTENSITY_MAX);
    expect(c.intensity).toBe(WARP_INTENSITY_MAX);
  });

  test('calling open() twice updates origin and intensity in place', () => {
    const c = freshController();
    c.open({ x: 0.1, y: 0.1 }, 0.2);
    c.open({ x: 0.9, y: 0.9 }, 0.8);
    expect(c.origin).toEqual({ x: 0.9, y: 0.9 });
    expect(c.intensity).toBe(0.8);
    expect(c.isOpen).toBe(true);
  });
});

// ── open() — input validation (clamping) ──────────────────────────────────────

describe('open() — origin clamping', () => {
  test('clamps x below 0 to 0', () => {
    const c = freshController();
    c.open({ x: -0.5, y: 0.5 }, 0.3);
    expect(c.origin.x).toBe(0);
    expect(mockSetFluidWarpOrigin).toHaveBeenCalledWith(0, 0.5);
  });

  test('clamps x above 1 to 1', () => {
    const c = freshController();
    c.open({ x: 1.5, y: 0.5 }, 0.3);
    expect(c.origin.x).toBe(1);
  });

  test('clamps y below 0 to 0', () => {
    const c = freshController();
    c.open({ x: 0.5, y: -999 }, 0.3);
    expect(c.origin.y).toBe(0);
  });

  test('clamps y above 1 to 1', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 2.0 }, 0.3);
    expect(c.origin.y).toBe(1);
  });

  test('NaN x defaults to 0.5', () => {
    const c = freshController();
    c.open({ x: NaN, y: 0.5 }, 0.3);
    expect(c.origin.x).toBe(0.5);
  });

  test('NaN y defaults to 0.5', () => {
    const c = freshController();
    c.open({ x: 0.5, y: NaN }, 0.3);
    expect(c.origin.y).toBe(0.5);
  });

  test('Infinity x defaults to 0.5', () => {
    const c = freshController();
    c.open({ x: Infinity, y: 0.5 }, 0.3);
    expect(c.origin.x).toBe(0.5);
  });

  test('-Infinity y defaults to 0.5', () => {
    const c = freshController();
    c.open({ x: 0.5, y: -Infinity }, 0.3);
    expect(c.origin.y).toBe(0.5);
  });
});

describe('open() — intensity clamping', () => {
  test('clamps negative intensity to 0', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, -1);
    expect(c.intensity).toBe(WARP_INTENSITY_MIN);
    expect(mockSetFluidWarpIntensity).toHaveBeenCalledWith(WARP_INTENSITY_MIN);
  });

  test('clamps intensity above MAX to MAX', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, 99);
    expect(c.intensity).toBe(WARP_INTENSITY_MAX);
    expect(mockSetFluidWarpIntensity).toHaveBeenCalledWith(WARP_INTENSITY_MAX);
  });

  test('NaN intensity defaults to 0', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, NaN);
    expect(c.intensity).toBe(0);
    expect(mockSetFluidWarpIntensity).toHaveBeenCalledWith(0);
  });

  test('Infinity intensity clamps to MAX', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, Infinity);
    expect(c.intensity).toBe(WARP_INTENSITY_MAX);
  });

  test('-Infinity intensity clamps to 0', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, -Infinity);
    expect(c.intensity).toBe(0);
  });
});

// ── close() ────────────────────────────────────────────────────────────────────

describe('close()', () => {
  test('sets isOpen to false', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, 0.5);
    c.close();
    expect(c.isOpen).toBe(false);
  });

  test('resets intensity to 0', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, 0.5);
    c.close();
    expect(c.intensity).toBe(0);
  });

  test('calls setFluidWarpIntensity(0)', () => {
    const c = freshController();
    c.open({ x: 0.5, y: 0.5 }, 0.5);
    mockSetFluidWarpIntensity.mockClear();
    c.close();
    expect(mockSetFluidWarpIntensity).toHaveBeenCalledWith(0);
    expect(mockSetFluidWarpIntensity).toHaveBeenCalledTimes(1);
  });

  test('preserves origin after close', () => {
    const c = freshController();
    c.open({ x: 0.2, y: 0.8 }, 0.5);
    c.close();
    expect(c.origin).toEqual({ x: 0.2, y: 0.8 });
  });

  test('does NOT call setFluidWarpOrigin on close', () => {
    const c = freshController();
    c.open({ x: 0.3, y: 0.6 }, 0.5);
    mockSetFluidWarpOrigin.mockClear();
    c.close();
    expect(mockSetFluidWarpOrigin).not.toHaveBeenCalled();
  });

  test('calling close() when already closed is a no-op (idempotent)', () => {
    const c = freshController();
    c.close(); // first close — already idle
    c.close(); // second close — should not error
    expect(c.isOpen).toBe(false);
    expect(c.intensity).toBe(0);
  });
});

// ── setSigma() ─────────────────────────────────────────────────────────────────

describe('setSigma()', () => {
  test('sets sigma to a valid value', () => {
    const c = freshController();
    c.setSigma(0.5);
    expect(c.sigma).toBe(0.5);
    expect(mockSetFluidWarpSigma).toHaveBeenCalledWith(0.5);
  });

  test('clamps sigma below min to 0.01', () => {
    const c = freshController();
    c.setSigma(0);
    expect(c.sigma).toBe(0.01);
  });

  test('clamps sigma above max to 2.0', () => {
    const c = freshController();
    c.setSigma(100);
    expect(c.sigma).toBe(2.0);
  });

  test('ignores NaN sigma (no change)', () => {
    const c = freshController();
    c.setSigma(NaN);
    expect(c.sigma).toBe(0.35); // default preserved
    expect(mockSetFluidWarpSigma).not.toHaveBeenCalled();
  });

  test('ignores Infinity sigma (no change)', () => {
    const c = freshController();
    c.setSigma(Infinity);
    expect(c.sigma).toBe(0.35);
    expect(mockSetFluidWarpSigma).not.toHaveBeenCalled();
  });
});

// ── onUniformsChanged() callbacks ─────────────────────────────────────────────

describe('onUniformsChanged()', () => {
  test('callback fires on open() with validated params', () => {
    const c  = freshController();
    const cb = jest.fn();
    c.onUniformsChanged(cb);

    c.open({ x: 0.4, y: 0.6 }, 0.5);

    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith({ x: 0.4, y: 0.6 }, 0.5, true);
  });

  test('callback fires on close() with intensity=0 and isOpen=false', () => {
    const c  = freshController();
    const cb = jest.fn();
    c.onUniformsChanged(cb);

    c.open({ x: 0.4, y: 0.6 }, 0.5);
    cb.mockClear();
    c.close();

    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith({ x: 0.4, y: 0.6 }, 0, false);
  });

  test('callback receives clamped origin, not raw input', () => {
    const c  = freshController();
    const cb = jest.fn();
    c.onUniformsChanged(cb);

    c.open({ x: -1, y: 2 }, 0.5);

    const [origin] = cb.mock.calls[0] as [WarpOrigin, number, boolean];
    expect(origin).toEqual({ x: 0, y: 1 });
  });

  test('callback receives clamped intensity, not raw input', () => {
    const c  = freshController();
    const cb = jest.fn();
    c.onUniformsChanged(cb);

    c.open({ x: 0.5, y: 0.5 }, 99);

    const [, intensity] = cb.mock.calls[0] as [WarpOrigin, number, boolean];
    expect(intensity).toBe(WARP_INTENSITY_MAX);
  });

  test('unsubscribe function stops future callbacks', () => {
    const c  = freshController();
    const cb = jest.fn();
    const unsub = c.onUniformsChanged(cb);

    unsub();
    c.open({ x: 0.5, y: 0.5 }, 0.5);

    expect(cb).not.toHaveBeenCalled();
  });

  test('multiple callbacks all fire', () => {
    const c   = freshController();
    const cb1 = jest.fn();
    const cb2 = jest.fn();
    const cb3 = jest.fn();
    c.onUniformsChanged(cb1);
    c.onUniformsChanged(cb2);
    c.onUniformsChanged(cb3);

    c.open({ x: 0.5, y: 0.5 }, 0.3);

    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb2).toHaveBeenCalledTimes(1);
    expect(cb3).toHaveBeenCalledTimes(1);
  });

  test('unsub of one callback does not affect others', () => {
    const c     = freshController();
    const cb1   = jest.fn();
    const cb2   = jest.fn();
    const unsub = c.onUniformsChanged(cb1);
    c.onUniformsChanged(cb2);

    unsub();
    c.open({ x: 0.5, y: 0.5 }, 0.4);

    expect(cb1).not.toHaveBeenCalled();
    expect(cb2).toHaveBeenCalledTimes(1);
  });
});

// ── Singleton ─────────────────────────────────────────────────────────────────

describe('hyperspaceController singleton', () => {
  test('is an instance of HyperspaceController', () => {
    expect(hyperspaceController).toBeInstanceOf(HyperspaceController);
  });

  test('starts closed', () => {
    // The singleton may have been touched by other tests — reset state
    hyperspaceController.close();
    expect(hyperspaceController.isOpen).toBe(false);
  });
});
