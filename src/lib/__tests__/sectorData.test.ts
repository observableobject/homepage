/**
 * sectorData.test.ts
 *
 * Unit tests for the full sector initialization pipeline in sectorData.ts.
 *
 * Coverage:
 *   - SectorInfo shape: every expected field is present and typed correctly
 *   - fluidParams embedding: viscosity & turbulence values are valid and
 *     within FLUID_PARAM_RANGES bounds for all 25 sectors
 *   - Determinism: getSectorInfo(col, row) called twice returns structurally
 *     identical objects (repeated construction)
 *   - buildSectorGrid() dimensions and determinism
 *   - Wraparound: out-of-range coordinates resolve to same sector
 *   - Home sector: isHome flag correct, fluidParams valid
 *   - Content sectors: content key correct, fluidParams valid
 *   - Cross-module consistency: fluidParams in SectorInfo matches
 *     deriveFluidParams(col, row) called independently
 */

import {
  getSectorInfo,
  buildSectorGrid,
  GRID_COLS,
  GRID_ROWS,
  HOME_SECTOR,
  CONTENT_SECTORS,
} from '../sectorData';

import {
  deriveFluidParams,
  FLUID_PARAM_RANGES,
} from '../deriveFluidParams';

import { sectorSeed } from '../sectorSeed';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const EPSILON = 1e-12;

function inRange(value: number, min: number, max: number): boolean {
  return value >= min - EPSILON && value <= max + EPSILON;
}

const ALL_COORDS: Array<[number, number]> = [];
for (let r = 0; r < GRID_ROWS; r++) {
  for (let c = 0; c < GRID_COLS; c++) {
    ALL_COORDS.push([c, r]);
  }
}

// ─── SectorInfo Shape ─────────────────────────────────────────────────────────

describe('getSectorInfo — SectorInfo shape', () => {
  it('returns an object with all required fields', () => {
    const info = getSectorInfo(1, 3);
    expect(typeof info.col).toBe('number');
    expect(typeof info.row).toBe('number');
    expect(typeof info.seed).toBe('number');
    expect(typeof info.isHome).toBe('boolean');
    // content is null or a string key
    expect(info.content === null || typeof info.content === 'string').toBe(true);
    expect(typeof info.fluidParams).toBe('object');
  });

  it('fluidParams has viscosity and turbulence fields', () => {
    const info = getSectorInfo(0, 0);
    expect(typeof info.fluidParams.viscosity).toBe('number');
    expect(typeof info.fluidParams.turbulence).toBe('number');
  });

  it('fluidParams has all five FluidParams fields', () => {
    const info = getSectorInfo(3, 4);
    const fp = info.fluidParams;
    expect(typeof fp.viscosity).toBe('number');
    expect(typeof fp.turbulence).toBe('number');
    expect(typeof fp.velocityDissipation).toBe('number');
    expect(typeof fp.densityDissipation).toBe('number');
    expect(typeof fp.buoyancy).toBe('number');
  });

  it('normalises coordinates: col = GRID_COLS wraps to 0', () => {
    const wrapped = getSectorInfo(GRID_COLS, 0);
    expect(wrapped.col).toBe(0);
    expect(wrapped.row).toBe(0);
  });

  it('normalises coordinates: row = GRID_ROWS wraps to 0', () => {
    const wrapped = getSectorInfo(0, GRID_ROWS);
    expect(wrapped.col).toBe(0);
    expect(wrapped.row).toBe(0);
  });

  it('seed matches sectorSeed(col, row)', () => {
    for (const [c, r] of ALL_COORDS) {
      const info = getSectorInfo(c, r);
      expect(info.seed).toBe(sectorSeed(c, r));
    }
  });
});

// ─── Determinism — Repeated Construction ──────────────────────────────────────

