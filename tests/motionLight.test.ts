import { describe, expect, it } from 'vitest';
import {
  leadIn,
  MAX_FRAME_GAP,
  MotionLight,
  type MotionLightSettings,
} from '../src/core/media/motionLight';
import type { PixelBuffer } from '../src/core/types';

/** A gray scene with one lit pixel, or none */
function scene(litAt: number | null, width = 8): PixelBuffer {
  const data = new Uint8ClampedArray(width * 4);
  for (let x = 0; x < width; x++) {
    const v = x === litAt ? 60 : 40;
    data.set([v, v, v, 255], x * 4);
  }
  return { width, height: 1, data };
}
const SETTINGS: MotionLightSettings = { amount: 10, trail: 0.2, background: 0.5 };
const reds = (b: PixelBuffer) => Array.from({ length: b.width }, (_, x) => b.data[x * 4]!);

describe('MotionLight', () => {
  it('shows only the dimmed scene while nothing moves', () => {
    const light = new MotionLight();
    expect(light.see(scene(null), 0, 0.2)).toBe(false);
    expect(light.see(scene(null), 0.04, 0.2)).toBe(true);
    expect(reds(light.draw(SETTINGS))).toEqual(new Array(8).fill(20));
  });

  it('lights a faint moving spot far more than its own brightness', () => {
    const light = new MotionLight();
    light.see(scene(2), 0, 0.2);
    light.see(scene(3), 0.04, 0.2);
    const row = reds(light.draw(SETTINGS));
    expect(row[3]).toBe(220);
    expect(row[2]).toBeLessThan(35);
    expect(row[6]).toBe(20);
  });

  it('forgets a spot that stopped, sooner with a short trail', () => {
    const settle = (trail: number) => {
      const light = new MotionLight();
      light.see(scene(2), 0, trail);
      for (let i = 1; i <= 5; i++) {
        // Other pixels flicker, so each frame counts as new.
        const frame = scene(3);
        frame.data[7 * 4] = 40 + (i % 2);
        light.see(frame, i * 0.04, trail);
      }
      return reds(light.draw(SETTINGS))[3]!;
    };
    expect(settle(0.05)).toBeLessThan(settle(0.5));
  });

  it('leaves light along the way of a moving spot, fading with the trail', () => {
    const path = (trail: number) => {
      const light = new MotionLight();
      for (let x = 1; x <= 6; x++) light.see(scene(x), x * 0.04, trail);
      return reds(light.draw(SETTINGS)).slice(2, 7);
    };
    const long = path(0.5);
    for (let i = 1; i < long.length; i++) expect(long[i]!).toBeGreaterThan(long[i - 1]!);
    expect(long[0]!).toBeGreaterThan(100);
    expect(path(0.02)[0]!).toBeLessThan(40);
  });

  it('does not fade when the screen draws the same frame twice', () => {
    const light = new MotionLight();
    light.see(scene(2), 0, 0.2);
    light.see(scene(3), 0.04, 0.2);
    const first = light.draw(SETTINGS);
    expect(light.see(scene(3), 0.056, 0.2)).toBe(true);
    expect(light.draw(SETTINGS)).toEqual(first);
  });

  it('starts over after a jump or a change of size', () => {
    const light = new MotionLight();
    light.see(scene(2), 0, 0.2);
    expect(light.see(scene(5), MAX_FRAME_GAP + 0.1, 0.2)).toBe(false);
    expect(Math.max(...reds(light.draw(SETTINGS)))).toBe(30);
    expect(light.see(scene(5, 9), MAX_FRAME_GAP + 0.14, 0.2)).toBe(false);
  });

  it('keeps the color of the light', () => {
    const light = new MotionLight();
    const red = scene(null);
    red.data[0] = 60;
    light.see(scene(null), 0, 0.2);
    light.see(red, 0.04, 0.2);
    expect(Array.from(light.draw(SETTINGS).data.slice(0, 4))).toEqual([220, 20, 20, 255]);
  });
});

describe('leadIn', () => {
  it('leads up to a position in steps that count as movement', () => {
    const times = leadIn(3, 10);
    expect(times.at(-1)).toBe(3);
    expect(times[0]).toBeCloseTo(2.76);
    for (let i = 1; i < times.length; i++) {
      expect(times[i]! - times[i - 1]!).toBeGreaterThan(0);
      expect(times[i]! - times[i - 1]!).toBeLessThan(MAX_FRAME_GAP);
    }
  });

  it('comes from behind at the start of a video', () => {
    const times = leadIn(0.04, 10);
    expect(times.at(-1)).toBe(0.04);
    expect(times[0]).toBeCloseTo(0.28);
    expect(times.every((t) => t >= 0)).toBe(true);
  });

  it('gives up on videos that are too short or endless', () => {
    expect(leadIn(0.1, 0.2)).toEqual([]);
    expect(leadIn(0.1, NaN)).toEqual([]);
  });
});
