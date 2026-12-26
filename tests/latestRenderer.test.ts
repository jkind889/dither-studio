import { describe, expect, it } from 'vitest';
import { LatestRenderer } from '../src/core/worker';

const settle = () => new Promise((resolve) => setTimeout(resolve));

/** A renderer whose renders only finish when the test says so. */
function setup() {
  const started: number[] = [];
  const shown: string[] = [];
  const errors: string[] = [];
  let finish: { resolve(v: string | null): void; reject(e: unknown): void };
  const renderer = new LatestRenderer<number, string>(
    (input) => {
      started.push(input);
      return new Promise((resolve, reject) => {
        finish = { resolve, reject };
      });
    },
    (input, output) => shown.push(`${input}:${output}`),
    (input, error) => errors.push(`${input}:${error.message}`),
  );
  return {
    renderer,
    started,
    shown,
    errors,
    resolve: async (v: string | null) => {
      finish.resolve(v);
      await settle();
    },
    reject: async (e: unknown) => {
      finish.reject(e);
      await settle();
    },
  };
}

describe('LatestRenderer', () => {
  it('shows the running render, then skips straight to the newest request', async () => {
    const t = setup();
    for (const step of [1, 2, 3, 4]) t.renderer.request(step);
    expect(t.started).toEqual([1]);
    await t.resolve('a');
    expect(t.shown).toEqual(['1:a']);
    expect(t.started).toEqual([1, 4]);
    await t.resolve('b');
    expect(t.shown).toEqual(['1:a', '4:b']);
    expect(t.started).toEqual([1, 4]);
  });

  it('starts at once again after going idle', async () => {
    const t = setup();
    t.renderer.request(1);
    await t.resolve('a');
    t.renderer.request(2);
    expect(t.started).toEqual([1, 2]);
  });

  it('reports a failure and carries on with the next request', async () => {
    const t = setup();
    t.renderer.request(1);
    t.renderer.request(2);
    await t.reject(new Error('broken'));
    expect(t.errors).toEqual(['1:broken']);
    await t.resolve('b');
    expect(t.shown).toEqual(['2:b']);
  });

  it('ignores abandoned renders', async () => {
    const t = setup();
    t.renderer.request(1);
    await t.resolve(null);
    expect(t.shown).toEqual([]);
    expect(t.errors).toEqual([]);
  });

  it('drops running and waiting renders on cancel, but accepts new ones', async () => {
    const t = setup();
    t.renderer.request(1);
    t.renderer.request(2);
    t.renderer.cancel();
    t.renderer.request(3);
    await t.resolve('late');
    expect(t.shown).toEqual([]);
    expect(t.started).toEqual([1, 3]);
    await t.resolve('c');
    expect(t.shown).toEqual(['3:c']);
  });

  it('keeps a late failure quiet after cancel', async () => {
    const t = setup();
    t.renderer.request(1);
    t.renderer.cancel();
    await t.reject(new Error('late'));
    expect(t.errors).toEqual([]);
  });
});
