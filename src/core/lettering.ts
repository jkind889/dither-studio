/** How lines run: left to right, one letter under another, or turned a quarter either way */
export type WordDirection = 'across' | 'stacked' | 'down' | 'up';

/** Paper kept free on each side, as a share of the picture's shorter side */
export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface WordSettings {
  /** One row of lettering per line. Spaces at the start of a line indent it. */
  text: string;
  direction: WordDirection;
  /** Share of the room between the margins to fill, 0.2..2. 1 fits it exactly. */
  size: number;
  /** Lean in degrees, positive to the right */
  slant: number;
  /** Side of the squares the letters are built from, in pixels. 1 keeps them smooth. */
  chunk: number;
  /** Stretches every line to the full length, all equally tall */
  fill: boolean;
  /** Same for stacked letters, kept apart because it easily makes them very wide */
  fillStacked: boolean;
  /** Extra space between letters, as a share of the font size */
  letterSpacing: number;
  /** Space between lines, as a share of the line height */
  lineSpacing: number;
  /** Width of one indenting space, as a share of the room for a line */
  indent: number;
  margins: Margins;
  /** Place in the picture: 0 is left, 0.5 the middle, 1 right */
  alignX: number;
  /** 0 is the top, 0.5 the middle, 1 the bottom */
  alignY: number;
}

export const DEFAULT_WORDS: WordSettings = {
  text: 'SOFT\nNOISE',
  direction: 'across',
  size: 1,
  slant: 12,
  chunk: 1,
  fill: true,
  fillStacked: false,
  letterSpacing: 0,
  lineSpacing: 0.12,
  indent: 0.05,
  margins: { top: 0.04, right: 0.04, bottom: 0.04, left: 0.04 },
  alignX: 0.5,
  alignY: 0.5,
};

/** Letters are measured at this font size and then scaled into place. */
export const FONT_PX = 200;

/** Tight box around the ink of a letter or a run of letters, from its origin on the baseline */
export interface InkBox {
  left: number;
  right: number;
  ascent: number;
  descent: number;
}

export interface WordLine {
  /** Letters from top to bottom when stacked, otherwise the whole line as one box */
  boxes: InkBox[];
  /** Number of indenting spaces */
  indent: number;
}

/** Canvas `setTransform` arguments that put ink, drawn at the origin, in its place */
export type InkTransform = [a: number, b: number, c: number, d: number, e: number, f: number];

/** Between stacked letters at letter spacing 0, and for a space among them, in font sizes */
const STACK_GAP = 0.12;
const STACK_SPACE = 0.35;
/** Indents leave at least this share of the room to the letters. */
const MAX_INDENT = 0.8;
/** A steep slant takes at most this share of the room, so the letters keep some width. */
const MAX_LEAN = 0.7;

/** Splits text into lines. Empty lines inside it stay, as empty rows. */
export function splitLines(text: string): { text: string; indent: number }[] {
  const lines = text.split('\n').map((raw) => {
    const line = raw.trimEnd();
    const trimmed = line.trimStart();
    return { text: trimmed, indent: line.length - trimmed.length };
  });
  const first = lines.findIndex((l) => l.text);
  if (first < 0) return [];
  let end = lines.length;
  while (!lines[end - 1]!.text) end--;
  return lines.slice(first, end);
}

const isBlank = (b: InkBox) => b.right <= b.left || b.ascent + b.descent <= 0;

/**
 * A line in its own units, with every box moved to its place in it. Stacked letters all step down
 * equally, by a slot that fits the tallest of them, so short letters don't break the rhythm.
 */
function assemble(
  { boxes }: WordLine,
  stacked: boolean,
  slot: { ascent: number; height: number },
  letterSpacing: number,
) {
  let cursor = 0;
  let tallest = 0;
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  const placed = boxes.map((b) => {
    const h = b.ascent + b.descent;
    const blank = isBlank(b);
    const x = stacked ? -(b.left + b.right) / 2 : 0;
    const y = stacked ? cursor + slot.ascent : 0;
    cursor += (blank ? STACK_SPACE : STACK_GAP + letterSpacing) * FONT_PX + (blank ? 0 : slot.height);
    if (!blank) {
      tallest = Math.max(tallest, h);
      x0 = Math.min(x0, x + b.left);
      x1 = Math.max(x1, x + b.right);
      y0 = Math.min(y0, y - b.ascent);
      y1 = Math.max(y1, y + b.descent);
    }
    return { x, y, middle: y + (b.descent - b.ascent) / 2 };
  });
  const empty = tallest === 0;
  return {
    placed,
    tallest,
    empty,
    midX: empty ? 0 : (x0 + x1) / 2,
    midY: empty ? 0 : (y0 + y1) / 2,
    w: empty ? 0 : x1 - x0,
    h: empty ? 0 : y1 - y0,
  };
}

/**
 * Arranges lines of lettering between the margins of a width x height picture.
 * Returns one transform for every box of every line.
 *
 * Lines run "along" one axis and follow each other "across" the other. Turned lines are laid out
 * on a picture lying on its side, which is then turned with them.
 */
