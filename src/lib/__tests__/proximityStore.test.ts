/**
 * proximityStore.test.ts
 *
 * Tests for the rocket-to-landmark proximity detection system.
 *
 * The proximity store is driven by `tickProximity(rx, ry)` calls that simulate
 * the rocket being at a given UV position.  Tests mock `sectorTransitionStore`
 * so the current sector can be controlled without running a full game loop.
 */

import {
  tickProximity,
  subscribeProximity,
  subscribeDockReady,
  subscribeDockClear,
  getDockReadyKey,
  setMobileMode,
  getEffectiveThreshold,
  _resetProximityStore,
  DOCK_THRESHOLD_UV,
  LANDMARK_CENTER_UV,
  type ProximityTickState,
} from '../proximityStore';
import {
  DOCK_THRESHOLD_DESKTOP_UV,
  DOCK_THRESHOLD_MOBILE_UV,
  DOCK_THRESHOLD_MOBILE_MULTIPLIER,
} from '../proximityConstants';
import type { ContentSectorKey } from '../sectorSeed';
import { LANDMARK_CONFIG } from '../landmarkConfig';

// ─── Mock sectorTransitionStore ───────────────────────────────────────────────

// We need to control which sector the "rocket" is currently in without
// running a real game loop.  Jest module mocking lets us override
// getCurrentSector() per test.
let _mockCol = 2; // HOME_SECTOR defaults
let _mockRow = 2;

jest.mock('../sectorTransitionStore', () => ({
  getCurrentSector: () => [_mockCol, _mockRow] as const,
  emitSectorEntry:  jest.fn(),
  subscribeSectorEntry: jest.fn(() => jest.fn()),
}));

// Helper — place the mock current sector at a specific landmark's position.
function goToSector(key: ContentSectorKey): void {
  _mockCol = LANDMARK_CONFIG[key].col;
  _mockRow = LANDMARK_CONFIG[key].row;
}

// Helper — move to HOME_SECTOR (no landmark).
function goHome(): void {
  _mockCol = 2; // HOME_SECTOR[0]
  _mockRow = 2; // HOME_SECTOR[1]
}

// ─── Test setup / teardown ────────────────────────────────────────────────────

beforeEach(() => {
  _resetProximityStore();
  goHome();
});

afterEach(() => {
  _resetProximityStore();
});

// ─── getDockReadyKey — initial state ─────────────────────────────────────────

describe('getDockReadyKey', () => {
  it('returns null before any tick is run', () => {
    expect(getDockReadyKey()).toBeNull();
  });

  it('returns null when rocket is at home sector (no landmarks)', () => {
    goHome();
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBeNull();
  });
});

// ─── subscribeProximity — per-frame tick events ───────────────────────────────

