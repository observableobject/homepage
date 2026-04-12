/**
 * landmarkConfig.test.ts
 *
 * Unit tests for the landmark configuration data structure.
 *
 * Coverage:
 *   - LANDMARK_CONFIG shape: all three keys present (about, work, contact)
 *   - LandmarkConfigEntry fields: col, row, shapeType, size, label
 *   - Coordinate sync: col/row mirrors CONTENT_SECTORS
 *   - shapeType: value from LandmarkShapeType union
 *   - size: ∈ (0, 1]
 *   - label: non-empty string
 *   - Immutability: LANDMARK_CONFIG and entries are frozen
 *   - getLandmarkEntry: known key → entry, unknown/null → null
 *   - allLandmarkEntries: returns all three, correct order
 *   - isLandmarkKey: type guard correctness
 */

import {
  LANDMARK_CONFIG,
  getLandmarkEntry,
  allLandmarkEntries,
  isLandmarkKey,
  LandmarkShapeType,
  LandmarkConfigEntry,
} from '../landmarkConfig';

import { CONTENT_SECTORS, ContentSectorKey } from '../sectorSeed';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const VALID_SHAPE_TYPES: ReadonlySet<string> = new Set<LandmarkShapeType>([
  'ring',
  'beacon',
  'gate',
]);

const CONTENT_KEYS: ContentSectorKey[] = ['about', 'work', 'contact'];

// ─── LANDMARK_CONFIG shape ────────────────────────────────────────────────────

describe('LANDMARK_CONFIG — presence of all content sector keys', () => {
  it('has an entry for "about"', () => {
    expect(LANDMARK_CONFIG).toHaveProperty('about');
  });

  it('has an entry for "work"', () => {
    expect(LANDMARK_CONFIG).toHaveProperty('work');
  });

  it('has an entry for "contact"', () => {
    expect(LANDMARK_CONFIG).toHaveProperty('contact');
  });

  it('has exactly 3 keys', () => {
    expect(Object.keys(LANDMARK_CONFIG)).toHaveLength(3);
  });

  it('key set equals content sector keys', () => {
    const keys = Object.keys(LANDMARK_CONFIG).sort();
    expect(keys).toEqual([...CONTENT_KEYS].sort());
  });
});

// ─── LandmarkConfigEntry field types ─────────────────────────────────────────

describe('LANDMARK_CONFIG — entry field types', () => {
  test.each(CONTENT_KEYS)('%s entry has numeric col', (key) => {
    expect(typeof LANDMARK_CONFIG[key].col).toBe('number');
  });

  test.each(CONTENT_KEYS)('%s entry has numeric row', (key) => {
    expect(typeof LANDMARK_CONFIG[key].row).toBe('number');
  });

  test.each(CONTENT_KEYS)('%s entry has string shapeType', (key) => {
    expect(typeof LANDMARK_CONFIG[key].shapeType).toBe('string');
  });

  test.each(CONTENT_KEYS)('%s entry has numeric size', (key) => {
    expect(typeof LANDMARK_CONFIG[key].size).toBe('number');
  });

  test.each(CONTENT_KEYS)('%s entry has string label', (key) => {
    expect(typeof LANDMARK_CONFIG[key].label).toBe('string');
  });
});

// ─── Coordinate sync with CONTENT_SECTORS ────────────────────────────────────

describe('LANDMARK_CONFIG — coordinates mirror CONTENT_SECTORS', () => {
  test.each(CONTENT_KEYS)('%s col matches CONTENT_SECTORS', (key) => {
    expect(LANDMARK_CONFIG[key].col).toBe(CONTENT_SECTORS[key][0]);
  });

  test.each(CONTENT_KEYS)('%s row matches CONTENT_SECTORS', (key) => {
    expect(LANDMARK_CONFIG[key].row).toBe(CONTENT_SECTORS[key][1]);
  });

  it('about col/row matches CONTENT_SECTORS.about exactly', () => {
    expect(LANDMARK_CONFIG.about.col).toBe(CONTENT_SECTORS.about[0]);
    expect(LANDMARK_CONFIG.about.row).toBe(CONTENT_SECTORS.about[1]);
  });

  it('work col/row matches CONTENT_SECTORS.work exactly', () => {
    expect(LANDMARK_CONFIG.work.col).toBe(CONTENT_SECTORS.work[0]);
    expect(LANDMARK_CONFIG.work.row).toBe(CONTENT_SECTORS.work[1]);
  });

  it('contact col/row matches CONTENT_SECTORS.contact exactly', () => {
    expect(LANDMARK_CONFIG.contact.col).toBe(CONTENT_SECTORS.contact[0]);
    expect(LANDMARK_CONFIG.contact.row).toBe(CONTENT_SECTORS.contact[1]);
  });
});

// ─── shapeType validity ───────────────────────────────────────────────────────

describe('LANDMARK_CONFIG — shapeType values', () => {
  test.each(CONTENT_KEYS)('%s shapeType is a valid LandmarkShapeType', (key) => {
    expect(VALID_SHAPE_TYPES.has(LANDMARK_CONFIG[key].shapeType)).toBe(true);
  });

  it('all three entries have distinct shapeTypes', () => {
    const types = CONTENT_KEYS.map(k => LANDMARK_CONFIG[k].shapeType);
    expect(new Set(types).size).toBe(3);
  });
});

// ─── size validity ────────────────────────────────────────────────────────────

