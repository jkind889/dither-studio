import { hexToRgb } from './color';
import { compositeLayers, createSolidBuffer, type StudioLayer } from './layers';
import { knockOutColor } from './transparency';
import type { PixelBuffer, RGB } from './types';

export interface FinishOptions {
  layers: StudioLayer[];
  /** Ink to leave out, if any */
  transparent: RGB | undefined;
  /** Contents of photo and gradient layers, the same size as the output */
  photo: PixelBuffer | null;
  gradient: PixelBuffer | null;
}

/** Turns an engine's output into the finished picture: transparent ink first, then layers. */
export function finishPicture(
  output: PixelBuffer,
  { layers, transparent, photo, gradient }: FinishOptions,
): PixelBuffer {
  const { width, height } = output;
  const own = transparent ? knockOutColor(output, transparent) : output;
  return compositeLayers(
    width,
    height,
    layers.flatMap((layer) => {
      const buffer =
        layer.kind === 'dither'
          ? own
          : layer.kind === 'photo'
            ? photo
            : layer.kind === 'gradient'
              ? gradient
              : createSolidBuffer(width, height, hexToRgb(layer.hex));
      return buffer ? [{ ...layer, buffer }] : [];
    }),
  );
}
