import { layoutPage, visibleShare, type PageSize } from '../page';

export type VideoShape = 'video' | 'reel' | 'wide';

export const VIDEO_SHAPES: { id: VideoShape; name: string }[] = [
  { id: 'video', name: "Video's own shape" },
  { id: 'reel', name: '9:16, tall for reels' },
  { id: 'wide', name: '16:9, wide' },
];

const SIZES: Record<Exclude<VideoShape, 'video'>, PageSize> = {
  reel: { width: 1080, height: 1920, ppi: null },
  wide: { width: 1920, height: 1080, ppi: null },
};

/** Part of a video, in its own pixels */
export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShapedVideo {
  crop: Crop;
  /** Dithered pixels */
  width: number;
  height: number;
}

/**
 * The part of a video that fills a shape, and how many dots cover it. The dots divide the saved
 * size evenly, so all of them come out the same. `position` is 0 for the left or top, 1 for the
 * right or bottom. `reference` is the long side that pixel scale counts from.
 */
export function shapeVideo(
  video: { width: number; height: number },
  shape: Exclude<VideoShape, 'video'>,
  position: number,
  pixelScale: number,
  reference: number,
): ShapedVideo {
  const size = SIZES[shape];
  const share = visibleShare(video, size);
  const width = video.width * share.x;
  const height = video.height * share.y;
  const { columns, rows } = layoutPage(size, pixelScale, reference);
  return {
    crop: {
      x: (video.width - width) * position,
      y: (video.height - height) * position,
      width,
      height,
    },
    width: columns,
    height: rows,
  };
}

/** Side along which a shape cuts part of the video away, if any */
export function croppedSide(
  video: { width: number; height: number },
  shape: VideoShape,
): 'sideways' | 'upright' | null {
  if (shape === 'video') return null;
  const { x, y } = visibleShare(video, SIZES[shape]);
  return x < 0.999 ? 'sideways' : y < 0.999 ? 'upright' : null;
}

/** Saved pixels per dot: as many as fit in a full HD video, whichever way up */
export function movieCell(width: number, height: number): number {
  const fits = Math.min(
    1920 / Math.max(width, height),
    1080 / Math.min(width, height),
  );
  return Math.max(1, Math.floor(fits));
}

const FRAME_RATES = [24, 25, 30, 50, 60];

/** The usual frame rate closest to the gaps between a video's frames. Fast ones are halved. */
export function pickFrameRate(gaps: number[]): number {
  const sorted = gaps.filter((g) => g > 0.01 && g < 0.2).sort((a, b) => a - b);
  // Skipped frames only make gaps longer, so the shorter ones tell the rate.
  const gap = sorted[Math.floor(sorted.length / 4)];
  if (gap === undefined) return 30;
  const rate = FRAME_RATES.reduce((best, r) =>
    Math.abs(1 / r - gap) < Math.abs(1 / best - gap) ? r : best,
  );
  return rate > 30 ? rate / 2 : rate;
}
