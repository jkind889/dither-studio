import { hasKnownDuration } from './videoController';

/** Time between GIF frames, unless a long video has to be spread over fewer */
export const GIF_FRAME_MS = 80;

/** Keeps the raw frames of one capture within a few hundred megabytes */
export const MAX_GIF_FRAMES = 200;
export const MAX_GIF_SIDE = 720;

export interface GifLoopPlan {
  /** Positions in the video to capture, in seconds. Each is the middle of its frame. */
  times: number[];
  delayMs: number;
}

/**
 * Spreads one full turn of a video over evenly spaced frames that play back at its own speed.
 * Videos longer than `MAX_GIF_FRAMES` allows get fewer frames per second instead of being cut.
 * Null when the length is unknown.
 */
export function planGifLoop(duration: number): GifLoopPlan | null {
  if (!hasKnownDuration(duration)) return null;
  const wanted = Math.round((duration * 1000) / GIF_FRAME_MS);
  const count = Math.min(MAX_GIF_FRAMES, Math.max(1, wanted));
  const step = duration / count;
  return {
    times: Array.from({ length: count }, (_, i) => (i + 0.5) * step),
    delayMs: step * 1000,
  };
}

/**
 * Size of a GIF frame for a picture of `width` by `height` dithered pixels that is shown `scale`
 * times larger. Stays a whole multiple of the picture where that fits in `MAX_GIF_SIDE`.
 */
export function gifFrameSize(
  width: number,
  height: number,
  scale: number,
): { width: number; height: number } {
  const fitting = Math.floor(MAX_GIF_SIDE / Math.max(width, height));
  const multiple = Math.max(1, Math.min(scale, fitting));
  return { width: width * multiple, height: height * multiple };
}
