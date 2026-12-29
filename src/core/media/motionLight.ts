import type { PixelBuffer } from '../types';

export interface MotionLightSettings {
  /** How strongly movement lights up. 0 turns it off. */
  amount: number;
  /** Seconds it takes light to fade where something has moved away */
  trail: number;
  /** Share of the still scene that stays visible, 0 to 1 */
  background: number;
}

export const DEFAULT_MOTION_LIGHT: MotionLightSettings = {
  amount: 0,
  trail: 0.2,
  background: 0.25,
};

/** Frames further apart than this, in seconds, say nothing about movement. */
export const MAX_FRAME_GAP = 0.25;

const LEAD_STEPS = 3;
const LEAD_STEP = 0.08;

/**
 * Positions to visit before `time` to find out what is moving there, ending in `time` itself.
 * They lead up to it, or back to it at the very start of a video. Empty when the video is too
 * short to tell.
 */
export function leadIn(time: number, duration: number): number[] {
  const length = LEAD_STEPS * LEAD_STEP;
  const direction = time >= length ? -1 : 1;
  if (!(time + direction * length <= duration)) return [];
  return Array.from(
    { length: LEAD_STEPS + 1 },
    (_, i) => time + direction * (LEAD_STEPS - i) * LEAD_STEP,
  );
}

/**
 * Lights up what just became brighter. It remembers how the scene has looked lately and compares
 * each frame with that, so a steady camera is needed. Works on light, so a dark shape shows up as
 * the brightness it uncovers.
 */
export class MotionLight {
  private frame: PixelBuffer | null = null;
  /** Red, green and blue of the recent past, without the newest frame */
  private past = new Float32Array(0);
  private time = 0;

  /**
   * Takes in the video's frame at `time`. A repeated frame changes nothing, so it can be drawn
   * again with other settings. Returns false after a jump, when there is no past to compare with.
   */
  see(frame: PixelBuffer, time: number, trail: number): boolean {
    const before = this.frame;
    const gap = Math.abs(time - this.time);
    if (
      !before ||
      before.width !== frame.width ||
      before.height !== frame.height ||
      gap > MAX_FRAME_GAP
    ) {
      this.past = new Float32Array((frame.data.length / 4) * 3);
      for (let i = 0, p = 0; i < this.past.length; i += 3, p += 4) {
        this.past[i] = frame.data[p]!;
        this.past[i + 1] = frame.data[p + 1]!;
        this.past[i + 2] = frame.data[p + 2]!;
      }
      this.frame = frame;
      this.time = time;
      return false;
    }
    // Screens refresh more often than videos do. The clock waits for a frame that is really new.
    if (isSameFrame(before, frame)) return true;

    const share = 1 - Math.exp(-gap / Math.max(0.001, trail));
    const { past } = this;
    for (let i = 0, p = 0; i < past.length; i += 3, p += 4) {
      past[i]! += share * (before.data[p]! - past[i]!);
      past[i + 1]! += share * (before.data[p + 1]! - past[i + 1]!);
      past[i + 2]! += share * (before.data[p + 2]! - past[i + 2]!);
    }
    this.frame = frame;
    this.time = time;
    return true;
  }

  /** Forgets the scene, so the next frame starts over. */
  reset(): void {
    this.frame = null;
  }

  /** The newest frame as movement light over a dimmed scene */
  draw({ amount, background }: MotionLightSettings): PixelBuffer {
    if (!this.frame) throw new Error('No frame has been seen yet');
    const { width, height, data } = this.frame;
    const { past } = this;
    const out = new Uint8ClampedArray(data.length);
    for (let i = 0, p = 0; i < past.length; i += 3, p += 4) {
      for (let c = 0; c < 3; c++) {
        const was = past[i + c]!;
        const gain = data[p + c]! - was;
        out[p + c] = was * background + (gain > 0 ? gain * amount : 0);
      }
      out[p + 3] = data[p + 3]!;
    }
    return { width, height, data: out };
  }
}

function isSameFrame(a: PixelBuffer, b: PixelBuffer): boolean {
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}
