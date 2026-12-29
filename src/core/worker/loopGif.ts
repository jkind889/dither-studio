import { encodeRgbaGif } from '../gifEncoder';
import type { PixelBuffer } from '../types';

export interface LoopGifRequest {
  frames: PixelBuffer[];
  delayMs: number;
  /** Whole-number enlargement, so every dithered pixel stays a crisp square */
  scale: number;
  /** 256 if left out */
  maxColors?: number;
}

export type LoopGifResponse = { ok: true; bytes: Uint8Array } | { ok: false; error: string };

export function enlarge(source: PixelBuffer, scale: number): PixelBuffer {
  if (scale === 1) return source;
  const width = source.width * scale;
  const height = source.height * scale;
  // Whole pixels are copied at once.
  const from = new Uint32Array(source.data.slice().buffer);
  const to = new Uint32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / scale) * source.width;
    for (let x = 0; x < width; x++) to[y * width + x] = from[row + Math.floor(x / scale)]!;
  }
  return { width, height, data: new Uint8ClampedArray(to.buffer) };
}

/** Encodes an endlessly repeating GIF. Up to `maxColors` colors are kept exactly. */
export function encodeLoopGif({ frames, delayMs, scale, maxColors = 256 }: LoopGifRequest): Uint8Array {
  return encodeRgbaGif(
    frames.map((frame) => ({ buffer: enlarge(frame, scale), delayMs })),
    maxColors,
  );
}

/** Encodes on a short-lived worker, or on this thread when workers are unavailable. */
export function encodeLoopGifAsync(request: LoopGifRequest): Promise<Uint8Array> {
  const here = async () => encodeLoopGif(request);
  if (typeof Worker !== 'function') return here();
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      // Vite only bundles the worker if this expression is written out in full.
      worker = new Worker(new URL('./loopGifWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve(here());
      return;
    }
    worker.onmessage = ({ data }: MessageEvent<LoopGifResponse>) => {
      worker.terminate();
      if (data.ok) resolve(data.bytes);
      else reject(new Error(data.error));
    };
    // A script that fails to load is reported here, not by the constructor.
    worker.onerror = () => {
      worker.terminate();
      resolve(here());
    };
    worker.postMessage(request);
  });
}