describe('getSectorInfo — determinism on repeated construction', () => {
  it('returns structurally identical SectorInfo on two calls for same coords', () => {
    for (const [c, r] of ALL_COORDS) {
      const a = getSectorInfo(c, r);
      const b = getSectorInfo(c, r);
      expect(a).toEqual(b);
    }
  });

  it('fluidParams.viscosity is identical on repeated calls', () => {
    const [c, r] = [3, 1];
    const a = getSectorInfo(c, r);
    const b = getSectorInfo(c, r);
    expect(a.fluidParams.viscosity).toBe(b.fluidParams.viscosity);
  });

  it('fluidParams.turbulence is identical on repeated calls', () => {
    const [c, r] = [0, 4];
    const a = getSectorInfo(c, r);
    const b = getSectorInfo(c, r);
    expect(a.fluidParams.turbulence).toBe(b.fluidParams.turbulence);
  });

  it('all five fluidParams fields are stable across 10 repeated constructions', () => {
    const [c, r] = [2, 0];
    const reference = getSectorInfo(c, r);
    for (let i = 0; i < 10; i++) {
      const copy = getSectorInfo(c, r);
      expect(copy.fluidParams.viscosity).toBe(reference.fluidParams.viscosity);
      expect(copy.fluidParams.turbulence).toBe(reference.fluidParams.turbulence);
      expect(copy.fluidParams.velocityDissipation).toBe(reference.fluidParams.velocityDissipation);
      expect(copy.fluidParams.densityDissipation).toBe(reference.fluidParams.densityDissipation);
      expect(copy.fluidParams.buoyancy).toBe(reference.fluidParams.buoyancy);
    }
  });

  it('non-fluid fields (col, row, seed, isHome, content) are stable', () => {
    const [c, r] = [4, 2];
    const a = getSectorInfo(c, r);
    const b = getSectorInfo(c, r);
    expect(b.col).toBe(a.col);
    expect(b.row).toBe(a.row);
    expect(b.seed).toBe(a.seed);
    expect(b.isHome).toBe(a.isHome);
    expect(b.content).toBe(a.content);
  });
});

// ─── FluidParams Bounds — All 25 Sectors ─────────────────────────────────────

describe('getSectorInfo — fluidParams bounds for all 25 sectors', () => {
  const { viscosity: VISC, turbulence: TURB } = FLUID_PARAM_RANGES;

  test.each(ALL_COORDS)(
    'sector [%i,%i] — viscosity ∈ [min, max]',
    (c, r) => {
      const { fluidParams } = getSectorInfo(c, r);
      expect(inRange(fluidParams.viscosity, VISC.min, VISC.max)).toBe(true);
    },
  );

  test.each(ALL_COORDS)(
    'sector [%i,%i] — turbulence ∈ [min, max]',
    (c, r) => {
      const { fluidParams } = getSectorInfo(c, r);
      expect(inRange(fluidParams.turbulence, TURB.min, TURB.max)).toBe(true);
    },
  );

  test.each(ALL_COORDS)(
    'sector [%i,%i] — velocityDissipation ∈ [min, max]',
    (c, r) => {
      const { fluidParams: fp } = getSectorInfo(c, r);
      const { velocityDissipation: VD } = FLUID_PARAM_RANGES;
      expect(inRange(fp.velocityDissipation, VD.min, VD.max)).toBe(true);
    },
  );

  test.each(ALL_COORDS)(
    'sector [%i,%i] — densityDissipation ∈ [min, max]',
    (c, r) => {
      const { fluidParams: fp } = getSectorInfo(c, r);
      const { densityDissipation: DD } = FLUID_PARAM_RANGES;
      expect(inRange(fp.densityDissipation, DD.min, DD.max)).toBe(true);
    },
  );

  test.each(ALL_COORDS)(
    'sector [%i,%i] — buoyancy ∈ [min, max]',
    (c, r) => {
      const { fluidParams: fp } = getSectorInfo(c, r);
      const { buoyancy: B } = FLUID_PARAM_RANGES;
      expect(inRange(fp.buoyancy, B.min, B.max)).toBe(true);
    },
  );

  it('all 25 viscosity values are finite', () => {
    for (const [c, r] of ALL_COORDS) {
      expect(Number.isFinite(getSectorInfo(c, r).fluidParams.viscosity)).toBe(true);
    }
  });

  it('all 25 turbulence values are finite', () => {
    for (const [c, r] of ALL_COORDS) {
      expect(Number.isFinite(getSectorInfo(c, r).fluidParams.turbulence)).toBe(true);
    }
  });
});

