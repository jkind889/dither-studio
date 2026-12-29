import { describe, expect, it } from 'vitest';
import {
  GIF_FRAME_MS,
  gifFrameSize,
  MAX_GIF_FRAMES,
  MAX_GIF_SIDE,
  planGifLoop,
} from '../src/core/media/gifCapture';

describe('planGifLoop', () => {
  it.each([0.5, 2, 7.559, 16])('covers all of a %d second video at its own speed', (duration) => {
    const { times, delayMs } = planGifLoop(duration)!;
    expect(times.length * delayMs).toBeCloseTo(duration * 1000, 6);
    expect(Math.abs(delayMs - GIF_FRAME_MS)).toBeLessThan(10);
    expect(times[0]!).toBeCloseTo(delayMs / 2000, 9);
    expect(duration - times.at(-1)!).toBeCloseTo(delayMs / 2000, 9);
  });

  it('spaces frames evenly, so the last leads into the first', () => {
    const { times, delayMs } = planGifLoop(3)!;
    for (let i = 1; i < times.length; i++) {
      expect((times[i]! - times[i - 1]!) * 1000).toBeCloseTo(delayMs, 6);
    }
  });

  it('slows the frame rate of long videos instead of cutting them', () => {
    const { times, delayMs } = planGifLoop(60)!;
    expect(times).toHaveLength(MAX_GIF_FRAMES);
    expect(times.length * delayMs).toBeCloseTo(60_000, 6);
  });

  it('takes one frame from a video shorter than a frame', () => {
    expect(planGifLoop(0.01)!.times).toEqual([0.005]);
  });

  it.each([0, NaN, Infinity])('has no plan for a length of %d', (duration) => {
    expect(planGifLoop(duration)).toBeNull();
  });
});

describe('gifFrameSize', () => {
  it('keeps the picture as it is when it is not enlarged', () => {
    expect(gifFrameSize(405, 720, 1)).toEqual({ width: 405, height: 720 });
  });

  it('uses the largest whole multiple that fits', () => {
    expect(gifFrameSize(135, 240, 4)).toEqual({ width: 405, height: 720 });
    expect(gifFrameSize(90, 160, 4)).toEqual({ width: 360, height: 640 });
  });

  it('never enlarges past the limit', () => {
    for (const side of [120, 361, 720]) {
      const { width, height } = gifFrameSize(side, side, 4);
      expect(Math.max(width, height)).toBeLessThanOrEqual(MAX_GIF_SIDE);
    }
  });
});