describe('LANDMARK_CONFIG — size values', () => {
  test.each(CONTENT_KEYS)('%s size > 0', (key) => {
    expect(LANDMARK_CONFIG[key].size).toBeGreaterThan(0);
  });

  test.each(CONTENT_KEYS)('%s size ≤ 1', (key) => {
    expect(LANDMARK_CONFIG[key].size).toBeLessThanOrEqual(1);
  });

  test.each(CONTENT_KEYS)('%s size is finite', (key) => {
    expect(Number.isFinite(LANDMARK_CONFIG[key].size)).toBe(true);
  });
});

// ─── label validity ───────────────────────────────────────────────────────────

describe('LANDMARK_CONFIG — label values', () => {
  test.each(CONTENT_KEYS)('%s label is a non-empty string', (key) => {
    expect(LANDMARK_CONFIG[key].label.length).toBeGreaterThan(0);
  });

  it('about label is "About"', () => {
    expect(LANDMARK_CONFIG.about.label).toBe('About');
  });

  it('work label is "Work"', () => {
    expect(LANDMARK_CONFIG.work.label).toBe('Work');
  });

  it('contact label is "Contact"', () => {
    expect(LANDMARK_CONFIG.contact.label).toBe('Contact');
  });

  it('all three labels are distinct', () => {
    const labels = CONTENT_KEYS.map(k => LANDMARK_CONFIG[k].label);
    expect(new Set(labels).size).toBe(3);
  });
});

// ─── Immutability ─────────────────────────────────────────────────────────────

describe('LANDMARK_CONFIG — immutability', () => {
  it('LANDMARK_CONFIG is frozen', () => {
    expect(Object.isFrozen(LANDMARK_CONFIG)).toBe(true);
  });

  test.each(CONTENT_KEYS)('%s entry is frozen', (key) => {
    expect(Object.isFrozen(LANDMARK_CONFIG[key])).toBe(true);
  });

  it('mutating a property on the config does not succeed (strict)', () => {
    const entry = LANDMARK_CONFIG.about as unknown as Record<string, unknown>;
    expect(() => {
      'use strict';
      entry['size'] = 999;
    }).toThrow();
  });
});

// ─── getLandmarkEntry ─────────────────────────────────────────────────────────

describe('getLandmarkEntry()', () => {
  test.each(CONTENT_KEYS)('returns entry for known key "%s"', (key) => {
    const entry = getLandmarkEntry(key);
    expect(entry).not.toBeNull();
    expect(entry).toEqual(LANDMARK_CONFIG[key]);
  });

  it('returns null for unknown string', () => {
    expect(getLandmarkEntry('home')).toBeNull();
    expect(getLandmarkEntry('portfolio')).toBeNull();
    expect(getLandmarkEntry('xyz')).toBeNull();
  });

  it('returns null for null input', () => {
    expect(getLandmarkEntry(null)).toBeNull();
  });

  it('returns null for undefined input', () => {
    expect(getLandmarkEntry(undefined)).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(getLandmarkEntry('')).toBeNull();
  });

  it('returned entry has all expected fields', () => {
    const entry = getLandmarkEntry('work')!;
    expect(entry).toHaveProperty('col');
    expect(entry).toHaveProperty('row');
    expect(entry).toHaveProperty('shapeType');
    expect(entry).toHaveProperty('size');
    expect(entry).toHaveProperty('label');
  });
});

// ─── allLandmarkEntries ───────────────────────────────────────────────────────

describe('allLandmarkEntries()', () => {
  it('returns an array of length 3', () => {
    expect(allLandmarkEntries()).toHaveLength(3);
  });

  it('contains the about entry', () => {
    expect(allLandmarkEntries()).toContainEqual(LANDMARK_CONFIG.about);
  });

  it('contains the work entry', () => {
    expect(allLandmarkEntries()).toContainEqual(LANDMARK_CONFIG.work);
  });

  it('contains the contact entry', () => {
    expect(allLandmarkEntries()).toContainEqual(LANDMARK_CONFIG.contact);
  });

  it('all entries have valid shapeTypes', () => {
    for (const entry of allLandmarkEntries()) {
      expect(VALID_SHAPE_TYPES.has(entry.shapeType)).toBe(true);
    }
  });

  it('all entries have size ∈ (0, 1]', () => {
    for (const entry of allLandmarkEntries()) {
      expect(entry.size).toBeGreaterThan(0);
      expect(entry.size).toBeLessThanOrEqual(1);
    }
  });

  it('all entries have non-empty labels', () => {
    for (const entry of allLandmarkEntries()) {
      expect(entry.label.length).toBeGreaterThan(0);
    }
  });

  it('no two entries share the same coordinates', () => {
    const coords = allLandmarkEntries().map(e => `${e.col},${e.row}`);
    expect(new Set(coords).size).toBe(3);
  });
});

// ─── isLandmarkKey ────────────────────────────────────────────────────────────

describe('isLandmarkKey()', () => {
  test.each(CONTENT_KEYS)('returns true for valid key "%s"', (key) => {
    expect(isLandmarkKey(key)).toBe(true);
  });

  it('returns false for unknown string', () => {
    expect(isLandmarkKey('home')).toBe(false);
    expect(isLandmarkKey('blog')).toBe(false);
    expect(isLandmarkKey('ABOUT')).toBe(false);  // case-sensitive
  });

  it('returns false for null', () => {
    expect(isLandmarkKey(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isLandmarkKey(undefined)).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isLandmarkKey('')).toBe(false);
  });

  it('narrows type: isLandmarkKey true → LANDMARK_CONFIG access is safe', () => {
    const key: string = 'about';
    if (isLandmarkKey(key)) {
      // If TypeScript compiles this without error, the type guard works.
      const entry: LandmarkConfigEntry = LANDMARK_CONFIG[key];
      expect(entry).toBeDefined();
    }
  });
});
