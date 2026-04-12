/**
 * radarArrows.test.ts
 *
 * Unit tests for radar arrow direction math.
 *
 * Coverage:
 *   - computeRadarArrows returns one entry per content sector
 *   - atDestination = true when rocket is in the content sector
 *   - dx / dy use shortest-path wrapped deltas (not raw difference)
 *   - angle = atan2(dy, dx) in screen-space convention
 *   - distance is Euclidean magnitude of [dx, dy]
 *   - Wraparound: shortest path taken on 5×5 grid
 *   - Home sector [2,2] → all three content sectors have distinct directions
 *   - Cardinal directions from home sector are correct
 */

import { computeRadarArrows } from '../radarArrows';
import { CONTENT_SECTORS, HOME_SECTOR, GRID_COLS, GRID_ROWS } from '../sectorSeed';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const HOME_COL = HOME_SECTOR[0]; // 2
const HOME_ROW = HOME_SECTOR[1]; // 2

function arrowFor(key: keyof typeof CONTENT_SECTORS, col: number, row: number) {
  return computeRadarArrows(col, row).find((a) => a.key === key)!;
}

// ─── Return shape ─────────────────────────────────────────────────────────────

describe('computeRadarArrows — return shape', () => {
  it('returns exactly 3 entries (one per content sector)', () => {
    const arrows = computeRadarArrows(HOME_COL, HOME_ROW);
    expect(arrows).toHaveLength(3);
  });

  it('contains entries for about, work, and contact', () => {
    const arrows = computeRadarArrows(HOME_COL, HOME_ROW);
    const keys = arrows.map((a) => a.key);
    expect(keys).toContain('about');
    expect(keys).toContain('work');
    expect(keys).toContain('contact');
  });

  it('entries have required fields: key, angle, distance, atDestination, dx, dy', () => {
    const arrows = computeRadarArrows(HOME_COL, HOME_ROW);
    for (const a of arrows) {
      expect(typeof a.key).toBe('string');
      expect(typeof a.angle).toBe('number');
      expect(typeof a.distance).toBe('number');
      expect(typeof a.atDestination).toBe('boolean');
      expect(typeof a.dx).toBe('number');
      expect(typeof a.dy).toBe('number');
    }
  });
});

// ─── At-destination detection ────────────────────────────────────────────────

describe('computeRadarArrows — atDestination', () => {
  it('about arrow: atDestination=true when at about sector [0,2]', () => {
    const [ac, ar] = CONTENT_SECTORS.about;
    const a = arrowFor('about', ac, ar);
    expect(a.atDestination).toBe(true);
  });

  it('about arrow: atDestination=false when NOT at about sector', () => {
    const a = arrowFor('about', HOME_COL, HOME_ROW);
    expect(a.atDestination).toBe(false);
  });

  it('work arrow: atDestination=true when at work sector [4,2]', () => {
    const [wc, wr] = CONTENT_SECTORS.work;
    const a = arrowFor('work', wc, wr);
    expect(a.atDestination).toBe(true);
  });

  it('contact arrow: atDestination=true when at contact sector [2,0]', () => {
    const [cc, cr] = CONTENT_SECTORS.contact;
    const a = arrowFor('contact', cc, cr);
    expect(a.atDestination).toBe(true);
  });

  it('at destination: dx=0 and dy=0', () => {
    const [ac, ar] = CONTENT_SECTORS.about;
    const a = arrowFor('about', ac, ar);
    expect(a.dx).toBe(0);
    expect(a.dy).toBe(0);
  });

  it('at destination: distance=0', () => {
    const [ac, ar] = CONTENT_SECTORS.about;
    const a = arrowFor('about', ac, ar);
    expect(a.distance).toBe(0);
  });

  it('at destination: angle=0 (safe fallback)', () => {
    const [ac, ar] = CONTENT_SECTORS.about;
    const a = arrowFor('about', ac, ar);
    expect(a.angle).toBe(0);
  });
});

// ─── Cardinal directions from home [2,2] ─────────────────────────────────────
//
// Grid layout (col, row):
//   about   [0,2]: 2 columns left of home  → dx=−2, dy=0 → angle=π  (left)
//   work    [4,2]: 2 columns right of home → dx=+2, dy=0 → angle=0  (right)
//   contact [2,0]: 2 rows above home       → dx=0, dy=−2 → angle=−π/2 (up)

describe('computeRadarArrows — cardinal directions from home [2,2]', () => {
  it('about [0,2]: dx=−2 (points left)', () => {
    const a = arrowFor('about', HOME_COL, HOME_ROW);
    expect(a.dx).toBe(-2);
  });

  it('about [0,2]: dy=0', () => {
    const a = arrowFor('about', HOME_COL, HOME_ROW);
    expect(a.dy).toBe(0);
  });

  it('about [0,2]: angle=π (pointing left)', () => {
    const a = arrowFor('about', HOME_COL, HOME_ROW);
    expect(a.angle).toBeCloseTo(Math.PI);
  });

  it('work [4,2]: dx=+2 (points right)', () => {
    const a = arrowFor('work', HOME_COL, HOME_ROW);
    expect(a.dx).toBe(2);
  });

  it('work [4,2]: dy=0', () => {
    const a = arrowFor('work', HOME_COL, HOME_ROW);
    expect(a.dy).toBe(0);
  });

  it('work [4,2]: angle=0 (pointing right)', () => {
    const a = arrowFor('work', HOME_COL, HOME_ROW);
    expect(a.angle).toBeCloseTo(0);
  });

  it('contact [2,0]: dx=0', () => {
    const a = arrowFor('contact', HOME_COL, HOME_ROW);
    expect(a.dx).toBe(0);
  });

  it('contact [2,0]: dy=−2 (points up in screen space)', () => {
    const a = arrowFor('contact', HOME_COL, HOME_ROW);
    expect(a.dy).toBe(-2);
  });

  it('contact [2,0]: angle=−π/2 (pointing up)', () => {
    const a = arrowFor('contact', HOME_COL, HOME_ROW);
    expect(a.angle).toBeCloseTo(-Math.PI / 2);
  });
});

