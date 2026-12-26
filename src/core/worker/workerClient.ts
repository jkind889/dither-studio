import type { HalftoneSpotShape } from '../algorithms/halftoneShapes';
import type { DitherOptions, DitherResult, PixelBuffer, RisoConfig } from '../types';
import {
  executeWorkerRequest,
  type RisographResult,
  type WorkerRequest,
  type WorkerResponse,
} from './protocol';

type WorkerSuccess = Extract<WorkerResponse, { ok: true }>;

interface Job {
  request: WorkerRequest;
  channel: string;
  resolve(response: WorkerSuccess | null): void;
  reject(error: Error): void;
}

/** False in Node and in browsers without workers; renders then run on the calling thread. */
export function isWebWorkerSupported(): boolean {
  return typeof Worker === 'function';
}

function settle(job: Job, response: WorkerResponse): void {
  if (response.ok) job.resolve(response);
  else job.reject(new Error(response.error));
}

/**
 * Renders on a background worker so the page stays responsive, or on the
 * calling thread when no worker can be started.
 *
 * Each image on screen gets its own channel ('main-a', 'compare-b', 'riso').
 * A newer request replaces the older one on its channel, whose promise then
 * resolves to `null`. Channels never cancel each other.
 *
 * The worker holds one job at a time. The rest wait here, where they can still
 * be replaced, so dragging a slider never builds up a backlog of stale renders.
 *
 * Requesting on every slider step replaces each render before it is shown, so
 * the image only changes once the slider rests. For a live preview, wait for
 * each render before requesting the next, as `LatestRenderer` does.
 *
 * In React, create the client in an effect and dispose it in that effect's
 * cleanup. A disposed client cannot be reused, and in development StrictMode
 * runs the cleanup once right after mounting.
 */
export class DitherWorkerClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private disposed = false;
  private nextId = 1;
  private running: Job | null = null;
  /** Newest unstarted job per channel. Map order gives every channel its turn. */
  private readonly waiting = new Map<string, Job>();

  /**
   * Resolves to what `runDitherWithShape` returns, or to `null` once a newer request
   * replaces this one or the client is disposed. Rejects if the algorithm throws.
   * `source` stays usable, but must not be modified until the promise settles.
   */
  async runDitherAsync(
    source: PixelBuffer,
    options: DitherOptions,
    channel = 'dither',
    halftoneShape?: HalftoneSpotShape,
  ): Promise<DitherResult | null> {
    const request: WorkerRequest = {
      id: this.nextId++,
      kind: 'dither',
      source,
      options,
      ...(halftoneShape ? { halftoneShape } : {}),
    };
    const response = await this.enqueue(request, channel);
    return response?.kind === 'dither' ? response.result : null;
  }

  /** Like `runDitherAsync`, for `runRisographSeparation`. */
  async runRisographAsync(
    source: PixelBuffer,
    config: RisoConfig,
    channel = 'risograph',
  ): Promise<RisographResult | null> {
    const request: WorkerRequest = { id: this.nextId++, kind: 'risograph', source, config };
    const response = await this.enqueue(request, channel);
    return response?.kind === 'risograph' ? response.result : null;
  }

  /** Terminates the worker. Outstanding and later requests resolve to `null`. */
  dispose(): void {
    this.disposed = true;
    this.worker?.terminate();
    this.worker = null;
    this.running?.resolve(null);
    this.running = null;
    for (const job of this.waiting.values()) job.resolve(null);
    this.waiting.clear();
  }

  private enqueue(request: WorkerRequest, channel: string): Promise<WorkerSuccess | null> {
    return new Promise((resolve, reject) => {
      if (this.disposed) {
        resolve(null);
        return;
      }
      // The worker still finishes a running job, but settling twice has no effect.
      if (this.running?.channel === channel) this.running.resolve(null);
      this.waiting.get(channel)?.resolve(null);
      this.waiting.set(channel, { request, channel, resolve, reject });
      if (!this.running) this.startNext();
    });
  }

  private startNext(): void {
    for (const [channel, job] of this.waiting) {
      this.waiting.delete(channel);
      if (this.post(job)) return;
      settle(job, executeWorkerRequest(job.request));
    }
  }

  /** Hands a job to the worker. Returns false if it has to run on this thread. */
  private post(job: Job): boolean {
    const worker = this.openWorker();
    if (!worker) return false;
    const { request } = job;
    try {
      // Transferring detaches the memory, so the caller's pixels are copied first.
      const data = request.source.data.slice();
      const message: WorkerRequest = { ...request, source: { ...request.source, data } };
      worker.postMessage(message, [data.buffer]);
    } catch {
      return false;
    }
    this.running = job;
    return true;
  }

  private openWorker(): Worker | null {
    if (this.worker || this.workerFailed || !isWebWorkerSupported()) return this.worker;
    try {
      // Vite only bundles the worker if this expression is written out in full.
      const worker = new Worker(new URL('./ditherWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.handleResponse(event.data);
      // A script that fails to load is reported here, not by the constructor.
      worker.onerror = () => this.handleWorkerFailure();
      worker.onmessageerror = () => this.handleWorkerFailure();
      this.worker = worker;
    } catch {
      this.workerFailed = true;
    }
    return this.worker;
  }

  private handleResponse(response: WorkerResponse): void {
    const job = this.running;
    if (job?.request.id !== response.id) return;
    this.running = null;
    settle(job, response);
    this.startNext();
  }

  /** Gives up on the worker for good and finishes its work on this thread. */
  private handleWorkerFailure(): void {
    this.workerFailed = true;
    this.worker?.terminate();
    this.worker = null;
    const job = this.running;
    this.running = null;
    // Unless a newer request took its place, the interrupted job still counts.
    if (job && !this.waiting.has(job.channel)) this.waiting.set(job.channel, job);
    this.startNext();
  }
}
