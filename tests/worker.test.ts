import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALGORITHMS, runDither } from '../src/core/algorithms';
import { HALFTONE_SHAPES, runShapedHalftoneDither } from '../src/core/algorithms/halftoneShapes';
import { hexToRgb } from '../src/core/color';
import { DEFAULT_RISO_CONFIG, runRisographSeparation } from '../src/core/risograph';
import { generateSample } from '../src/core/samples';
import type { DitherOptions, PixelBuffer, RisoConfig } from '../src/core/types';
import {
  DitherWorkerClient,
  executeWorkerRequest,
  isWebWorkerSupported,
  type WorkerRequest,
  type WorkerResponse,
} from '../src/core/worker';

const ALGORITHM_IDS = ALGORITHMS.map(({ id }) => id);
const PALETTE = ['#161822', '#00838a', '#ff48b0', '#f7f3e8'].map(hexToRgb);
const SOURCE = generateSample('rotunda-glow', 24, 18);
/** Neither engine can allocate an image of this size, so both throw. */
const BROKEN_SOURCE: PixelBuffer = { width: -1, height: 1, data: new Uint8ClampedArray(0) };

function makeOptions(overrides: Partial<DitherOptions> = {}): DitherOptions {
  return {
    algorithm: 'atkinson',
    palette: PALETTE,
    serpentine: true,
    strength: 1,
    halftoneCellSize: 5,
    halftoneAngle: 30,
    useOklab: true,
    ...overrides,
  };
}

/** A render that can be requested from a client and also computed directly. */
function dither(overrides: Partial<DitherOptions> = {}, source = SOURCE) {
  const options = makeOptions(overrides);
  return {
    start: (client: DitherWorkerClient, channel?: string) =>
      client.runDitherAsync(source, options, channel),
    direct: () => runDither(source, options),
  };
}

function riso(overrides: Partial<RisoConfig> = {}, source = SOURCE) {
  const config = { ...DEFAULT_RISO_CONFIG, ...overrides };
  return {
    start: (client: DitherWorkerClient, channel?: string) =>
      client.runRisographAsync(source, config, channel),
    direct: () => runRisographSeparation(source, config),
  };
}

const KINDS = [
  { kind: 'dither', older: dither({ strength: 0.4 }), newer: dither(), broken: dither({}, BROKEN_SOURCE) },
  { kind: 'risograph', older: riso({ paperHex: '#ffffff' }), newer: riso(), broken: riso({}, BROKEN_SOURCE) },
];

/** Everything but the duration, which differs on every run. */
function image<T extends { durationMs: number }>(result: T | null) {
  if (!result) return null;
  const { durationMs, ...rest } = result;
  expect(durationMs).toBeGreaterThanOrEqual(0);
  return rest;
}

function resultOf(response: WorkerResponse) {
  if (!response.ok) throw new Error(`Expected a result, got error: ${response.error}`);
  return response.result;
}

const PENDING = Symbol('pending');

/** The value `promise` has already resolved to, or PENDING. */
function peek<T>(promise: Promise<T>): Promise<T | typeof PENDING> {
  const later = new Promise<typeof PENDING>((resolve) => {
    setTimeout(() => resolve(PENDING));
  });
  return Promise.race([promise, later]);
}

/** Stands in for the worker's global scope so the real worker entry runs in Node. */
const workerScope = {
  onmessage: null as ((event: { data: WorkerRequest }) => void) | null,
  postMessage: (_response: WorkerResponse, _transfer: ArrayBuffer[]): void => {},
};

/**
 * A browser worker running ditherWorker.ts, except that it only makes progress
 * when a test calls `finishJob`. Messages pass through structuredClone with
 * their transfer list, which detaches transferred buffers as postMessage does.
 */
class FakeWorker {
  static all: FakeWorker[] = [];
  static get only(): FakeWorker {
    expect(FakeWorker.all).toHaveLength(1);
    return FakeWorker.all[0]!;
  }

  onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  readonly received: WorkerRequest[] = [];
  readonly inbox: WorkerRequest[] = [];
  /** Bytes the page still held after posting: 0 when pixels were moved, not copied. */
  bytesLeftBehind = 0;

  constructor(
    readonly url: URL,
    readonly options: WorkerOptions,
  ) {
    FakeWorker.all.push(this);
  }

  postMessage(message: WorkerRequest, transfer: ArrayBuffer[]): void {
    const request = structuredClone(message, { transfer });
    this.bytesLeftBehind += message.source.data.byteLength;
    this.received.push(request);
    this.inbox.push(request);
  }

  finishJob(): void {
    const request = this.inbox.shift();
    if (!request) throw new Error('The worker has no job to finish');
    workerScope.postMessage = (response, transfer) => {
      this.onmessage?.({ data: structuredClone(response, { transfer }) });
    };
    workerScope.onmessage!({ data: request });
  }

  terminate(): void {
    this.terminated = true;
  }
}

beforeAll(async () => {
  vi.stubGlobal('self', workerScope);
  await import('../src/core/worker/ditherWorker');
});

beforeEach(() => {
  FakeWorker.all = [];
  vi.stubGlobal('self', workerScope);
  vi.stubGlobal('Worker', FakeWorker);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('executeWorkerRequest', () => {
  it.each(ALGORITHM_IDS)('returns exactly what runDither returns for %s', (algorithm) => {
    const options = makeOptions({ algorithm });
    const before = SOURCE.data.slice();
    const response = executeWorkerRequest({ id: 7, kind: 'dither', source: SOURCE, options });

    expect(response).toMatchObject({ id: 7, ok: true, kind: 'dither' });
    expect(image(resultOf(response))).toStrictEqual(image(runDither(SOURCE, options)));
    expect('stipples' in resultOf(response)).toBe(algorithm === 'voronoi-stipple');
    expect(SOURCE.data).toEqual(before);
  });

  it.each(HALFTONE_SHAPES.map(({ id }) => id))('renders %s halftone spots', (halftoneShape) => {
    const options = makeOptions({ algorithm: 'halftone' });
    const result = resultOf(
      executeWorkerRequest({ id: 1, kind: 'dither', source: SOURCE, options, halftoneShape }),
    );
    const { buffer, indices } = runShapedHalftoneDither(SOURCE, options, halftoneShape);
    expect(image(result)).toEqual({ buffer, indices, palette: PALETTE });
  });

  it('keeps the vector dots of a stipple render', () => {
    const response = executeWorkerRequest({
      id: 1,
      kind: 'dither',
      source: SOURCE,
      options: makeOptions({ algorithm: 'voronoi-stipple' }),
    });
    if (!response.ok || response.kind !== 'dither') throw new Error('Expected a dither result');
    expect(response.result.stipples).toMatchObject({ width: 24, height: 18 });
    expect(response.result.stipples!.points.length).toBeGreaterThan(0);
  });

  it('returns exactly what runRisographSeparation returns', () => {
    const before = SOURCE.data.slice();
    const response = executeWorkerRequest({
      id: 8,
      kind: 'risograph',
      source: SOURCE,
      config: DEFAULT_RISO_CONFIG,
    });
    expect(response).toMatchObject({ id: 8, ok: true, kind: 'risograph' });
    expect(image(resultOf(response))).toStrictEqual(
      image(runRisographSeparation(SOURCE, DEFAULT_RISO_CONFIG)),
    );
    expect(SOURCE.data).toEqual(before);
  });

  it.each(ALGORITHM_IDS)('reports an empty palette as an error for %s', (algorithm) => {
    const options = makeOptions({ algorithm, palette: [] });
    expect(executeWorkerRequest({ id: 3, kind: 'dither', source: SOURCE, options })).toStrictEqual({
      id: 3,
      ok: false,
      error: expect.stringMatching(/\S/),
    });
  });

  it('reports a Risograph failure as an error', () => {
    expect(
      executeWorkerRequest({
        id: 4,
        kind: 'risograph',
        source: BROKEN_SOURCE,
        config: DEFAULT_RISO_CONFIG,
      }),
    ).toStrictEqual({ id: 4, ok: false, error: expect.stringMatching(/\S/) });
  });
});

describe('ditherWorker entry', () => {
  function answer(request: WorkerRequest) {
    const post = vi.fn<(response: WorkerResponse, transfer: ArrayBuffer[]) => void>();
    workerScope.postMessage = post;
    workerScope.onmessage!({ data: request });
    expect(post).toHaveBeenCalledTimes(1);
    const [response, transfer] = post.mock.calls[0]!;
    return { response, transfer };
  }

  it('hands over both dither buffers instead of copying them', () => {
    const { response, transfer } = answer({
      id: 1,
      kind: 'dither',
      source: SOURCE,
      options: makeOptions(),
    });
    if (!response.ok || response.kind !== 'dither') throw new Error('Expected a dither result');
    expect(transfer).toHaveLength(2);
    expect(transfer[0]).toBe(response.result.buffer.data.buffer);
    expect(transfer[1]).toBe(response.result.indices.buffer);
  });

  it('hands over the Risograph buffer instead of copying it', () => {
    const { response, transfer } = answer({
      id: 2,
      kind: 'risograph',
      source: SOURCE,
      config: DEFAULT_RISO_CONFIG,
    });
    expect(transfer).toHaveLength(1);
    expect(transfer[0]).toBe(resultOf(response).buffer.data.buffer);
  });

  it('answers a failed request with its error and nothing to hand over', () => {
    const { response, transfer } = answer({
      id: 3,
      kind: 'dither',
      source: SOURCE,
      options: makeOptions({ algorithm: 'riemersma', palette: [] }),
    });
    expect(response).toStrictEqual({
      id: 3,
      ok: false,
      error: 'Expected 1 to 256 palette colors',
    });
    expect(transfer).toEqual([]);
  });
});

describe('DitherWorkerClient on a worker', () => {
  it('starts one module worker on first use and keeps it', async () => {
    const client = new DitherWorkerClient();
    expect(FakeWorker.all).toHaveLength(0);
    for (let i = 0; i < 3; i++) {
      const pending = dither().start(client);
      FakeWorker.only.finishJob();
      await pending;
    }
    expect(FakeWorker.only.url.pathname).toMatch(/\/src\/core\/worker\/ditherWorker\.ts$/);
    expect(FakeWorker.only.options).toEqual({ type: 'module' });
    expect(FakeWorker.only.received).toHaveLength(3);
  });

  it.each(ALGORITHM_IDS)('resolves %s to the same result as runDither', async (algorithm) => {
    const render = dither({ algorithm });
    const pending = render.start(new DitherWorkerClient());
    expect(await peek(pending)).toBe(PENDING);
    FakeWorker.only.finishJob();
    expect(image(await pending)).toStrictEqual(image(render.direct()));
  });

  it('passes the halftone spot shape on to the worker', async () => {
    const client = new DitherWorkerClient();
    const options = makeOptions({ algorithm: 'halftone' });
    const promise = client.runDitherAsync(SOURCE, options, 'main', 'line');
    FakeWorker.only.finishJob();
    const direct = runShapedHalftoneDither(SOURCE, options, 'line');
    expect((await promise)?.buffer).toEqual(direct.buffer);
  });

  it('resolves Risograph to the same result as runRisographSeparation', async () => {
    const render = riso();
    const pending = render.start(new DitherWorkerClient());
    expect(await peek(pending)).toBe(PENDING);
    FakeWorker.only.finishJob();
    expect(image(await pending)).toStrictEqual(image(render.direct()));
  });

  describe.each(KINDS)('replacing a $kind request', ({ older }) => {
    describe.each(KINDS)('with a $kind request', ({ newer }) => {
      it('cancels the older one while it is running', async () => {
        const client = new DitherWorkerClient();
        const first = older.start(client, 'main-a');
        const second = newer.start(client, 'main-a');
        expect(await peek(first)).toBeNull();
        expect(await peek(second)).toBe(PENDING);

        FakeWorker.only.finishJob();
        expect(await peek(second)).toBe(PENDING);
        FakeWorker.only.finishJob();
        expect(image(await second)).toStrictEqual(image(newer.direct()));
        expect(image(older.direct())).not.toEqual(image(newer.direct()));
      });

      it('cancels the older one while it waits, without ever computing it', async () => {
        const client = new DitherWorkerClient();
        const other = dither().start(client, 'compare-b');
        const first = older.start(client, 'main-a');
        const second = newer.start(client, 'main-a');
        expect(await peek(first)).toBeNull();

        FakeWorker.only.finishJob();
        FakeWorker.only.finishJob();
        expect(image(await other)).toStrictEqual(image(dither().direct()));
        expect(image(await second)).toStrictEqual(image(newer.direct()));
        expect(FakeWorker.only.received).toHaveLength(2);
      });
    });
  });

  it('computes only the first and last step of a long slider drag', async () => {
    const client = new DitherWorkerClient();
    const steps = Array.from({ length: 60 }, (_, i) => dither({ strength: 0.1 + i / 40 }));
    const drag = steps.map((step) => step.start(client, 'main-a'));
    expect(FakeWorker.only.inbox).toHaveLength(1);
    FakeWorker.only.finishJob();
    FakeWorker.only.finishJob();

    const last = drag.pop()!;
    expect(await Promise.all(drag)).toEqual(drag.map(() => null));
    expect(image(await last)).toStrictEqual(image(steps.at(-1)!.direct()));
    expect(FakeWorker.only.received).toHaveLength(2);
  });

  it('keeps a finished result when a newer request arrives afterwards', async () => {
    const client = new DitherWorkerClient();
    const first = dither({ strength: 0.4 }).start(client, 'main-a');
    FakeWorker.only.finishJob();
    const second = dither().start(client, 'main-a');
    FakeWorker.only.finishJob();
    expect(image(await first)).toStrictEqual(image(dither({ strength: 0.4 }).direct()));
    expect(image(await second)).toStrictEqual(image(dither().direct()));
  });

  it('keeps channels independent, whatever they are rendering', async () => {
    const client = new DitherWorkerClient();
    const renders = [dither(), dither({ algorithm: 'riemersma' }), riso()];
    const pending = renders.map((render, i) => render.start(client, `channel-${i}`));
    const replaced = pending[0]!;
    const replacement = dither({ strength: 0.4 });
    pending[0] = replacement.start(client, 'channel-0');
    renders[0] = replacement;

    expect(await peek(replaced)).toBeNull();
    while (FakeWorker.only.inbox.length) FakeWorker.only.finishJob();
    for (const [i, render] of renders.entries()) {
      expect(image(await pending[i]!)).toStrictEqual(image(render.direct()));
    }
  });

  it('gives a waiting channel its turn while another keeps changing', async () => {
    const client = new DitherWorkerClient();
    void dither().start(client, 'busy');
    const quiet = riso().start(client, 'quiet');
    for (let i = 0; i < 5; i++) void dither({ strength: i / 5 }).start(client, 'busy');
    FakeWorker.only.finishJob();
    FakeWorker.only.finishJob();
    expect(FakeWorker.only.received.map(({ kind }) => kind)).toEqual(['dither', 'risograph', 'dither']);
    expect(image(await quiet)).toStrictEqual(image(riso().direct()));
  });

  it('separates dither and Risograph requests that name no channel', async () => {
    const client = new DitherWorkerClient();
    const replaced = dither({ strength: 0.4 }).start(client);
    const current = dither().start(client);
    const plates = riso().start(client);
    expect(await peek(replaced)).toBeNull();
    while (FakeWorker.only.inbox.length) FakeWorker.only.finishJob();
    expect(image(await current)).toStrictEqual(image(dither().direct()));
    expect(image(await plates)).toStrictEqual(image(riso().direct()));
  });

  it.each([
    ['dither', (client: DitherWorkerClient, source: PixelBuffer) => client.runDitherAsync(source, makeOptions())],
    ['risograph', (client: DitherWorkerClient, source: PixelBuffer) => client.runRisographAsync(source, DEFAULT_RISO_CONFIG)],
  ])('never detaches or changes the source of a %s request', async (_kind, start) => {
    const source = generateSample('sphere-wedge', 24, 18);
    const before = source.data.slice();
    const client = new DitherWorkerClient();
    for (let i = 0; i < 2; i++) {
      const pending = start(client, source);
      expect(source.data).toEqual(before);
      FakeWorker.only.finishJob();
      await pending;
      expect(source.data).toEqual(before);
    }
    expect(FakeWorker.only.received[1]!.source).toEqual({ width: 24, height: 18, data: before });
    expect(FakeWorker.only.bytesLeftBehind).toBe(0);
  });

  it('sends only the visible part of a source that sits in a larger buffer', async () => {
    const memory = new Uint8ClampedArray(SOURCE.data.length + 4096);
    const view = memory.subarray(1024, 1024 + SOURCE.data.length);
    view.set(SOURCE.data);
    const pending = dither({}, { ...SOURCE, data: view }).start(new DitherWorkerClient());
    expect(FakeWorker.only.received[0]!.source.data.buffer.byteLength).toBe(SOURCE.data.length);
    expect(memory.length).toBe(SOURCE.data.length + 4096);
    FakeWorker.only.finishJob();
    expect(image(await pending)).toStrictEqual(image(dither().direct()));
  });

  it('ignores an answer to some other request', async () => {
    const pending = dither().start(new DitherWorkerClient());
    const { id } = FakeWorker.only.received[0]!;
    FakeWorker.only.onmessage!({ data: { id: id + 1, ok: false, error: 'Not yours' } });
    expect(await peek(pending)).toBe(PENDING);
    FakeWorker.only.finishJob();
    expect(image(await pending)).toStrictEqual(image(dither().direct()));
  });

  it.each(KINDS)('rejects a failed $kind request and carries on', async ({ broken, newer }) => {
    const client = new DitherWorkerClient();
    const failed = broken.start(client, 'main-a');
    const next = newer.start(client, 'compare-b');
    FakeWorker.only.finishJob();
    await expect(failed).rejects.toThrow(/array length/i);
    FakeWorker.only.finishJob();
    expect(image(await next)).toStrictEqual(image(newer.direct()));

    const retry = newer.start(client, 'main-a');
    FakeWorker.only.finishJob();
    expect(image(await retry)).toStrictEqual(image(newer.direct()));
  });

  it.each(KINDS)('stays silent when a replaced $kind request fails', async ({ broken, newer }) => {
    const client = new DitherWorkerClient();
    const failed = broken.start(client, 'main-a');
    const next = newer.start(client, 'main-a');
    FakeWorker.only.finishJob();
    expect(await failed).toBeNull();
    FakeWorker.only.finishJob();
    expect(image(await next)).toStrictEqual(image(newer.direct()));
  });

  it('computes a request here when it cannot be posted, and keeps the worker', async () => {
    const client = new DitherWorkerClient();
    const uncloneable = Object.assign(makeOptions(), { onDone: () => {} });
    expect(image(await client.runDitherAsync(SOURCE, uncloneable))).toStrictEqual(
      image(dither().direct()),
    );
    const next = dither().start(client);
    FakeWorker.only.finishJob();
    expect(image(await next)).toStrictEqual(image(dither().direct()));
  });
});

describe('DitherWorkerClient without a usable worker', () => {
  class BlockedWorker {
    static attempts = 0;
    constructor() {
      BlockedWorker.attempts++;
      throw new Error('Blocked by the content security policy');
    }
  }

  beforeEach(() => {
    BlockedWorker.attempts = 0;
  });

  it('detects worker support', () => {
    expect(isWebWorkerSupported()).toBe(true);
    vi.unstubAllGlobals();
    expect(isWebWorkerSupported()).toBe(false);
  });

  describe.each(KINDS)('for a $kind request', ({ older, newer, broken }) => {
    it.each([
      ['workers do not exist', undefined],
      ['the worker cannot be constructed', BlockedWorker],
    ])('computes here when %s', async (_reason, WorkerClass) => {
      vi.stubGlobal('Worker', WorkerClass);
      const client = new DitherWorkerClient();
      for (const render of [older, newer]) {
        expect(image(await render.start(client, 'main-a'))).toStrictEqual(image(render.direct()));
      }
      await expect(broken.start(client, 'main-a')).rejects.toThrow(/array length/i);
      expect(BlockedWorker.attempts).toBe(WorkerClass ? 1 : 0);
    });

    it.each(['onerror', 'onmessageerror'] as const)(
      'finishes everything here after the worker reports %s',
      async (event) => {
        const client = new DitherWorkerClient();
        const running = older.start(client, 'main-a');
        const waiting = newer.start(client, 'compare-b');
        const failing = broken.start(client, 'riso');
        const worker = FakeWorker.only;
        worker[event]!();
        await expect(failing).rejects.toThrow(/array length/i);
        expect(image(await running)).toStrictEqual(image(older.direct()));
        expect(image(await waiting)).toStrictEqual(image(newer.direct()));
        expect(worker.terminated).toBe(true);

        expect(image(await newer.start(client, 'main-a'))).toStrictEqual(image(newer.direct()));
        expect(FakeWorker.all).toHaveLength(1);
      },
    );
  });

  it('does not recompute a request that was replaced before the worker failed', async () => {
    const client = new DitherWorkerClient();
    let reads = 0;
    const watched: PixelBuffer = {
      width: SOURCE.width,
      height: SOURCE.height,
      get data() {
        reads++;
        return SOURCE.data;
      },
    };
    const replaced = dither({}, watched).start(client, 'main-a');
    const current = riso().start(client, 'main-a');
    const readsBeforeFailure = reads;
    FakeWorker.only.onerror!();
    expect(await replaced).toBeNull();
    expect(image(await current)).toStrictEqual(image(riso().direct()));
    expect(reads).toBe(readsBeforeFailure);
  });

  it('survives an idle worker failing', async () => {
    const client = new DitherWorkerClient();
    const first = dither().start(client);
    FakeWorker.only.finishJob();
    await first;
    FakeWorker.only.onerror!();
    expect(image(await riso().start(client))).toStrictEqual(image(riso().direct()));
    expect(FakeWorker.only.terminated).toBe(true);
  });
});

describe('DitherWorkerClient.dispose', () => {
  async function expectDisposed(client: DitherWorkerClient) {
    const workers = FakeWorker.all.length;
    expect(await dither().start(client)).toBeNull();
    expect(await riso().start(client)).toBeNull();
    expect(FakeWorker.all).toHaveLength(workers);
  }

  it('is harmless before the first request', async () => {
    const client = new DitherWorkerClient();
    client.dispose();
    await expectDisposed(client);
    expect(FakeWorker.all).toHaveLength(0);
  });

  it('terminates an idle worker', async () => {
    const client = new DitherWorkerClient();
    const done = dither().start(client);
    FakeWorker.only.finishJob();
    client.dispose();
    expect(image(await done)).toStrictEqual(image(dither().direct()));
    expect(FakeWorker.only.terminated).toBe(true);
    await expectDisposed(client);
  });

  it('resolves running and waiting requests to null and ignores a late answer', async () => {
    const client = new DitherWorkerClient();
    const outstanding = [
      dither().start(client, 'main-a'),
      dither().start(client, 'compare-b'),
      riso().start(client, 'riso'),
    ];
    client.dispose();
    client.dispose();
    FakeWorker.only.finishJob();
    expect(await Promise.all(outstanding)).toEqual([null, null, null]);
    expect(FakeWorker.only.terminated).toBe(true);
    expect(FakeWorker.only.received).toHaveLength(1);
    await expectDisposed(client);
  });

  it('also stops a client that runs without a worker', async () => {
    vi.stubGlobal('Worker', undefined);
    const client = new DitherWorkerClient();
    expect(await dither().start(client)).not.toBeNull();
    client.dispose();
    await expectDisposed(client);
  });
});