// ─── Distance ─────────────────────────────────────────────────────────────────

describe('computeRadarArrows — distance', () => {
  it('from home: all content sectors at distance √(dx²+dy²)', () => {
    const arrows = computeRadarArrows(HOME_COL, HOME_ROW);
    for (const a of arrows) {
      const expected = Math.sqrt(a.dx * a.dx + a.dy * a.dy);
      expect(a.distance).toBeCloseTo(expected);
    }
  });

  it('from home: about distance = 2 sectors', () => {
    const a = arrowFor('about', HOME_COL, HOME_ROW);
    expect(a.distance).toBeCloseTo(2);
  });

  it('from home: work distance = 2 sectors', () => {
    const a = arrowFor('work', HOME_COL, HOME_ROW);
    expect(a.distance).toBeCloseTo(2);
  });

  it('from home: contact distance = 2 sectors', () => {
    const a = arrowFor('contact', HOME_COL, HOME_ROW);
    expect(a.distance).toBeCloseTo(2);
  });
});

// ─── Shortest-path wraparound ─────────────────────────────────────────────────
//
// On a 5-wide grid, the shortest path from col 4 to col 0 is +1 (wrap right),
// not −4 (go all the way left). These tests verify that the arrow direction
// always uses the shortest route.

describe('computeRadarArrows — shortest-path wraparound', () => {
  // about [0,2]: from col 4 (far right) the short path is +1 wrap, not -4
  it('about from [4,2]: dx=+1 (wrap-right shortest path, not -4)', () => {
    const a = arrowFor('about', 4, 2);
    expect(a.dx).toBe(1);
  });

  it('about from [4,2]: atDestination=false', () => {
    const a = arrowFor('about', 4, 2);
    expect(a.atDestination).toBe(false);
  });

  // work [4,2]: from col 0 (far left) the short path is -1 wrap, not +4
  it('work from [0,2]: dx=−1 (wrap-left shortest path, not +4)', () => {
    const a = arrowFor('work', 0, 2);
    expect(a.dx).toBe(-1);
  });

  // contact [2,0]: from row 4 (bottom) the short path is -1 wrap (row 4 → 0 is 1 step via wrap)
  it('contact from [2,4]: dy=−1 (wrap-up shortest path, not +4... wait)', () => {
    // contact is at row 0. current is at row 4.
    // raw delta = 0 - 4 = -4
    // gridSize = 5, half = 2.5
    // -4 < -2.5 → d = -4 + 5 = +1
    // So shortest path from row 4 to row 0 is +1 (go down one, wrap)
    const a = arrowFor('contact', 2, 4);
    expect(a.dy).toBe(1); // +1 = downward wrap
  });

  it('contact from [2,4]: angle points downward (dy>0)', () => {
    const a = arrowFor('contact', 2, 4);
    // angle = atan2(1, 0) = π/2 (pointing down in screen space)
    expect(a.angle).toBeCloseTo(Math.PI / 2);
  });
});

// ─── From adjacent sector ─────────────────────────────────────────────────────

describe('computeRadarArrows — from adjacent sectors', () => {
  // From [1,2] (one step left of home), about [0,2] is 1 step left
  it('about from [1,2]: dx=−1, dy=0', () => {
    const a = arrowFor('about', 1, 2);
    expect(a.dx).toBe(-1);
    expect(a.dy).toBe(0);
  });

  // From [3,2] (one step right of home), work [4,2] is 1 step right
  it('work from [3,2]: dx=+1, dy=0', () => {
    const a = arrowFor('work', 3, 2);
    expect(a.dx).toBe(1);
    expect(a.dy).toBe(0);
  });

  // From [2,1] (one step above home), contact [2,0] is 1 step above
  it('contact from [2,1]: dx=0, dy=−1', () => {
    const a = arrowFor('contact', 2, 1);
    expect(a.dx).toBe(0);
    expect(a.dy).toBe(-1);
  });
});

// ─── All arrows visible from home ────────────────────────────────────────────

describe('computeRadarArrows — all arrows visible from home', () => {
  it('no arrow is atDestination when at home sector', () => {
    const arrows = computeRadarArrows(HOME_COL, HOME_ROW);
    for (const a of arrows) {
      expect(a.atDestination).toBe(false);
    }
  });

  it('all arrows have non-zero distance from home', () => {
    const arrows = computeRadarArrows(HOME_COL, HOME_ROW);
    for (const a of arrows) {
      expect(a.distance).toBeGreaterThan(0);
    }
  });
});

// ─── Input boundary: wrapped coordinates ─────────────────────────────────────

describe('computeRadarArrows — handles wrapped input coordinates', () => {
  it('current sector [7,2] wraps to [2,2] (same as home)', () => {
    // col 7 mod 5 = 2 — same as home
    const a = arrowFor('about', 7, 2);
    const aHome = arrowFor('about', 2, 2);
    expect(a.dx).toBe(aHome.dx);
    expect(a.dy).toBe(aHome.dy);
  });

  it('current sector [2,7] wraps to [2,2] (same as home)', () => {
    // row 7 mod 5 = 2 — same as home
    const a = arrowFor('contact', 2, 7);
    const aHome = arrowFor('contact', 2, 2);
    expect(a.dx).toBe(aHome.dx);
    expect(a.dy).toBe(aHome.dy);
  });
});