describe('subscribeProximity', () => {
  it('does not fire when landmark is in a different sector', () => {
    goHome(); // home has no landmark
    const received: ProximityTickState[] = [];
    subscribeProximity((s) => received.push(s));
    tickProximity(0.5, 0.5);
    expect(received).toHaveLength(0);
  });

  it('fires once per tick when the landmark is in the current sector', () => {
    goToSector('about');
    const received: ProximityTickState[] = [];
    subscribeProximity((s) => {
      if (s.key === 'about') received.push(s);
    });
    tickProximity(0.5, 0.5); // at landmark centre
    tickProximity(0.5, 0.5);
    expect(received).toHaveLength(2);
  });

  it('reports correct distance when rocket is at landmark centre', () => {
    goToSector('work');
    const received: ProximityTickState[] = [];
    subscribeProximity((s) => { if (s.key === 'work') received.push(s); });
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV);
    expect(received[0].distance).toBeCloseTo(0, 5);
  });

  it('reports correct distance for a known offset from centre', () => {
    goToSector('contact');
    const received: ProximityTickState[] = [];
    subscribeProximity((s) => { if (s.key === 'contact') received.push(s); });
    // Rocket 0.1 UV units above centre
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV + 0.1);
    expect(received[0].distance).toBeCloseTo(0.1, 5);
  });

  it('sets dockReady=true when distance < DOCK_THRESHOLD_UV', () => {
    goToSector('about');
    const received: ProximityTickState[] = [];
    subscribeProximity((s) => { if (s.key === 'about') received.push(s); });
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // distance = 0
    expect(received[0].dockReady).toBe(true);
  });

  it('sets dockReady=false when distance >= DOCK_THRESHOLD_UV', () => {
    goToSector('about');
    const received: ProximityTickState[] = [];
    subscribeProximity((s) => { if (s.key === 'about') received.push(s); });
    // Place rocket beyond the threshold — diagonal corner is ~0.707 UV
    tickProximity(0.0, 0.0);
    expect(received[0].dockReady).toBe(false);
    expect(received[0].distance).toBeGreaterThan(DOCK_THRESHOLD_UV);
  });

  it('unsubscribe stops callbacks', () => {
    goToSector('work');
    const received: ProximityTickState[] = [];
    const unsub = subscribeProximity((s) => received.push(s));
    tickProximity(0.5, 0.5);
    unsub();
    tickProximity(0.5, 0.5);
    expect(received).toHaveLength(1);
  });
});

// ─── subscribeDockReady — threshold-enter edge event ─────────────────────────

describe('subscribeDockReady', () => {
  it('fires once when rocket enters the dock threshold', () => {
    goToSector('about');
    const keys: ContentSectorKey[] = [];
    subscribeDockReady((k) => keys.push(k));

    // First tick: outside threshold
    tickProximity(0.0, 0.0);
    expect(keys).toHaveLength(0);

    // Second tick: inside threshold (at centre)
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toBe('about');
  });

  it('does NOT fire again while rocket stays inside threshold', () => {
    goToSector('about');
    const keys: ContentSectorKey[] = [];
    subscribeDockReady((k) => keys.push(k));

    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // enter
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // still inside
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // still inside
    expect(keys).toHaveLength(1); // only one enter event
  });

  it('fires again after rocket exits and re-enters', () => {
    goToSector('contact');
    const keys: ContentSectorKey[] = [];
    subscribeDockReady((k) => keys.push(k));

    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // enter
    tickProximity(0.0, 0.0);                               // exit
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // re-enter
    expect(keys).toHaveLength(2);
  });

  it('emits correct key for each landmark', () => {
    const keys: ContentSectorKey[] = [];
    subscribeDockReady((k) => keys.push(k));

    goToSector('work');
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV);
    _resetProximityStore();

    // Re-subscribe after reset
    subscribeDockReady((k) => keys.push(k));
    goToSector('contact');
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV);

    expect(keys).toContain('work');
    expect(keys).toContain('contact');
  });

  it('does not fire when landmark is in a different sector', () => {
    goHome(); // not a content sector
    const keys: ContentSectorKey[] = [];
    subscribeDockReady((k) => keys.push(k));
    tickProximity(0.5, 0.5);
    expect(keys).toHaveLength(0);
  });

  it('unsubscribe stops dock-ready callbacks', () => {
    goToSector('work');
    const keys: ContentSectorKey[] = [];
    const unsub = subscribeDockReady((k) => keys.push(k));

    tickProximity(0.0, 0.0);  // outside — no event
    unsub();
    tickProximity(0.5, 0.5);  // inside — but already unsubscribed
    expect(keys).toHaveLength(0);
  });
});

// ─── subscribeDockClear — threshold-exit edge event ──────────────────────────

