import { rgbToHex } from './color';
import type { DitherResult, PixelBuffer } from './types';

/**
 * Exports a dithered indexed result into a compact, print-ready vector SVG
 * by run-length merging contiguous horizontal runs per palette color into
 * single `<path>` elements (crisp at infinite resolution).
 */
export function exportDitherToSvg(result: DitherResult, cellScale = 1): string {
  const { width, height } = result.buffer;
  const { indices, palette } = result;

  // Choose the most frequent palette index as the background fill to cut SVG size
  const counts = new Uint32Array(palette.length);
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]!;
    counts[idx] = counts[idx]! + 1;
  }

  let bgIndex = 0;
  for (let i = 1; i < counts.length; i++) {
    if (counts[i]! > counts[bgIndex]!) bgIndex = i;
  }

  const paths: string[][] = palette.map(() => []);

  for (let y = 0; y < height; y++) {
    let x = 0;
    const rowOffset = y * width;
    while (x < width) {
      const idx = indices[rowOffset + x]!;
      let runEnd = x + 1;
      while (runEnd < width && indices[rowOffset + runEnd] === idx) {
        runEnd++;
      }
      if (idx !== bgIndex) {
        const w = runEnd - x;
        paths[idx]!.push(`M${x * cellScale} ${y * cellScale}h${w * cellScale}v${cellScale}h-${w * cellScale}Z`);
      }
      x = runEnd;
    }
  }

  const svgW = width * cellScale;
  const svgH = height * cellScale;
  const bgHex = rgbToHex(palette[bgIndex]!);

  const layers = paths
    .map((segments, idx) => {
      if (idx === bgIndex || segments.length === 0) return '';
      return `  <path fill="${rgbToHex(palette[idx]!)}" d="${segments.join('')}"/>`;
    })
    .filter(Boolean)
    .join('\n');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" shape-rendering="crispEdges">`,
    `  <rect width="${svgW}" height="${svgH}" fill="${bgHex}"/>`,
    layers,
    `</svg>`,
  ].join('\n');
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportBufferToPng(
  buffer: PixelBuffer,
  scale = 1,
  filename = 'dither-studio.png',
): void {
  const canvas = document.createElement('canvas');
  canvas.width = buffer.width * scale;
  canvas.height = buffer.height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = buffer.width;
  srcCanvas.height = buffer.height;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) return;

  const imgData = new ImageData(
    new Uint8ClampedArray(buffer.data),
    buffer.width,
    buffer.height,
  );
  srcCtx.putImageData(imgData, 0, 0);

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(srcCanvas, 0, 0, canvas.width, canvas.height);

  canvas.toBlob((blob) => {
    if (blob) triggerDownload(blob, filename);
  }, 'image/png');
}
