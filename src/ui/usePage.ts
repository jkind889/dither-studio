import { useEffect, useMemo, useState } from 'react';
import {
  fillPage,
  getPage,
  layoutPage,
  PAGES,
  REFERENCE_SIDE,
  visibleShare,
  type PageId,
  type PageSize,
} from '../core/page';
import type { PixelBuffer } from '../core/types';

const STORAGE_KEY = 'dither-studio:page';

interface SavedPage {
  id: PageId;
  isLandscape: boolean;
}

function loadPage(): SavedPage {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<SavedPage> | null;
    const id = PAGES.find((p) => p.id === saved?.id)?.id;
    if (id) return { id, isLandscape: saved?.isLandscape === true };
  } catch {
    // Unreadable or refused storage starts from the default.
  }
  return { id: 'picture', isLandscape: false };
}

/** The page that the picture fills, and the picture laid out on it, one pixel per dot */
export function usePage(full: PixelBuffer, small: PixelBuffer, pixelScale: number) {
  const [{ id, isLandscape }, setPage] = useState(loadPage);
  /** Which part of the picture stays when it is cropped, 0..1 */
  const [position, setPosition] = useState(0.5);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ id, isLandscape }));
    } catch {
      // Not worth a warning: only the page choice is lost.
    }
  }, [id, isLandscape]);

  const page = useMemo(() => getPage(id, isLandscape), [id, isLandscape]);
  /** Small pictures at their own size are reduced by whole steps later, with nothing cut or added. */
  const isPlain = !page && Math.max(full.width, full.height) <= REFERENCE_SIDE;
  const target = useMemo<PageSize>(
    () => page ?? { width: full.width, height: full.height, ppi: null },
    [page, full],
  );

  const fitted = useMemo(
    () => (isPlain ? full : fillPage(full, target, layoutPage(target, pixelScale), position)),
    [isPlain, full, target, pixelScale, position],
  );
  /** The part of the picture that is on the page, before any dithering */
  const original = useMemo(() => {
    if (!page) return small;
    const { width, height } = page;
    const shrink = Math.min(1, REFERENCE_SIDE / Math.max(width, height));
    const view = {
      width: Math.round(width * shrink),
      height: Math.round(height * shrink),
      ppi: null,
    };
    return fillPage(small, view, { cell: 1, columns: view.width, rows: view.height }, position);
  }, [page, small, position]);

  const cell = isPlain ? Math.max(1, Math.floor(pixelScale)) : layoutPage(target, pixelScale).cell;
  const share = page ? visibleShare(full, page) : { x: 1, y: 1 };

  return {
    id,
    setId: (next: PageId) => setPage((p) => ({ ...p, id: next })),
    isLandscape,
    setIsLandscape: (next: boolean) => setPage((p) => ({ ...p, isLandscape: next })),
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
