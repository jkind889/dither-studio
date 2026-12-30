import { describe, expect, it } from 'vitest';
import {
  addLook,
  BUILTIN_LOOKS,
  DEFAULT_LOOK_BOOK,
  inksByLightness,
  isSameLook,
  parseCustomLooks,
  removeCurrentLook,
  selectLook,
  type LookSettings,
} from '../src/core/looks';
import { addPattern, BUILTIN_PATTERNS, DEFAULT_PATTERN_BOOK } from '../src/core/patterns';

const NEON = BUILTIN_LOOKS[0]!.settings;
const HALFTONE: LookSettings = {
  ...NEON,
  algorithm: 'halftone',
  gradient: null,
  pattern: null,
  halftone: { cellSize: 6, angle: 30, shape: 'circle' },
};

describe('looks', () => {
  it('has presets that survive being saved and read back', () => {
    const saved = BUILTIN_LOOKS.map((l, i) => ({ ...l, id: `custom-${i + 1}` }));
    expect(parseCustomLooks(JSON.stringify(saved))).toEqual(saved);
    expect(new Set(BUILTIN_LOOKS.map((l) => l.id)).size).toBe(BUILTIN_LOOKS.length);
  });

  it('has a preset that keeps the colors of the picture', () => {
    const { settings } = BUILTIN_LOOKS.find((l) => l.id === 'rain')!;
    expect(settings.gradient).toBeNull();
    expect(settings.inks).toHaveLength(5);
  });

  it('lists inks from darkest to lightest without reordering the look', () => {
    const settings = { inks: ['#ffffff', '#101010', '#e0703a'] };
    expect(inksByLightness(settings)).toEqual(['#101010', '#e0703a', '#ffffff']);
    expect(settings.inks[0]).toBe('#ffffff');
  });

  it('tells apart every setting', () => {
    const changes: Partial<LookSettings>[] = [
      { algorithm: 'atkinson' },
      { strength: 0.5 },
      { serpentine: false },
      { useOklab: false },
      { mixInks: true },
      { pixelScale: 2 },
      { glow: 0 },
      { inks: ['#000000', '#ffffff'] },
      { gradient: null },
      { gradient: NEON.gradient!.slice(1) },
      { pattern: { size: 4, cells: new Array<number>(16).fill(0) } },
      { halftone: HALFTONE.halftone },
    ];
    for (const change of changes) expect(isSameLook(NEON, { ...NEON, ...change })).toBe(false);
  });

  it('ignores differences that do not show', () => {
    const same: LookSettings = {
      ...NEON,
      inks: NEON.inks.map((hex) => hex.toUpperCase()),
      gradient: [...NEON.gradient!].reverse(),
    };
    expect(isSameLook(NEON, same)).toBe(true);
  });

  it('saves, names and deletes looks without touching the presets', () => {
    const before = structuredClone(BUILTIN_LOOKS);
    const one = addLook(DEFAULT_LOOK_BOOK, HALFTONE);
    const two = addLook(one, NEON);
    expect(two.custom.map((l) => l.name)).toEqual(['My look', 'My look 2']);
    expect(two.current.settings).toEqual(NEON);
    expect(removeCurrentLook(two).custom).toEqual(one.custom);
    expect(removeCurrentLook(selectLook(two, 'dusk')).custom).toHaveLength(2);
    expect(BUILTIN_LOOKS).toEqual(before);
  });

  it('skips damaged looks', () => {
    const good = { id: 'custom-1', name: 'Dots', settings: HALFTONE };
    const damage: Record<string, unknown>[] = [
      { algorithm: 'unknown' },
      { strength: '1' },
      { pixelScale: 2.5 },
      { glow: 2 },
      { inks: ['#000000'] },
      { gradient: [{ position: 0, hex: '#000000' }] },
      { gradient: undefined },
      { halftone: null },
      { halftone: { cellSize: 6, angle: 30, shape: 'cat' } },
      { algorithm: 'pattern', pattern: { size: 8, cells: [1, 2] } },
    ];
    const bad = damage.map((d, i) => ({
      id: `custom-${i + 2}`,
      name: 'Bad',
      settings: { ...HALFTONE, ...d },
    }));
    expect(parseCustomLooks(JSON.stringify([good, ...bad, { id: 'custom-99', name: 'Empty' }]))).toEqual([
      good,
    ]);
    expect(parseCustomLooks('not json')).toEqual([]);
  });
});

describe('addPattern', () => {
  it('reuses a pattern that looks the same and keeps a new one', () => {
    const diamond = BUILTIN_PATTERNS.find((p) => p.id === 'diamond-8')!;
    const reused = addPattern(DEFAULT_PATTERN_BOOK, 'Copy', { size: 8, cells: [...diamond.cells] });
    expect(reused).toEqual({ current: diamond, custom: [] });
    const cells = diamond.cells.map((t) => 63 - t);
    const kept = addPattern(DEFAULT_PATTERN_BOOK, 'Mine', { size: 8, cells });
    expect(kept.custom).toEqual([{ id: 'custom-1', name: 'Mine', size: 8, cells }]);
  });
});
