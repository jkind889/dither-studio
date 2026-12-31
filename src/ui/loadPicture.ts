import { REFERENCE_SIDE } from '../core/page';
import type { PixelBuffer } from '../core/types';

/** Longest side that is kept, which is that of the largest page */
const MAX_SIDE = 5100;

export interface Picture {
  name: string;
  /** Full size, or as much of it as any page can use */
  full: PixelBuffer;
  /** Small enough to show next to the preview */
  small: PixelBuffer;
}

function drawWithin(image: HTMLImageElement, maxSide: number): PixelBuffer {
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not acquire 2D context');
  ctx.drawImage(image, 0, 0, width, height);
  return { width, height, data: ctx.getImageData(0, 0, width, height).data };
}

export async function loadPicture(file: File): Promise<Picture> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new Error(`${file.name} could not be opened as a picture.`);
    });
    const full = drawWithin(image, MAX_SIDE);
    const isSmall = Math.max(full.width, full.height) <= REFERENCE_SIDE;
    return { name: file.name, full, small: isSmall ? full : drawWithin(image, REFERENCE_SIDE) };
  } finally {
    URL.revokeObjectURL(url);
  }
}
