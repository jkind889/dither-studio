import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORDS,
  layoutWords,
  splitLines,
  type InkBox,
  type InkTransform,
  type WordDirection,
  type WordLine,
} from '../src/core/lettering';
import { groupFamilies, plainStyle } from '../src/ui/localFonts';

const W = 320;
const H = 240;
const wide: InkBox = { left: 4, right: 304, ascent: 140, descent: 2 };
const short: InkBox = { left: -3, right: 90, ascent: 100, descent: 40 };
const SPACE: InkBox = { left: 0, right: 0, ascent: 0, descent: 0 };

const line = (boxes: InkBox[], indent = 0): WordLine => ({ boxes, indent });
const none = { top: 0, right: 0, bottom: 0, left: 0 };
const plain = { ...DEFAULT_WORDS, slant: 0, fill: false, margins: none };

/** Where ink ends up: the extremes of its corners */
function bounds(pairs: [InkBox, InkTransform][]) {
  const corners = pairs.flatMap(([{ left, right, ascent, descent }, t]) =>
    [left, right].flatMap((x) =>
      [-ascent, descent].map((y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]),
    ),
  );
  const xs = corners.map((c) => c[0]!);
  const ys = corners.map((c) => c[1]!);
  return {
    x0: Math.min(...xs),
    x1: Math.max(...xs),
    y0: Math.min(...ys),
    y1: Math.max(...ys),
  };
}

/** Bounds of every line after layout */
function place(lines: WordLine[], changes: Partial<typeof plain> = {}) {
  const placed = layoutWords(lines, W, H, { ...plain, ...changes });
  return lines.map((l, i) => bounds(l.boxes.map((b, j) => [b, placed[i]![j]!])));
}

const DIRECTIONS: WordDirection[] = ['across', 'stacked', 'down', 'up'];
/** The same two lines, in letters when stacked */
const sample = (direction: WordDirection) =>
  direction === 'stacked'
    ? [line([short, short, wide]), line([wide, short])]
    : [line([wide]), line([short])];

describe('splitLines', () => {
  it('counts indenting spaces and keeps empty lines only inside the text', () => {
    expect(splitLines('\n  A b \n\nC\n \n')).toEqual([
      { text: 'A b', indent: 2 },
      { text: '', indent: 0 },
      { text: 'C', indent: 0 },
    ]);
    expect(splitLines(' \n ')).toEqual([]);
  });
});

