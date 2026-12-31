import { GLOW_SCALE, glowLayer, stillGlowScale } from '../core/glow';
import type { PixelBuffer, RGB } from '../core/types';

function putBuffer(canvas: HTMLCanvasElement, { width, height, data }: PixelBuffer): void {
  canvas.width = width;
  canvas.height = height;
  canvas
    .getContext('2d')
    ?.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
}

/** Fills `target` with the enlarged picture and adds the light, which is smooth between pixels. */
function compose(
  target: HTMLCanvasElement,
  picture: HTMLCanvasElement,
  light: HTMLCanvasElement,
  scale: number,
  amount: number,
): CanvasRenderingContext2D | null {
  const w = picture.width * scale;
  const h = picture.height * scale;
  if (target.width !== w) target.width = w;
  if (target.height !== h) target.height = h;
  const ctx = target.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(picture, 0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = amount;
  ctx.drawImage(light, 0, 0, w, h);
  ctx.restore();
  return ctx;
}

/** Draws a dithered video frame enlarged onto `target`, with light spilling from one of its inks. */
export function drawGlow(
  picture: HTMLCanvasElement,
  target: HTMLCanvasElement,
  scratch: HTMLCanvasElement,
  ink: RGB,
  amount: number,
  scale = GLOW_SCALE,
): void {
  const { width, height } = picture;
  const pixels = picture.getContext('2d')?.getImageData(0, 0, width, height);
  if (!pixels) return;
  putBuffer(scratch, glowLayer(pixels, ink));
  compose(target, picture, scratch, scale, amount);
}

/**
 * A finished still enlarged by `scale`, with light spilling from one ink. `dithered` is the
 * picture before its layers, which shows where that ink is.
 */
export function drawGlowingPicture(
  finished: PixelBuffer,
  dithered: PixelBuffer,
  ink: RGB,
  amount: number,
  scale: number,
): HTMLCanvasElement {
  const [picture, light, target] = [0, 1, 2].map(() => document.createElement('canvas'));
  putBuffer(picture!, finished);
  putBuffer(light!, glowLayer(dithered, ink, finished));
  compose(target!, picture!, light!, scale, amount);
  return target!;
}

/** The same, at a size that suits the screen */
export function glowPicture(
  finished: PixelBuffer,
  dithered: PixelBuffer,
  ink: RGB,
  amount: number,
  maxSide?: number,
): PixelBuffer {
  const scale = stillGlowScale(finished.width, finished.height, maxSide);
  const canvas = drawGlowingPicture(finished, dithered, ink, amount, scale);
  const { width, height } = canvas;
  const pixels = canvas.getContext('2d')?.getImageData(0, 0, width, height);
  return pixels ? { width, height, data: pixels.data } : finished;
}