// ─── Cross-Module Consistency ─────────────────────────────────────────────────

describe('getSectorInfo — fluidParams matches deriveFluidParams', () => {
  it('embedded fluidParams equals deriveFluidParams(col, row) for all sectors', () => {
    for (const [c, r] of ALL_COORDS) {
      const info  = getSectorInfo(c, r);
      const standalone = deriveFluidParams(c, r);
      expect(info.fluidParams).toEqual(standalone);
    }
  });

  it('changing sector changes embedded fluidParams', () => {
    const a = getSectorInfo(0, 0);
    const b = getSectorInfo(1, 0);
    // Different sectors must produce different params (hash distribution
    // makes collision negligible for adjacent sectors).
    expect(a.fluidParams).not.toEqual(b.fluidParams);
  });
});

// ─── Wraparound Coordinates ───────────────────────────────────────────────────

describe('getSectorInfo — wraparound coordinate normalisation', () => {
  it('negative col wraps to its positive peer', () => {
    const neg = getSectorInfo(-1, 0);
    const pos = getSectorInfo(GRID_COLS - 1, 0);
    expect(neg).toEqual(pos);
  });

  it('negative row wraps to its positive peer', () => {
    const neg = getSectorInfo(0, -1);
    const pos = getSectorInfo(0, GRID_ROWS - 1);
    expect(neg).toEqual(pos);
  });

  it('col = GRID_COLS wraps to col = 0', () => {
    expect(getSectorInfo(GRID_COLS, 0)).toEqual(getSectorInfo(0, 0));
  });

  it('row = GRID_ROWS wraps to row = 0', () => {
    expect(getSectorInfo(0, GRID_ROWS)).toEqual(getSectorInfo(0, 0));
  });

  it('large out-of-range coords wrap correctly', () => {
    const big  = getSectorInfo(GRID_COLS * 7 + 3, GRID_ROWS * 5 + 1);
    const base = getSectorInfo(3, 1);
    expect(big).toEqual(base);
  });

  it('fluidParams are identical for wrapped vs canonical coords', () => {
    const wrapped   = getSectorInfo(GRID_COLS + 2, 0);
    const canonical = getSectorInfo(2, 0);
    expect(wrapped.fluidParams).toEqual(canonical.fluidParams);
  });
});

// ─── Home Sector ─────────────────────────────────────────────────────────────

describe('getSectorInfo — home sector', () => {
  const [homeCol, homeRow] = HOME_SECTOR;

  it('isHome is true for HOME_SECTOR coordinates', () => {
    expect(getSectorInfo(homeCol, homeRow).isHome).toBe(true);
  });

  it('isHome is false for non-home sectors', () => {
    // Use all sectors except home
    for (const [c, r] of ALL_COORDS) {
      if (c === homeCol && r === homeRow) continue;
      expect(getSectorInfo(c, r).isHome).toBe(false);
    }
  });

  it('home sector fluidParams.viscosity is finite and in range', () => {
    const { fluidParams } = getSectorInfo(homeCol, homeRow);
    const { viscosity: VISC } = FLUID_PARAM_RANGES;
    expect(Number.isFinite(fluidParams.viscosity)).toBe(true);
    expect(inRange(fluidParams.viscosity, VISC.min, VISC.max)).toBe(true);
  });

  it('home sector fluidParams.turbulence is finite and in range', () => {
    const { fluidParams } = getSectorInfo(homeCol, homeRow);
    const { turbulence: TURB } = FLUID_PARAM_RANGES;
    expect(Number.isFinite(fluidParams.turbulence)).toBe(true);
    expect(inRange(fluidParams.turbulence, TURB.min, TURB.max)).toBe(true);
  });

  it('home sector fluidParams differ from at least one neighbouring sector', () => {
    const home = getSectorInfo(homeCol, homeRow);
    const neighbour = getSectorInfo(homeCol + 1, homeRow);
    const differs =
      home.fluidParams.viscosity  !== neighbour.fluidParams.viscosity ||
      home.fluidParams.turbulence !== neighbour.fluidParams.turbulence;
    expect(differs).toBe(true);
  });
});

