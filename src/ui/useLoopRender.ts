import { useEffect, useRef, useState } from 'react';
import { finishPicture } from '../core/finishPicture';
import { lightestInk } from '../core/glow';
import { applyGradientMap, type GradientStop } from '../core/gradientMap';
import type { StudioLayer } from '../core/layers';
import { changedShare, LOOP_FRAME_COUNT, loopFrame, type LoopMotion } from '../core/loop';
import { MAX_GIF_SIDE } from '../core/media/gifCapture';
import { applyStencil } from '../core/stencil';
import type { PixelBuffer } from '../core/types';
import { DitherWorkerClient } from '../core/worker';
import { glowPicture } from './drawGlow';
import { preparePhotoLayer, type StillInput } from './useStillRender';

/** Everything a loop depends on. A new object means the settings changed. */
export interface LoopInput {
  still: Extract<StillInput, { kind: 'dither' }>;
  motion: LoopMotion;
  gradientStops: GradientStop[];
  layers: StudioLayer[];
  transparentInk: number | null;
  /** 0 for none. Glowing frames are enlarged. */
  glow: number;
}

export interface Loop {
  frames: PixelBuffer[];
  /** Average share of pixels, 0..1, that change from one frame to the next */
  shimmer: number;
}

export interface LoopRenderState {
  /** Null until every frame for the current settings is ready */
  loop: Loop | null;
  /** Frames finished so far */
  progress: number;
  error: string | null;
}

/** Lets a drag settle, so the still preview is not competing with a loop nobody will see. */
const START_DELAY_MS = 150;

async function renderLoop(
  client: DitherWorkerClient,
  { still, motion, gradientStops, layers, transparentInk, glow }: LoopInput,
  isLive: () => boolean,
  onProgress: (count: number) => void,
): Promise<Loop | null> {
  const { toned, options, halftoneShape, stencil } = still;
  const has = (kind: StudioLayer['kind']) => layers.some((l) => l.kind === kind);
  const photo = has('photo') ? preparePhotoLayer(still) : null;
  const transparent = transparentInk === null ? undefined : options.palette[transparentInk];
  const ink = lightestInk(options.palette);
  const frames: PixelBuffer[] = [];
  const plain: PixelBuffer[] = [];

  for (let i = 0; i < LOOP_FRAME_COUNT; i++) {
    const phase = i / LOOP_FRAME_COUNT;
    const frame = loopFrame({ ...still, gradientStops }, motion, phase);
    const result = await client.runDitherAsync(frame.source, frame.options, 'loop', halftoneShape);
    if (!result || !isLive()) return null;
    const gradient = has('gradient')
      ? applyGradientMap(toned, gradientStops, motion === 'gradient' ? phase : 0)
      : null;
    const { buffer } = stencil ? applyStencil(result, stencil) : result;
    const finished = finishPicture(buffer, { layers, transparent, photo, gradient });
    plain.push(finished);
    frames.push(glow > 0 ? glowPicture(finished, buffer, ink, glow, MAX_GIF_SIDE) : finished);
    onProgress(i + 1);
  }

  const shimmer =
    plain.reduce((sum, f, i) => sum + changedShare(f, plain[(i + 1) % plain.length]!), 0) /
    plain.length;
  return { frames, shimmer };
}

/** Renders a loop on a background worker. Pass a memoized input, or null for none. */
export function useLoopRender(input: LoopInput | null): LoopRenderState {
  const clientRef = useRef<DitherWorkerClient | null>(null);
  const [done, setDone] = useState<{ input: LoopInput; loop: Loop } | null>(null);
  const [failed, setFailed] = useState<{ input: LoopInput; message: string } | null>(null);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const client = new DitherWorkerClient();
    clientRef.current = client;
    return () => {
      client.dispose();
      clientRef.current = null;
    };
  }, []);

  useEffect(() => {
    setProgress(0);
    // Two dozen frames are too much memory to keep once they are out of date.
    setDone(null);
    if (!input) return;
    let live = true;
    const timer = setTimeout(() => {
      const client = clientRef.current;
      if (!client) return;
      renderLoop(client, input, () => live, setProgress).then(
        (loop) => {
          if (live && loop) setDone({ input, loop });
        },
        (error: unknown) => {
          if (!live) return;
          setFailed({ input, message: error instanceof Error ? error.message : String(error) });
        },
      );
    }, START_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [input]);

  return {
    loop: done?.input === input ? done.loop : null,
    progress,
    error: input !== null && failed?.input === input ? failed.message : null,
  };
}