describe('layoutWords', () => {
  const cases = DIRECTIONS.flatMap((direction) =>
    [0, 25, -40].flatMap((slant) => [true, false].map((fill) => ({ direction, slant, fill }))),
  );

  it.each(cases)('stays centered between the margins: %o', ({ direction, slant, fill }) => {
    const margins = { top: 0.1, right: 0.3, bottom: 0.2, left: 0 };
    const all = place(sample(direction), { direction, slant, fill, fillStacked: fill, margins });
    const eps = 1e-6;
    for (const { x0, x1, y0, y1 } of all) {
      expect(x0).toBeGreaterThanOrEqual(-eps);
      expect(x1).toBeLessThanOrEqual(W - 0.3 * H + eps);
      expect(y0).toBeGreaterThanOrEqual(0.1 * H - eps);
      expect(y1).toBeLessThanOrEqual(H - 0.2 * H + eps);
      expect(x1 - x0).toBeGreaterThan(1);
      expect(y1 - y0).toBeGreaterThan(1);
      if (direction === 'across') expect((x0 + x1) / 2).toBeCloseTo((W - 0.3 * H) / 2, 5);
    }
  });

  it('puts lines below each other, or beside each other when vertical', () => {
    const [a, b] = place(sample('across'));
    expect(b!.y0).toBeGreaterThan(a!.y1);
    for (const direction of ['stacked', 'up'] as const) {
      const [c, d] = place(sample(direction), { direction });
      expect(d!.x0).toBeGreaterThan(c!.x1);
    }
    const [e, f] = place(sample('down'), { direction: 'down' });
    expect(f!.x1).toBeLessThan(e!.x0);
  });

  it('turns lines without mirroring them', () => {
    const [down] = layoutWords([line([wide])], W, H, { ...plain, direction: 'down' })[0]!;
    const [up] = layoutWords([line([wide])], W, H, { ...plain, direction: 'up' })[0]!;
    expect(down![1]).toBeGreaterThan(0);
    expect(up![1]).toBeLessThan(0);
    for (const [a, b, c, d] of [down!, up!]) expect(a * d - b * c).toBeGreaterThan(0);
  });

  it('keeps proportions unless told to fill', () => {
    const [a, , , d] = layoutWords([line([wide])], W, H, plain)[0]![0]!;
    expect(a).toBeCloseTo(d);
    const [first, second] = place(sample('across'), { fill: true });
    expect([first!.x0, first!.x1]).toEqual([expect.closeTo(0), expect.closeTo(W)]);
    expect([second!.x0, second!.x1]).toEqual([expect.closeTo(0), expect.closeTo(W)]);
    expect(first!.y1 - first!.y0).toBeCloseTo(second!.y1 - second!.y0);
  });

  it('leans to the right for a positive slant', () => {
    // Canvas y points down, so the tops of the letters have a negative y.
    expect(layoutWords([line([wide])], W, H, { ...plain, slant: 20 })[0]![0]![2]).toBeLessThan(0);
  });

  it.each(DIRECTIONS)('aligns to the sides of the picture (%s)', (direction) => {
    const at = (alignX: number, alignY: number) => {
      const all = place(sample(direction), { direction, size: 0.5, alignX, alignY });
      return {
        x0: Math.min(...all.map((b) => b.x0)),
        x1: Math.max(...all.map((b) => b.x1)),
        y0: Math.min(...all.map((b) => b.y0)),
        y1: Math.max(...all.map((b) => b.y1)),
      };
    };
    // Rows keep the height of the tallest line, so a flatter outer line can leave a small gap.
    const near = 12;
    expect(at(0, 0).x0).toBeLessThan(near);
    expect(at(0, 0).y0).toBeLessThan(near);
    expect(at(1, 1).x1).toBeGreaterThan(W - near);
    expect(at(1, 1).y1).toBeGreaterThan(H - near);
  });

  it('indents from the side a line is aligned to', () => {
    const lines = [line([wide]), line([wide], 2)];
    const left = place(lines, { alignX: 0, indent: 0.1 });
    expect(left[1]!.x0 - left[0]!.x0).toBeCloseTo(0.2 * W);
    const right = place(lines, { alignX: 1, indent: 0.1 });
    expect(right[0]!.x1 - right[1]!.x1).toBeCloseTo(0.2 * W);
    const filled = place(lines, { fill: true, indent: 0.1 });
    expect(filled[1]!.x0).toBeCloseTo(0.2 * W);
    expect(filled[1]!.x1).toBeCloseTo(W);
    const huge = place([line([wide], 50)], { indent: 0.25 });
    expect(huge[0]!.x1 - huge[0]!.x0).toBeGreaterThan(1);
  });

  it('spaces lines and stacked letters', () => {
    const gap = (lineSpacing: number) => {
      const [a, b] = place(sample('across'), { fill: true, lineSpacing });
      return b!.y0 - a!.y1;
    };
    expect(gap(0)).toBeCloseTo(0);
    expect(gap(1)).toBeCloseTo(H / 3);
    expect(gap(-0.2)).toBeLessThan(0);

    const letterGap = (letterSpacing: number, between: InkBox[] = []) => {
      const boxes = [short, ...between, short];
      const settings = { ...plain, direction: 'stacked' as const, letterSpacing };
      const t = layoutWords([line(boxes)], W, H, settings)[0]!;
      const top = bounds([[short, t[0]!]]);
      const bottom = bounds([[short, t.at(-1)!]]);
      return (bottom.y0 - top.y1) / (top.y1 - top.y0);
    };
    expect(letterGap(0.5)).toBeGreaterThan(letterGap(0));
    expect(letterGap(0, [SPACE])).toBeGreaterThan(letterGap(0));
  });

  it('steps stacked letters down evenly, whatever their height', () => {
    const low: InkBox = { left: 0, right: 80, ascent: 70, descent: 0 };
    const boxes = [short, low, low, wide];
    const t = layoutWords([line(boxes)], W, H, { ...plain, direction: 'stacked' })[0]!;
    const steps = t.slice(1).map((next, i) => next[5] - t[i]![5]);
    expect(steps[1]).toBeCloseTo(steps[0]!);
    expect(steps[2]).toBeCloseTo(steps[0]!);
  });

  it('keeps the shape of stacked letters unless told to fill, apart from other lines', () => {
    const settings = { ...plain, direction: 'stacked' as const, fill: true };
    const shape = (fillStacked: boolean) => {
      const t = layoutWords([line([short, short])], W, H, { ...settings, fillStacked })[0]![0]!;
      return t[0] / t[3];
    };
    expect(shape(false)).toBeCloseTo(1);
    expect(shape(true)).toBeGreaterThan(1.5);
  });

  it('leaves an empty row for an empty line', () => {
    const [a, , c] = place([line([wide]), line([SPACE]), line([wide])], {
      fill: true,
      lineSpacing: 0,
    });
    expect(c!.y0 - a!.y1).toBeCloseTo(H / 3);
  });

  it('has nothing to place without ink', () => {
    expect(layoutWords([], W, H, plain)).toEqual([]);
    expect(layoutWords([line([SPACE])], W, H, plain)).toEqual([[]]);
  });
});

describe('installed fonts', () => {
  const font = (family: string, style: string) => ({
    family,
    style,
    fullName: `${family} ${style}`,
    postscriptName: `${family}-${style}`,
  });

  it('groups styles into sorted families and starts with the plain one', () => {
    const families = groupFamilies([
      font('Zed', 'Bold'),
      font('Alpha', 'Black'),
      font('Zed', 'Regular'),
    ]);
    expect(families.map((f) => [f.name, f.styles.length])).toEqual([
      ['Alpha', 1],
      ['Zed', 2],
    ]);
    expect(families.map((f) => plainStyle(f).style)).toEqual(['Black', 'Regular']);
  });
});