// ─── Content Sectors ──────────────────────────────────────────────────────────

describe('getSectorInfo — content sectors', () => {
  const contentEntries = Object.entries(CONTENT_SECTORS) as Array<
    [string, readonly [number, number]]
  >;

  test.each(contentEntries)(
    '%s sector has correct content key in SectorInfo',
    (key, [col, row]) => {
      expect(getSectorInfo(col, row).content).toBe(key);
    },
  );

  test.each(contentEntries)(
    '%s sector fluidParams.viscosity in bounds',
    (key, [col, row]) => {
      const { fluidParams } = getSectorInfo(col, row);
      const { viscosity: VISC } = FLUID_PARAM_RANGES;
      expect(inRange(fluidParams.viscosity, VISC.min, VISC.max)).toBe(true);
    },
  );

  test.each(contentEntries)(
    '%s sector fluidParams.turbulence in bounds',
    (key, [col, row]) => {
      const { fluidParams } = getSectorInfo(col, row);
      const { turbulence: TURB } = FLUID_PARAM_RANGES;
      expect(inRange(fluidParams.turbulence, TURB.min, TURB.max)).toBe(true);
    },
  );

  it('content sector fluidParams are mutually distinct', () => {
    const serialised = contentEntries.map(([, [col, row]]) =>
      JSON.stringify(getSectorInfo(col, row).fluidParams),
    );
    expect(new Set(serialised).size).toBe(contentEntries.length);
  });

  // ── AC 10: Placement constraint — all content sectors within 1-2 steps ──

  it('all 3 content sector keys are present (about, work, contact)', () => {
    const keys = Object.keys(CONTENT_SECTORS);
    expect(keys).toContain('about');
    expect(keys).toContain('work');
    expect(keys).toContain('contact');
    expect(keys).toHaveLength(3);
  });

  test.each(contentEntries)(
    '%s sector is 1–2 Manhattan steps from HOME_SECTOR',
    (key, [col, row]) => {
      const [homeCol, homeRow] = HOME_SECTOR;
      const dc = Math.abs(col - homeCol);
      const dr = Math.abs(row - homeRow);
      // Minimum wrapped distance on each axis.
      const wrappedDc = Math.min(dc, GRID_COLS - dc);
      const wrappedDr = Math.min(dr, GRID_ROWS - dr);
      const manhattan = wrappedDc + wrappedDr;
      expect(manhattan).toBeGreaterThanOrEqual(1);
      expect(manhattan).toBeLessThanOrEqual(2);
      void key; // silence unused variable lint
    },
  );

  test.each(contentEntries)(
    '%s sector does not collide with HOME_SECTOR',
    (key, [col, row]) => {
      const [homeCol, homeRow] = HOME_SECTOR;
      const distinct = col !== homeCol || row !== homeRow;
      expect(distinct).toBe(true);
      void key;
    },
  );

  it('no two content sectors share the same coordinates', () => {
    const coords = contentEntries.map(([, [col, row]]) => `${col},${row}`);
    expect(new Set(coords).size).toBe(contentEntries.length);
  });
});

// ─── buildSectorGrid ──────────────────────────────────────────────────────────

