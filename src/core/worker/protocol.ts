import type { HalftoneSpotShape } from '../algorithms/halftoneShapes';
import { runDitherWithShape } from '../algorithms/shapedDither';
import { runRisographSeparation } from '../risograph';
import type { DitherOptions, DitherResult, PixelBuffer, RisoConfig } from '../types';

export interface RisographResult {
  buffer: PixelBuffer;
  durationMs: number;
}

export type WorkerRequest =
  | {
      id: number;
      kind: 'dither';
      source: PixelBuffer;
      options: DitherOptions;
      /** Spot shape for the halftone engine, round if left out */
      halftoneShape?: HalftoneSpotShape;
    }
  | { id: number; kind: 'risograph'; source: PixelBuffer; config: RisoConfig };

/** Answers the request with the same `id`. */
export type WorkerResponse =
  | { id: number; ok: true; kind: 'dither'; result: DitherResult }
  | { id: number; ok: true; kind: 'risograph'; result: RisographResult }
  | { id: number; ok: false; error: string };

/**
 * The worker's whole job, kept free of browser globals so it also runs on the
 * main thread and in Node. Engine errors are returned, never thrown.
 */
export function executeWorkerRequest(req: WorkerRequest): WorkerResponse {
  const { id } = req;
  try {
    switch (req.kind) {
      case 'dither':
        return {
          id,
          ok: true,
          kind: 'dither',
          result: runDitherWithShape(req.source, req.options, req.halftoneShape),
        };
      case 'risograph':
        return {
          id,
          ok: true,
          kind: 'risograph',
          result: runRisographSeparation(req.source, req.config),
        };
    }
  } catch (error) {
    return { id, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The pixel memory in a response, to be moved to the main thread instead of copied. */
export function responseTransferables(response: WorkerResponse): ArrayBuffer[] {
  if (!response.ok) return [];
  const views =
    response.kind === 'dither'
      ? [response.result.buffer.data, response.result.indices]
      : [response.result.buffer.data];
  return views.map((view) => view.buffer).filter((buffer) => buffer instanceof ArrayBuffer);
}