describe('subscribeDockClear', () => {
  it('fires once when rocket exits the dock threshold', () => {
    goToSector('about');
    const keys: ContentSectorKey[] = [];
    subscribeDockClear((k) => keys.push(k));

    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // enter (no clear yet)
    tickProximity(0.0, 0.0);                               // exit → clear
    expect(keys).toHaveLength(1);
    expect(keys[0]).toBe('about');
  });

  it('fires when rocket leaves the landmark sector (sector change)', () => {
    goToSector('about');
    const keys: ContentSectorKey[] = [];
    subscribeDockClear((k) => keys.push(k));

    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // enter
    goHome();                                               // move to different sector
    tickProximity(0.5, 0.5);                               // tick in home → clear fires
    expect(keys).toHaveLength(1);
    expect(keys[0]).toBe('about');
  });

  it('does NOT fire again while rocket stays outside threshold', () => {
    goToSector('work');
    const keys: ContentSectorKey[] = [];
    subscribeDockClear((k) => keys.push(k));

    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // enter
    tickProximity(0.0, 0.0);                               // exit → clear (1st)
    tickProximity(0.0, 0.0);                               // still outside
    tickProximity(0.0, 0.0);                               // still outside
    expect(keys).toHaveLength(1);
  });

  it('unsubscribe stops dock-clear callbacks', () => {
    goToSector('contact');
    const keys: ContentSectorKey[] = [];
    const unsub = subscribeDockClear((k) => keys.push(k));

    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // enter
    unsub();
    tickProximity(0.0, 0.0); // exit — but listener removed
    expect(keys).toHaveLength(0);
  });
});

// ─── getDockReadyKey — live state reflection ──────────────────────────────────

describe('getDockReadyKey — live state', () => {
  it('returns the key while inside threshold', () => {
    goToSector('work');
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBe('work');
  });

  it('returns null after exiting threshold', () => {
    goToSector('work');
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // enter
    tickProximity(0.0, 0.0);                               // exit
    expect(getDockReadyKey()).toBeNull();
  });

  it('returns null after leaving the sector', () => {
    goToSector('about');
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV); // enter
    goHome();
    tickProximity(0.5, 0.5); // now in home — landmark not in sector
    expect(getDockReadyKey()).toBeNull();
  });
});

// ─── DOCK_THRESHOLD_UV boundary precision ────────────────────────────────────

