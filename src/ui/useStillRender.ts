import { useEffect, useMemo, useRef, useState } from 'react';
import type { HalftoneSpotShape } from '../core/algorithms/halftoneShapes';
import { hexToRgb } from '../core/color';
import { applyGradientMap, type GradientStop } from '../core/gradientMap';
import { compositeLayers, createSolidBuffer, type StudioLayer } from '../core/layers';
import { preprocessBuffer } from '../core/preprocess';
import { knockOutColor } from '../core/transparency';
import type { DitherOptions, DitherResult, PixelBuffer, RisoConfig } from '../core/types';
import { DitherWorkerClient, LatestRenderer } from '../core/worker';

/** Everything one render depends on. A new object means the settings changed. */
export type StillInput = {
  /** What the engine reads */
  source: PixelBuffer;
  /** The adjusted picture before any gradient map */
  toned: PixelBuffer;
  /** The untouched picture, and the scale that `toned` was reduced by */
  original: PixelBuffer;
  pixelScale: number;
} & (
  | { kind: 'dither'; options: DitherOptions; halftoneShape: HalftoneSpotShape }
  | { kind: 'risograph'; config: RisoConfig }
);

/** A finished render with the settings that produced it, which may no longer be the newest. */
export interface StillRender {
  input: StillInput;
  buffer: PixelBuffer;
  durationMs: number;
  /** Indexed result, for dithers only */
  dither: DitherResult | null;
}

export interface StillRenderState {
  /** The last picture that finished. It stays up while a newer one renders. */
  shown: StillRender | null;
  /** Whether `shown` matches the current settings */
  isCurrent: boolean;
  /** Why the current settings could not be rendered */
  error: string | null;
}

async function renderStill(
  client: DitherWorkerClient,
  input: StillInput,
): Promise<StillRender | null> {
  if (input.kind === 'risograph') {
    const result = await client.runRisographAsync(input.source, input.config);
    return result && { input, ...result, dither: null };
  }
  const { source, options, halftoneShape } = input;
  const dither = await client.runDitherAsync(source, options, undefined, halftoneShape);
  return dither && { input, buffer: dither.buffer, durationMs: dither.durationMs, dither };
}

/**
 * Renders still pictures on a background worker. Pass a memoized input, or null for none.
 * Each use has its own worker, so two previews render side by side.
 */
export function useStillRender(input: StillInput | null): StillRenderState {
  const rendererRef = useRef<LatestRenderer<StillInput, StillRender> | null>(null);
  const [shown, setShown] = useState<StillRender | null>(null);
  const [failed, setFailed] = useState<{ input: StillInput; message: string } | null>(null);

  useEffect(() => {
    const client = new DitherWorkerClient();
    const renderer = new LatestRenderer<StillInput, StillRender>(
      (next) => renderStill(client, next),
      (_, render) => setShown(render),
      (next, error) => setFailed({ input: next, message: error.message }),
    );
    rendererRef.current = renderer;
    return () => {
      renderer.cancel();
      client.dispose();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (input) {
      rendererRef.current?.request(input);
      return;
    }
    rendererRef.current?.cancel();
    setShown(null);
  }, [input]);

  return {
    shown: input && shown,
    isCurrent: input === null || shown?.input === input,
    error: input !== null && failed?.input === input ? failed.message : null,
  };
}

/**
 * Turns an engine's output into the finished picture: transparent ink first, then layers. Photo
 * and gradient layers come from the render's own settings, so they always match its size.
 */
export function useFinishedPicture(
  render: StillRender | null,
  layers: StudioLayer[],
  gradientStops: GradientStop[],
  transparentInk: number | null,
): PixelBuffer | null {
  const input = render?.input;
  const original = input?.original;
  const pixelScale = input?.pixelScale ?? 1;
  const toned = input?.toned;
  const hasPhoto = layers.some((l) => l.kind === 'photo');
  const hasGradient = layers.some((l) => l.kind === 'gradient');

  const photo = useMemo(
    () =>
      original && hasPhoto
        ? preprocessBuffer(original, {
            pixelScale,
            brightness: 0,
            contrast: 0,
            gamma: 1,
            grayscale: false,
          })
        : null,
    [original, pixelScale, hasPhoto],
  );
  const gradient = useMemo(
    () => (toned && hasGradient ? applyGradientMap(toned, gradientStops) : null),
    [toned, gradientStops, hasGradient],
  );

  return useMemo(() => {
    if (!render) return null;
    const { width, height } = render.buffer;
    const ink = transparentInk === null ? undefined : render.dither?.palette[transparentInk];
    const own = ink ? knockOutColor(render.buffer, ink) : render.buffer;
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
  }, [render, layers, transparentInk, photo, gradient]);
}
