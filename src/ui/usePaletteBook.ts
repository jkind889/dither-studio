import {
  DEFAULT_PALETTE_BOOK,
  parseCustomPalettes,
  selectPalette,
  serializeCustomPalettes,
} from '../core/palettes';
import type { Palette } from '../core/types';
import { useSavedBook, type SavedBook, type SavedBookConfig } from './useSavedBook';

const CONFIG: SavedBookConfig<Palette> = {
  itemsKey: 'dither-studio:palettes',
  selectedKey: 'dither-studio:palette-in-use',
  initial: DEFAULT_PALETTE_BOOK,
  select: selectPalette,
  serialize: serializeCustomPalettes,
  parse: parseCustomPalettes,
};

/** Palette state that is still there on the next visit, in this browser on this device. */
export function usePaletteBook(): SavedBook<Palette> {
  return useSavedBook(CONFIG);
}
