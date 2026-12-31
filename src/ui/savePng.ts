import { triggerDownload } from '../core/exporters';
import { insideBorder, type Border, type PageSize } from '../core/page';
import { withPpi } from '../core/pngPpi';
import type { PixelBuffer } from '../core/types';
import { paint } from './CanvasViewport';

/** Every pixel as a crisp square of `cell` × `cell` */
export function enlarge(picture: PixelBuffer, cell: number): HTMLCanvasElement {
  const small = document.createElement('canvas');
  paint(small, picture);
  const canvas = document.createElement('canvas');
  canvas.width = picture.width * cell;
  canvas.height = picture.height * cell;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

/** Saves the picture at exactly the size of the page. Dots that stick out are cut off. */
export async function savePng(
  picture: HTMLCanvasElement,
  page: PageSize,
  border: Border | null,
  filename: string,
): Promise<void> {
  const { width, height, ppi } = page;
  let sheet = picture;
  if (picture.width !== width || picture.height !== height) {
    sheet = document.createElement('canvas');
    sheet.width = width;
    sheet.height = height;
    const ctx = sheet.getContext('2d');
    if (!ctx) throw new Error('This browser could not make a PNG this large.');
    const inside = insideBorder(page, border?.size ?? 0);
    if (border) {
      ctx.fillStyle = border.hex;
      ctx.fillRect(0, 0, width, height);
      // Transparent parts of the picture stay transparent.
      ctx.clearRect(border.size, border.size, inside.width, inside.height);
    }
    ctx.beginPath();
    ctx.rect(border?.size ?? 0, border?.size ?? 0, inside.width, inside.height);
    ctx.clip();
    ctx.drawImage(picture, border?.size ?? 0, border?.size ?? 0);
  }
  const blob = await new Promise<Blob | null>((done) => sheet.toBlob(done, 'image/png'));
  if (!blob) throw new Error('This browser could not make a PNG this large.');
  if (!ppi) {
    triggerDownload(blob, filename);
    return;
  }
  const bytes = withPpi(new Uint8Array(await blob.arrayBuffer()), ppi);
  triggerDownload(new Blob([bytes.buffer as ArrayBuffer], { type: 'image/png' }), filename);
}
