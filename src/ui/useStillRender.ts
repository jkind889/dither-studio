import { useEffect, useMemo, useRef, useState } from 'react';
import type { HalftoneSpotShape } from '../core/algorithms/halftoneShapes';
import { finishPicture } from '../core/finishPicture';
import { lightestInk } from '../core/glow';
import { applyGradientMap, type GradientStop } from '../core/gradientMap';
import type { StudioLayer } from '../core/layers';
import { preprocessBuffer } from '../core/preprocess';
import { applyStencil, type Stencil } from '../core/stencil';
import type { DitherOptions, DitherResult, PixelBuffer, RisoConfig } from '../core/types';
import { DitherWorkerClient, LatestRenderer } from '../core/worker';
import { glowPicture } from './drawGlow';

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
  | {
      kind: 'dither';
      options: DitherOptions;
      halftoneShape: HalftoneSpotShape;
      /** Null prints the whole picture */
      stencil: Stencil | null;
    }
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
  const { source, options, halftoneShape, stencil } = input;
  const full = await client.runDitherAsync(source, options, undefined, halftoneShape);
  const dither = full && stencil ? applyStencil(full, stencil) : full;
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

/** The unadjusted picture on the dither's own pixel grid */
export function preparePhotoLayer({
  original,
  pixelScale,
}: Pick<StillInput, 'original' | 'pixelScale'>): PixelBuffer {
  return preprocessBuffer(original, {
    pixelScale,
    brightness: 0,
    contrast: 0,
    gamma: 1,
    grayscale: false,
  });
}

/**
 * Finishes a render with transparency, layers and glow. Photo and gradient layers come from the
 * render's own settings, so they always match its size. A glowing picture comes back enlarged.
 */
export function useFinishedPicture(
  render: StillRender | null,
  layers: StudioLayer[],
  gradientStops: GradientStop[],
  transparentInk: number | null,
  /** 0 for none */
  glow: number,
): PixelBuffer | null {
  const input = render?.input;
  const original = input?.original;
  const pixelScale = input?.pixelScale ?? 1;
  const toned = input?.toned;
  const hasPhoto = layers.some((l) => l.kind === 'photo');
  const hasGradient = layers.some((l) => l.kind === 'gradient');

  const photo = useMemo(
    () => (original && hasPhoto ? preparePhotoLayer({ original, pixelScale }) : null),
    [original, pixelScale, hasPhoto],
  );
  const gradient = useMemo(
    () => (toned && hasGradient ? applyGradientMap(toned, gradientStops) : null),
    [toned, gradientStops, hasGradient],
  );

  const finished = useMemo(() => {
    if (!render) return null;
    const transparent =
      transparentInk === null ? undefined : render.dither?.palette[transparentInk];
    return finishPicture(render.buffer, { layers, transparent, photo, gradient });
  }, [render, layers, transparentInk, photo, gradient]);

  return useMemo(() => {
    if (!finished || !render?.dither || glow === 0) return finished;
    return glowPicture(finished, render.buffer, lightestInk(render.dither.palette), glow);
  }, [finished, render, glow]);
}
