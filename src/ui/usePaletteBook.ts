import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import {
  adoptCustomPalettes,
  DEFAULT_PALETTE_BOOK,
  parseCustomPalettes,
  selectPalette,
  serializeCustomPalettes,
  type PaletteBook,
} from '../core/palettes';

/** Palettes and the selection are saved apart, so two tabs can each show their own palette. */
const PALETTES_KEY = 'dither-studio:palettes';
const SELECTED_KEY = 'dither-studio:palette-in-use';

function loadBook(): PaletteBook {
  try {
    const custom = parseCustomPalettes(localStorage.getItem(PALETTES_KEY));
    const selected = localStorage.getItem(SELECTED_KEY) ?? '';
    return selectPalette({ ...DEFAULT_PALETTE_BOOK, custom }, selected);
  } catch {
    return DEFAULT_PALETTE_BOOK;
  }
}

/** Palette state that is still there on the next visit, in this browser on this device. */
export function usePaletteBook(): {
  book: PaletteBook;
  setBook: Dispatch<SetStateAction<PaletteBook>>;
  /** False when the browser refuses storage, for example in some private windows */
  isSaved: boolean;
} {
  const [book, setBook] = useState(loadBook);
  const [isSaved, setIsSaved] = useState(true);
  const { custom, current } = book;

  useEffect(() => {
    try {
      localStorage.setItem(PALETTES_KEY, serializeCustomPalettes(custom));
      localStorage.setItem(SELECTED_KEY, current.id);
      setIsSaved(true);
    } catch {
      setIsSaved(false);
    }
  }, [custom, current.id]);

  // Without this, a tab opened earlier would overwrite palettes made in a newer one.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== PALETTES_KEY || e.newValue === null) return;
      const saved = parseCustomPalettes(e.newValue);
      setBook((mine) => adoptCustomPalettes(mine, saved));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return { book, setBook, isSaved };
}