describe('buildSectorGrid()', () => {
  it('returns a 2-D array with GRID_ROWS outer rows', () => {
    const grid = buildSectorGrid();
    expect(grid).toHaveLength(GRID_ROWS);
  });

  it('each row has GRID_COLS entries', () => {
    const grid = buildSectorGrid();
    for (const row of grid) {
      expect(row).toHaveLength(GRID_COLS);
    }
  });

  it('total entry count equals GRID_ROWS × GRID_COLS', () => {
    const grid = buildSectorGrid();
    const total = grid.reduce((sum, row) => sum + row.length, 0);
    expect(total).toBe(GRID_ROWS * GRID_COLS);
  });

  it('grid[row][col] matches getSectorInfo(col, row)', () => {
    const grid = buildSectorGrid();
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        expect(grid[r][c]).toEqual(getSectorInfo(c, r));
      }
    }
  });

  it('two calls to buildSectorGrid() produce identical grids (determinism)', () => {
    const gridA = buildSectorGrid();
    const gridB = buildSectorGrid();
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        expect(gridA[r][c]).toEqual(gridB[r][c]);
      }
    }
  });

  it('every sector in the grid has a non-zero seed', () => {
    const grid = buildSectorGrid();
    for (const row of grid) {
      for (const sector of row) {
        expect(sector.seed).not.toBe(0);
      }
    }
  });

  it('every sector has finite fluidParams.viscosity', () => {
    const grid = buildSectorGrid();
    for (const row of grid) {
      for (const sector of row) {
        expect(Number.isFinite(sector.fluidParams.viscosity)).toBe(true);
      }
    }
  });

  it('every sector has finite fluidParams.turbulence', () => {
    const grid = buildSectorGrid();
    for (const row of grid) {
      for (const sector of row) {
        expect(Number.isFinite(sector.fluidParams.turbulence)).toBe(true);
      }
    }
  });

  it('home sector in grid has isHome = true', () => {
    const [homeCol, homeRow] = HOME_SECTOR;
    const grid = buildSectorGrid();
    expect(grid[homeRow][homeCol].isHome).toBe(true);
  });

  it('content sectors in grid have correct content keys', () => {
    const grid = buildSectorGrid();
    for (const [key, [col, row]] of Object.entries(CONTENT_SECTORS) as Array<[string, readonly [number, number]]>) {
      expect(grid[row][col].content).toBe(key);
    }
  });

  it('grid col/row fields match their position in the array', () => {
    const grid = buildSectorGrid();
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        expect(grid[r][c].col).toBe(c);
        expect(grid[r][c].row).toBe(r);
      }
    }
  });

  it('at least 20 of 25 sectors have distinct viscosity values', () => {
    const grid = buildSectorGrid();
    const viscosities = new Set<string>();
    for (const row of grid) {
      for (const sector of row) {
        viscosities.add(sector.fluidParams.viscosity.toFixed(8));
      }
    }
    expect(viscosities.size).toBeGreaterThanOrEqual(20);
  });

  it('at least 20 of 25 sectors have distinct turbulence values', () => {
    const grid = buildSectorGrid();
    const turbulences = new Set<string>();
    for (const row of grid) {
      for (const sector of row) {
        turbulences.add(sector.fluidParams.turbulence.toFixed(6));
      }
    }
    expect(turbulences.size).toBeGreaterThanOrEqual(20);
  });
});

// ─── PRNG Distribution Across Grid ────────────────────────────────────────────

describe('buildSectorGrid — PRNG distribution quality', () => {
  const grid = buildSectorGrid();
  const allSectors = grid.flat();
  const { viscosity: VISC, turbulence: TURB } = FLUID_PARAM_RANGES;

  it('viscosity values span > 50% of allowed range', () => {
    const vs = allSectors.map(s => s.fluidParams.viscosity);
    const span = Math.max(...vs) - Math.min(...vs);
    expect(span).toBeGreaterThan((VISC.max - VISC.min) * 0.5);
  });

  it('turbulence values span > 50% of allowed range', () => {
    const ts = allSectors.map(s => s.fluidParams.turbulence);
    const span = Math.max(...ts) - Math.min(...ts);
    expect(span).toBeGreaterThan((TURB.max - TURB.min) * 0.5);
  });

  it('viscosity values appear in both halves of the range', () => {
    const mid = (VISC.min + VISC.max) / 2;
    const below = allSectors.filter(s => s.fluidParams.viscosity < mid).length;
    const above = allSectors.filter(s => s.fluidParams.viscosity >= mid).length;
    expect(below).toBeGreaterThanOrEqual(5);
    expect(above).toBeGreaterThanOrEqual(5);
  });

  it('turbulence values appear in both halves of the range', () => {
    const mid = (TURB.min + TURB.max) / 2;
    const below = allSectors.filter(s => s.fluidParams.turbulence < mid).length;
    const above = allSectors.filter(s => s.fluidParams.turbulence >= mid).length;
    expect(below).toBeGreaterThanOrEqual(5);
    expect(above).toBeGreaterThanOrEqual(5);
  });
});
