import { useEffect, useMemo, useState } from 'react';
import {
  fillPage,
  getPage,
  insideBorder,
  layoutPage,
  MAX_BORDER,
  PAGES,
  REFERENCE_SIDE,
  snapBorder,
  visibleShare,
  type PageId,
  type PageSize,
} from '../core/page';
import type { PixelBuffer } from '../core/types';

const STORAGE_KEY = 'dither-studio:page';

/** Colors that a border can have, whatever the palette is */
export const BORDER_COLORS = ['white', 'lightest', 'darkest'] as const;
export type BorderColor = (typeof BORDER_COLORS)[number];

interface SavedPage {
  id: PageId;
  isLandscape: boolean;
  /** Share of the page's short side */
  border: number;
  borderColor: BorderColor;
}

const DEFAULT_PAGE: SavedPage = {
  id: 'picture',
  isLandscape: false,
  border: 0.045,
  borderColor: 'white',
};

function loadPage(): SavedPage {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<SavedPage> | null;
    const id = PAGES.find((p) => p.id === saved?.id)?.id;
    if (id) {
      const border = saved?.border;
      return {
        id,
        isLandscape: saved?.isLandscape === true,
        border:
          typeof border === 'number' && border >= 0 && border <= MAX_BORDER
            ? border
            : DEFAULT_PAGE.border,
        borderColor:
          BORDER_COLORS.find((c) => c === saved?.borderColor) ?? DEFAULT_PAGE.borderColor,
      };
    }
  } catch {
    // Unreadable or refused storage starts from the default.
  }
  return DEFAULT_PAGE;
}

/** The page that the picture fills, and the picture laid out on it, one pixel per dot */
export function usePage(full: PixelBuffer, small: PixelBuffer, pixelScale: number) {
  const [saved, setPage] = useState(loadPage);
  const { id, isLandscape, border: borderShare, borderColor } = saved;
  /** Which part of the picture stays when it is cropped, 0..1 */
  const [position, setPosition] = useState(0.5);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // Not worth a warning: only the page choice is lost.
    }
  }, [saved]);

  const page = useMemo(() => getPage(id, isLandscape), [id, isLandscape]);
  /** Small pictures at their own size are reduced by whole steps later, with nothing cut or added. */
  const isPlain = !page && Math.max(full.width, full.height) <= REFERENCE_SIDE;
  const target = useMemo<PageSize>(
    () => page ?? { width: full.width, height: full.height, ppi: null },
    [page, full],
  );
  // Taken from the whole page, so a wider border does not change the dots.
  const cell = isPlain ? Math.max(1, Math.floor(pixelScale)) : layoutPage(target, pixelScale).cell;
  const border = page ? snapBorder(page, borderShare, cell) : 0;
  const inside = useMemo(() => insideBorder(target, border), [target, border]);

  const fitted = useMemo(() => {
    if (isPlain) return full;
    const columns = Math.ceil(inside.width / cell);
    const rows = Math.ceil(inside.height / cell);
    return fillPage(full, inside, { cell, columns, rows }, position);
  }, [isPlain, full, inside, cell, position]);
  /** The part of the picture that is on the page, before any dithering */
  const original = useMemo(() => {
    if (!page) return small;
    const { width, height } = inside;
    const shrink = Math.min(1, REFERENCE_SIDE / Math.max(width, height));
    const view = {
      width: Math.round(width * shrink),
      height: Math.round(height * shrink),
      ppi: null,
    };
    return fillPage(small, view, { cell: 1, columns: view.width, rows: view.height }, position);
  }, [page, inside, small, position]);

  const share = page ? visibleShare(full, inside) : { x: 1, y: 1 };

  return {
    id,
    setId: (next: PageId) => setPage((p) => ({ ...p, id: next })),
    isLandscape,
    setIsLandscape: (next: boolean) => setPage((p) => ({ ...p, isLandscape: next })),
    borderShare,
    setBorderShare: (next: number) => setPage((p) => ({ ...p, border: next })),
    borderColor,
    setBorderColor: (next: BorderColor) => setPage((p) => ({ ...p, borderColor: next })),
    /** In exported pixels */
    border,
    position,
    setPosition,
    /** Side along which part of the picture is cropped away, if any */
    cropped: share.x < 0.999 ? ('sideways' as const) : share.y < 0.999 ? ('upright' as const) : null,
    fitted,
    /** What `fitted` still has to be reduced by */
    remainingScale: isPlain ? Math.max(1, Math.floor(pixelScale)) : 1,
    original,
    cell,
    /** Null when the export is simply as large as its dots */
    size: isPlain ? null : target,
  };
}

export type PageStudio = ReturnType<typeof usePage>;
