import { useMemo, useState } from 'react';
import {
  DEFAULT_PATTERN_BOOK,
  parseCustomPatterns,
  selectPattern,
  type Pattern,
  type PatternBook,
} from '../core/patterns';
import type { PatternGrid } from '../core/types';
import { useSavedBook, type SavedBookConfig } from './useSavedBook';

const CONFIG: SavedBookConfig<Pattern> = {
  itemsKey: 'dither-studio:patterns',
  selectedKey: 'dither-studio:pattern-in-use',
  initial: DEFAULT_PATTERN_BOOK,
  select: selectPattern,
  serialize: JSON.stringify,
  parse: parseCustomPatterns,
};

const UNDO_LIMIT = 100;

export interface PatternStudio {
  book: PatternBook;
  /** The pattern in use, without its name, so renaming it renders nothing again */
  grid: PatternGrid;
  isSaved: boolean;
  canUndo: boolean;
  /**
   * Changes the patterns as one step that can be undone. With `joins`, the change belongs to the
   * step before it, like the rest of a brush stroke.
   */
  change: (edit: (book: PatternBook) => PatternBook, joins?: boolean) => void;
  /** Switches to another pattern. Not a step of its own. */
  select: (id: string) => void;
  undo: () => void;
}

export function usePatternBook(): PatternStudio {
  const [past, setPast] = useState<PatternBook[]>([]);
  // Going back to before another tab's change would delete what was made there.
  const { book, setBook, isSaved } = useSavedBook(CONFIG, () => setPast([]));
  const { size, cells } = book.current;
  const grid = useMemo<PatternGrid>(() => ({ size, cells }), [size, cells]);

  return {
    book,
    grid,
    isSaved,
    canUndo: past.length > 0,
    change: (edit, joins = false) => {
      if (!joins) setPast((steps) => [...steps, book].slice(-UNDO_LIMIT));
      setBook(edit);
    },
    select: (id) => setBook((b) => selectPattern(b, id)),
    undo: () => {
      const before = past[past.length - 1];
      if (!before) return;
      setBook(before);
      setPast(past.slice(0, -1));
    },
  };
}
