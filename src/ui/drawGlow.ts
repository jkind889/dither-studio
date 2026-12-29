import { GLOW_SCALE, glowLayer } from '../core/glow';
import type { RGB } from '../core/types';

/** Draws a dithered picture enlarged onto `target`, with light spilling from one of its inks. */
export function drawGlow(
  picture: HTMLCanvasElement,
  target: HTMLCanvasElement,
  scratch: HTMLCanvasElement,
  ink: RGB,
  amount: number,
): void {
  const { width, height } = picture;
  const pixels = picture.getContext('2d')?.getImageData(0, 0, width, height);
  const ctx = target.getContext('2d', { willReadFrequently: true });
  scratch.width = width;
  scratch.height = height;
  const layerCtx = scratch.getContext('2d');
  if (!pixels || !ctx || !layerCtx) return;
  const layer = glowLayer(pixels, ink);
  layerCtx.putImageData(new ImageData(new Uint8ClampedArray(layer.data), width, height), 0, 0);

  const w = width * GLOW_SCALE;
  const h = height * GLOW_SCALE;
  if (target.width !== w) target.width = w;
  if (target.height !== h) target.height = h;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(picture, 0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = amount;
  ctx.drawImage(scratch, 0, 0, w, h);
  ctx.restore();
}
