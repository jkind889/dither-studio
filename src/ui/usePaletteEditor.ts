import { useCallback, useMemo, useState } from 'react';
import { hexToRgb, MAX_INKS, MIN_INKS, relativeLuminance } from '../core/color';
import { triggerDownload } from '../core/exporters';
import {
  addPalette,
  editPalette,
  pickDistinctColors,
  renameCurrentPalette,
  removeCurrentPalette,
  uniqueColors,
  type PaletteBook,
} from '../core/palettes';
import { exportPaletteToAco, parseAcoPalette } from '../core/photoshop';
import { extractOklabPalette } from '../core/quantize';
import type { PixelBuffer } from '../core/types';
import { usePaletteBook } from './usePaletteBook';

/** For settings that point at an ink by its number */
export interface InkListeners {
  /** The inks were replaced, so old numbers mean unrelated colors. Wrap it in `useCallback`. */
  onSwitch?: () => void;
  onRemove?: (index: number) => void;
}

/** The palette in use, and everything that changes it */
export function usePaletteEditor({ onSwitch, onRemove }: InkListeners = {}) {
  const { book, setBook, isSaved } = usePaletteBook();
  const { colors: hexes } = book.current;
  const [notice, setNotice] = useState<string | null>(null);
  /** The palettes as they were before a deletion, until something else changes them */
  const [deletedFrom, setDeletedFrom] = useState<PaletteBook | null>(null);
  const [extractCount, setExtractCount] = useState(4);
  const rgb = useMemo(() => hexes.map(hexToRgb), [hexes]);

  /** Switches to other colors. The palette in use stays in the menu. */
  const switchTo = useCallback(
    (change: (book: PaletteBook) => PaletteBook) => {
      setBook(change);
      setNotice(null);
      setDeletedFrom(null);
      onSwitch?.();
    },
    [setBook, onSwitch],
  );

  /** Changes the palette in use without leaving it */
  const change = (edit: (book: PaletteBook) => PaletteBook) => {
    setBook(edit);
    setNotice(null);
    setDeletedFrom(null);
  };
  const editInks = (edit: (colors: string[]) => string[]) => change((b) => editPalette(b, edit));

  const importAco = useCallback(
    async (file: File) => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const found = uniqueColors(parseAcoPalette(bytes).map((swatch) => swatch.hex));
        if (found.length < MIN_INKS) {
          setNotice(`${file.name} has fewer than ${MIN_INKS} different usable colors.`);
          return;
        }
        const name = file.name.replace(/\.aco$/i, '') || 'Imported';
        switchTo((b) => addPalette(b, name, pickDistinctColors(found, MAX_INKS)));
        if (found.length > MAX_INKS) {
          setNotice(
            `${file.name} has ${found.length} colors. Kept the ${MAX_INKS} most different ones.`,
          );
        }
      } catch (err) {
        setNotice(err instanceof Error ? err.message : 'Failed to parse .ACO swatches');
      }
    },
    [switchTo],
  );

  return {
    book,
    isSaved,
    hexes,
    rgb,
    notice,
    canUndo: deletedFrom !== null,
    extractCount,
    setExtractCount,
    switchTo,
    editInks,
    importAco,
    rename: (name: string) => change((b) => renameCurrentPalette(b, name)),
    removeInk: (index: number) => {
      editInks((colors) => colors.filter((_, i) => i !== index));
      onRemove?.(index);
    },
    deleteCurrent: () => {
      switchTo(removeCurrentPalette);
      setNotice(`Deleted ${book.current.name}.`);
      setDeletedFrom(book);
    },
    undoDelete: () => {
      if (deletedFrom) switchTo(() => deletedFrom);
    },
    extractFrom: (picture: PixelBuffer) => {
      const extracted = extractOklabPalette(picture, extractCount);
      const unique = Array.from(new Set(extracted));
      if (unique.length === 1) {
        const only = unique[0]!;
        const contrast = relativeLuminance(hexToRgb(only)) > 0.5 ? '#111111' : '#f4f2eb';
        const pair = [only, contrast].sort(
          (a, b) => relativeLuminance(hexToRgb(a)) - relativeLuminance(hexToRgb(b)),
        );
        switchTo((b) => addPalette(b, 'Extracted', pair));
      } else if (unique.length >= 2) {
        switchTo((b) => addPalette(b, 'Extracted', unique));
      }
      if (unique.length < extractCount) {
        setNotice(
          `This image only has ${unique.length} distinct ${unique.length === 1 ? 'color' : 'colors'}.`,
        );
      }
    },
    exportAco: () => {
      const bytes = exportPaletteToAco(rgb, hexes);
      triggerDownload(
        new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' }),
        // The name comes back on import. These characters are not allowed in file names.
        `${book.current.name.replace(/[\\/:*?"<>|]/g, '-')}.aco`,
      );
    },
  };
}

export type PaletteEditor = ReturnType<typeof usePaletteEditor>;