describe('threshold boundary', () => {
  it('is dock-ready at exactly 0 distance (centre)', () => {
    goToSector('contact');
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBe('contact');
  });

  it('is dock-ready just inside the threshold', () => {
    goToSector('about');
    const justInside = DOCK_THRESHOLD_UV - 0.001;
    // Move rocket to (centre + justInside, centre) — single-axis offset
    tickProximity(LANDMARK_CENTER_UV + justInside, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBe('about');
  });

  it('is NOT dock-ready at exactly the threshold distance', () => {
    goToSector('work');
    // Place rocket at threshold distance along X axis
    tickProximity(LANDMARK_CENTER_UV + DOCK_THRESHOLD_UV, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBeNull();
  });

  it('is NOT dock-ready just outside the threshold', () => {
    goToSector('work');
    const justOutside = DOCK_THRESHOLD_UV + 0.001;
    tickProximity(LANDMARK_CENTER_UV + justOutside, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBeNull();
  });
});

// ─── proximityConstants — exported values ─────────────────────────────────────

describe('proximityConstants', () => {
  it('DOCK_THRESHOLD_DESKTOP_UV equals DOCK_THRESHOLD_UV re-export', () => {
    expect(DOCK_THRESHOLD_DESKTOP_UV).toBe(DOCK_THRESHOLD_UV);
  });

  it('DOCK_THRESHOLD_MOBILE_UV is DESKTOP × MULTIPLIER', () => {
    expect(DOCK_THRESHOLD_MOBILE_UV).toBeCloseTo(
      DOCK_THRESHOLD_DESKTOP_UV * DOCK_THRESHOLD_MOBILE_MULTIPLIER,
      10,
    );
  });

  it('DOCK_THRESHOLD_MOBILE_MULTIPLIER is within 2–3× range', () => {
    expect(DOCK_THRESHOLD_MOBILE_MULTIPLIER).toBeGreaterThanOrEqual(2);
    expect(DOCK_THRESHOLD_MOBILE_MULTIPLIER).toBeLessThanOrEqual(3);
  });
});

// ─── getEffectiveThreshold — platform-aware value ─────────────────────────────

describe('getEffectiveThreshold', () => {
  it('returns desktop threshold by default', () => {
    expect(getEffectiveThreshold()).toBe(DOCK_THRESHOLD_DESKTOP_UV);
  });

  it('returns mobile threshold after setMobileMode(true)', () => {
    setMobileMode(true);
    expect(getEffectiveThreshold()).toBe(DOCK_THRESHOLD_MOBILE_UV);
  });

  it('returns desktop threshold after setMobileMode(false)', () => {
    setMobileMode(true);
    setMobileMode(false);
    expect(getEffectiveThreshold()).toBe(DOCK_THRESHOLD_DESKTOP_UV);
  });

  it('mobile threshold is 2–3× the desktop threshold', () => {
    const ratio = DOCK_THRESHOLD_MOBILE_UV / DOCK_THRESHOLD_DESKTOP_UV;
    expect(ratio).toBeGreaterThanOrEqual(2);
    expect(ratio).toBeLessThanOrEqual(3);
  });
});

// ─── setMobileMode — platform-aware dock detection ───────────────────────────

describe('setMobileMode', () => {
  it('_resetProximityStore resets mobile mode to false', () => {
    setMobileMode(true);
    _resetProximityStore();
    expect(getEffectiveThreshold()).toBe(DOCK_THRESHOLD_DESKTOP_UV);
  });

  it('mobile mode: dock-ready at desktop-threshold offset (would be false on desktop)', () => {
    setMobileMode(true);
    goToSector('about');

    // Place rocket at 1.5× desktop threshold — inside mobile radius, outside desktop
    const offset = DOCK_THRESHOLD_DESKTOP_UV * 1.5;
    tickProximity(LANDMARK_CENTER_UV + offset, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBe('about');
  });

  it('desktop mode: NOT dock-ready at same 1.5× desktop threshold offset', () => {
    setMobileMode(false);
    goToSector('about');

    const offset = DOCK_THRESHOLD_DESKTOP_UV * 1.5;
    tickProximity(LANDMARK_CENTER_UV + offset, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBeNull();
  });

  it('mobile mode: dock-ready fires once on threshold entry (same edge semantics)', () => {
    setMobileMode(true);
    goToSector('work');
    const keys: ContentSectorKey[] = [];
    subscribeDockReady((k) => keys.push(k));

    // Outside mobile threshold
    tickProximity(0.0, 0.0);
    expect(keys).toHaveLength(0);

    // Inside mobile threshold (at centre)
    tickProximity(LANDMARK_CENTER_UV, LANDMARK_CENTER_UV);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toBe('work');
  });

  it('mobile mode: NOT dock-ready just outside mobile threshold', () => {
    setMobileMode(true);
    goToSector('contact');

    const justOutside = DOCK_THRESHOLD_MOBILE_UV + 0.001;
    tickProximity(LANDMARK_CENTER_UV + justOutside, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBeNull();
  });

  it('mobile mode: dock-ready just inside mobile threshold', () => {
    setMobileMode(true);
    goToSector('contact');

    const justInside = DOCK_THRESHOLD_MOBILE_UV - 0.001;
    tickProximity(LANDMARK_CENTER_UV + justInside, LANDMARK_CENTER_UV);
    expect(getDockReadyKey()).toBe('contact');
  });

  it('ProximityTickState.dockReady reflects mobile threshold', () => {
    setMobileMode(true);
    goToSector('work');
    const states: ProximityTickState[] = [];
    subscribeProximity((s) => { if (s.key === 'work') states.push(s); });

    // At 1.5× desktop — inside mobile, outside desktop
    const offset = DOCK_THRESHOLD_DESKTOP_UV * 1.5;
    tickProximity(LANDMARK_CENTER_UV + offset, LANDMARK_CENTER_UV);
    expect(states[0].dockReady).toBe(true);
  });
});