export function layoutWords(
  lines: WordLine[],
  width: number,
  height: number,
  settings: Omit<WordSettings, 'text' | 'chunk'>,
): InkTransform[][] {
  const { direction, size, slant, letterSpacing, lineSpacing, indent, margins } = settings;
  const { alignX, alignY } = settings;
  const stacked = direction === 'stacked';
  const fill = stacked ? settings.fillStacked : settings.fill;
  const letters = lines.flatMap((l) => l.boxes).filter((b) => !isBlank(b));
  const ascent = Math.max(...letters.map((b) => b.ascent));
  const slot = { ascent, height: ascent + Math.max(...letters.map((b) => b.descent)) };
  const items = lines.map((l) => assemble(l, stacked, slot, letterSpacing));
  const inked = items.filter((l) => !l.empty);
  if (inked.length === 0) return lines.map(() => []);

  const short = Math.min(width, height);
  const { top, right, bottom, left } = margins;
  const spanX = { length: width, before: left * short, after: right * short, align: alignX };
  const spanY = { length: height, before: top * short, after: bottom * short, align: alignY };
  const flip = (s: typeof spanX) => ({
    length: s.length,
    before: s.after,
    after: s.before,
    align: 1 - s.align,
  });
  const along = direction === 'across' ? spanX : direction === 'up' ? flip(spanY) : spanY;
  const across = direction === 'across' ? spanY : direction === 'down' ? flip(spanX) : spanX;
  const spaceAlong = Math.max(1e-6, along.length - along.before - along.after);
  const spaceAcross = Math.max(1e-6, across.length - across.before - across.after);
  const roomAlong = spaceAlong * size;
  const roomAcross = spaceAcross * size;

  const lean = Math.tan((slant * Math.PI) / 180);
  const steep = Math.abs(lean);
  const rows = lines.length + (lines.length - 1) * lineSpacing;
  const indents = lines.map((l) => Math.min(MAX_INDENT, l.indent * indent) * roomAlong);

  // Leaning makes a horizontal line longer, but a column of stacked letters wider.
  const sizes = items.map((l, i) => {
    const extra = steep * l.tallest;
    return {
      length: stacked ? l.h : l.w,
      thickness: stacked ? l.w : l.h,
      leanLength: stacked ? 0 : extra,
      leanThickness: stacked ? extra : 0,
      room: roomAlong - indents[i]!,
      empty: l.empty,
    };
  });
  const solid = sizes.filter((s) => !s.empty);
  const thickest = Math.max(...solid.map((s) => s.thickness + s.leanThickness));
  const even = Math.min(
    roomAcross / (rows * thickest),
    ...solid.map((s) => s.room / (s.length + s.leanLength)),
  );
  let row = even * thickest;
  if (fill) {
    row = roomAcross / rows;
    if (!stacked && steep > 0) {
      row = Math.min(row, ...solid.map((s) => (s.room * MAX_LEAN) / steep));
    }
  }
  const startAlong = along.before + along.align * (spaceAlong - roomAlong);
  const startAcross = across.before + across.align * (spaceAcross - row * rows);

  return items.map((line, i) => {
    if (line.empty) return line.placed.map((): InkTransform => [0, 0, 0, 0, 0, 0]);
    const s = sizes[i]!;
    let scaleAlong = even;
    let scaleAcross = even;
    if (fill && stacked) {
      scaleAlong = s.room / s.length;
      if (steep > 0) scaleAlong = Math.min(scaleAlong, (row * MAX_LEAN) / s.leanThickness);
      scaleAcross = (row - s.leanThickness * scaleAlong) / s.thickness;
    } else if (fill) {
      scaleAcross = row / s.thickness;
      scaleAlong = (s.room - steep * row) / s.length;
    }
    // The slant leans on the vertical scale, which runs across the line unless it is stacked.
    const drawn = s.length * scaleAlong + s.leanLength * scaleAcross;
    // Indents push lines away from the side they are aligned to.
    const begin = startAlong + (along.align === 1 ? 0 : indents[i]!);
    const centerAlong = begin + along.align * (s.room - drawn) + drawn / 2;
    const centerAcross = startAcross + row * (i * (1 + lineSpacing) + 0.5);

    const [cx, cy, sx, sy] = stacked
      ? [centerAcross, centerAlong, scaleAcross, scaleAlong]
      : [centerAlong, centerAcross, scaleAlong, scaleAcross];
    return line.placed.map(({ x, y, middle }): InkTransform => {
      // Leaning about their own middle keeps lines and stacked letters centered.
      const e = cx + (x - line.midX) * sx - lean * (y - middle) * sy;
      const f = cy + (y - line.midY) * sy;
      if (direction === 'down') return [0, sx, -sy, -lean * sy, width - f, e];
      if (direction === 'up') return [0, -sx, sy, lean * sy, f, height - e];
      return [sx, 0, -lean * sy, sy, e, f];
    });
  });
}
