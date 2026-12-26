import { describe, expect, it } from 'vitest';
import { BUILTIN_PALETTES, hexToRgb, MAX_INKS, rgbToHex, rgbToOklab } from '../src/core/color';
import {
  addPalette,
  adoptCustomPalettes,
  DEFAULT_PALETTE_BOOK,
  editPalette,
  parseCustomPalettes,
  pickDistinctColors,
  removeCurrentPalette,
  renameCurrentPalette,
  selectPalette,
  serializeCustomPalettes,
  suggestInk,
  uniqueColors,
} from '../src/core/palettes';

const RISO = BUILTIN_PALETTES.find((p) => p.id === 'riso-pink-teal')!;
const recolor = (index: number, hex: string) => (colors: string[]) =>
  colors.map((c, i) => (i === index ? hex : c));
const gap = (a: string, b: string) => {
  const p = rgbToOklab(hexToRgb(a));
  const q = rgbToOklab(hexToRgb(b));
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
};

describe('palette book', () => {
  it('brings an edited palette back after a preset was chosen', () => {
    const edited = editPalette(DEFAULT_PALETTE_BOOK, recolor(0, '#aa0000'));
    const away = selectPalette(edited, RISO.id);
    expect(away.current).toBe(RISO);
    const back = selectPalette(away, edited.current.id);
    expect(back.current.colors).toEqual(['#aa0000', '#f4f2eb']);
  });

  it('leaves the preset itself unchanged', () => {
    const before = structuredClone(BUILTIN_PALETTES);
    editPalette(selectPalette(DEFAULT_PALETTE_BOOK, RISO.id), recolor(1, '#123456'));
    expect(BUILTIN_PALETTES).toEqual(before);
  });

  it('keeps one palette through a long drag', () => {
    let book = DEFAULT_PALETTE_BOOK;
    for (let i = 10; i < 60; i++) book = editPalette(book, recolor(0, `#0000${i}`));
    expect(book.custom).toHaveLength(1);
    expect(book.custom[0]).toBe(book.current);
    expect(book.current.colors[0]).toBe('#000059');
  });

  it('keeps earlier edits when the same preset is edited again', () => {
    const first = editPalette(DEFAULT_PALETTE_BOOK, recolor(0, '#aa0000'));
    const again = selectPalette(first, DEFAULT_PALETTE_BOOK.current.id);
    const second = editPalette(again, recolor(0, '#00aa00'));
    expect(second.custom.map((p) => [p.name, p.colors[0]])).toEqual([
      ['Classic Mac 1-Bit (edited)', '#aa0000'],
      ['Classic Mac 1-Bit (edited) 2', '#00aa00'],
    ]);
    expect(new Set(second.custom.map((p) => p.id)).size).toBe(2);
  });

  it('adds an extracted or imported palette beside the current one', () => {
    const edited = editPalette(DEFAULT_PALETTE_BOOK, recolor(0, '#aa0000'));
    const book = addPalette(edited, 'Extracted', ['#010203', '#fefefe']);
    expect(book.custom.map((p) => p.name)).toEqual(['Classic Mac 1-Bit (edited)', 'Extracted']);
    expect(book.current.colors).toEqual(['#010203', '#fefefe']);
  });

  it('selects an identical palette instead of adding a copy', () => {
    const book = addPalette(DEFAULT_PALETTE_BOOK, 'Extracted', ['#010203', '#fefefe']);
    expect(addPalette(book, 'Extracted', ['#010203', '#FEFEFE'])).toEqual(book);
    expect(addPalette(book, 'Import', [...RISO.colors]).current).toBe(RISO);
  });

  it('ignores an unknown id', () => {
    expect(selectPalette(DEFAULT_PALETTE_BOOK, 'nope')).toBe(DEFAULT_PALETTE_BOOK);
  });
});

describe('renaming palettes', () => {
  const book = editPalette(DEFAULT_PALETTE_BOOK, recolor(0, '#aa0000'));

  it('changes only the name', () => {
    const renamed = renameCurrentPalette(book, '  Rust  ');
    expect(renamed.current).toEqual({ ...book.current, name: 'Rust' });
    expect(renamed.custom).toHaveLength(1);
    expect(renamed.custom[0]).toBe(renamed.current);
  });

  it('numbers a name another palette already has', () => {
    const two = addPalette(renameCurrentPalette(book, 'Rust'), 'Extracted', ['#010203', '#fefefe']);
    expect(renameCurrentPalette(two, 'Rust').current.name).toBe('Rust 2');
  });

  it('ignores blank and unchanged names, and presets', () => {
    expect(renameCurrentPalette(book, '   ')).toBe(book);
    expect(renameCurrentPalette(book, book.current.name)).toBe(book);
    expect(renameCurrentPalette(DEFAULT_PALETTE_BOOK, 'Mine')).toBe(DEFAULT_PALETTE_BOOK);
  });
});

describe('deleting palettes', () => {
  const three = ['#000001', '#000002', '#000003'].reduce(
    (book, hex) => addPalette(book, 'Mine', [hex, '#ffffff']),
    DEFAULT_PALETTE_BOOK,
  );

  it('switches to a neighbour, then to the default once none are left', () => {
    let book = removeCurrentPalette(selectPalette(three, 'custom-2'));
    expect([book.current.id, book.custom.map((p) => p.id)]).toEqual(['custom-3', ['custom-1', 'custom-3']]);
    book = removeCurrentPalette(removeCurrentPalette(book));
    expect(book).toEqual(DEFAULT_PALETTE_BOOK);
    expect(removeCurrentPalette(book)).toBe(book);
  });

  it('never gives a new palette an id that is still in use', () => {
    const book = removeCurrentPalette(selectPalette(three, 'custom-1'));
    const ids = addPalette(book, 'New', ['#111111', '#eeeeee']).custom.map((p) => p.id);
    expect(new Set(ids).size).toBe(3);
  });
});

describe('saving palettes', () => {
  const book = editPalette(DEFAULT_PALETTE_BOOK, recolor(0, '#aa0000'));

  it('reads back what it wrote', () => {
    expect(parseCustomPalettes(serializeCustomPalettes(book.custom))).toEqual(book.custom);
  });

  it.each([null, '', '{', 'null', '7', '{"a":1}'])('starts empty from %j', (text) => {
    expect(parseCustomPalettes(text)).toEqual([]);
  });

  it('skips damaged entries and keeps the rest', () => {
    const good = { id: 'custom-1', name: 'Good', colors: ['#000000', '#ffffff'] };
    const bad = [
      null,
      { ...good, id: 'mac-1bit' },
      { ...good, id: 'custom-2', name: 5 },
      { ...good, id: 'custom-3', colors: ['#000000'] },
      { ...good, id: 'custom-4', colors: ['#000000', 'red'] },
      { ...good, id: 'custom-5', colors: Array(MAX_INKS + 1).fill('#000000') },
      { ...good, name: 'Same id' },
    ];
    expect(parseCustomPalettes(JSON.stringify([good, ...bad]))).toEqual([good]);
  });
});

describe('adoptCustomPalettes', () => {
  const mine = editPalette(DEFAULT_PALETTE_BOOK, recolor(0, '#aa0000'));

  it('takes the palettes of another tab without changing a selected preset', () => {
    const book = adoptCustomPalettes(DEFAULT_PALETTE_BOOK, mine.custom);
    expect(book).toEqual({ current: DEFAULT_PALETTE_BOOK.current, custom: mine.custom });
  });

  it('follows edits to the palette in use', () => {
    const theirs = editPalette(mine, recolor(0, '#00aa00'));
    const book = adoptCustomPalettes(mine, theirs.custom);
    expect(book.current.colors[0]).toBe('#00aa00');
    expect(book.custom).toContain(book.current);
  });

  it('keeps the palette in use when the other tab deleted it', () => {
    const book = adoptCustomPalettes(mine, []);
    expect(book.current).toBe(mine.current);
    expect(book.custom).toEqual([mine.current]);
  });
});

describe('suggestInk', () => {
  it.each(BUILTIN_PALETTES.map((p) => [p.name, p.colors] as const))(
    'only adds clearly different inks to %s, up to a full palette',
    (_, colors) => {
      const inks = [...colors];
      while (inks.length < MAX_INKS) {
        const next = suggestInk(inks);
        expect(Math.min(...inks.map((c) => gap(c, next)))).toBeGreaterThan(0.06);
        inks.push(next);
      }
    },
  );
});

describe('pickDistinctColors', () => {
  it('only removes repeats when the colors fit', () => {
    expect(pickDistinctColors(['#AA0000', '#00aa00', '#aa0000'], 8)).toEqual(['#aa0000', '#00aa00']);
    expect(uniqueColors(['#fff000', '#FFF000'])).toEqual(['#fff000']);
  });

  it('keeps the hues behind a long run of grays, in file order', () => {
    const grays = Array.from({ length: 12 }, (_, i) => {
      const v = 100 + i * 4;
      return rgbToHex({ r: v, g: v, b: v });
    });
    const hues = ['#e6007e', '#009fe3', '#ffed00', '#00a95c'];
    const picked = pickDistinctColors(['#000000', ...grays, ...hues, '#ffffff'], 8);
    expect(picked).toHaveLength(8);
    expect(picked).toEqual(expect.arrayContaining(['#000000', ...hues, '#ffffff']));
    expect(picked.filter((c) => hues.includes(c))).toEqual(hues);
  });
});
