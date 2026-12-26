import { describe, expect, it } from 'vitest';
import {
  BLEND_MODES,
  compositeLayers,
  createSolidBuffer,
  DEFAULT_LAYERS,
  moveLayer,
  type BlendMode,
  type CompositeLayer,
  type StudioLayer,
} from '../src/core/layers';

const pixel = (r: number, g: number, b: number, a = 255) => ({
  width: 1,
  height: 1,
  data: new Uint8ClampedArray([r, g, b, a]),
});
const layer = (
  buffer: CompositeLayer['buffer'],
  patch: Partial<CompositeLayer> = {},
): CompositeLayer => ({ buffer, visible: true, opacity: 1, blend: 'normal', ...patch });
const flat = (...layers: CompositeLayer[]) => Array.from(compositeLayers(1, 1, layers).data);

const BACK = pixel(200, 100, 40);
const TOP = pixel(60, 180, 220);

describe('compositeLayers', () => {
  it.each<[BlendMode, number[]]>([
    ['normal', [60, 180, 220]],
    ['multiply', [47, 71, 35]],
    ['screen', [213, 209, 225]],
    ['overlay', [171, 141, 69]],
    ['darken', [60, 100, 40]],
    ['lighten', [200, 180, 220]],
    ['difference', [140, 80, 180]],
  ])('%s matches the W3C formula', (blend, rgb) => {
    expect(flat(layer(BACK), layer(TOP, { blend }))).toEqual([...rgb, 255]);
  });

  it('soft light leaves the backdrop alone under mid gray, and lightens or darkens around it', () => {
    const soft = (v: number) => flat(layer(BACK), layer(pixel(v, v, v), { blend: 'soft-light' }));
    expect(Math.abs(soft(128)[0]! - 200)).toBeLessThanOrEqual(1);
    expect(soft(230)[1]).toBeGreaterThan(100);
    expect(soft(20)[1]).toBeLessThan(100);
  });

  it('fades between backdrop and blend result with opacity', () => {
    expect(flat(layer(BACK), layer(TOP, { opacity: 0.5 }))).toEqual([130, 140, 130, 255]);
    expect(flat(layer(BACK), layer(TOP, { opacity: 0 }))).toEqual([200, 100, 40, 255]);
  });

  it('ignores hidden layers, and is transparent when all are hidden', () => {
    expect(flat(layer(BACK), layer(TOP, { visible: false }))).toEqual([200, 100, 40, 255]);
    expect(flat(layer(BACK, { visible: false }))).toEqual([0, 0, 0, 0]);
  });

  it('depends on the order of the stack', () => {
    expect(flat(layer(TOP), layer(BACK))).toEqual([200, 100, 40, 255]);
  });

  it('shows the layer beneath through transparent pixels', () => {
    expect(flat(layer(BACK), layer(pixel(1, 2, 3, 0)))).toEqual([200, 100, 40, 255]);
  });

  it('keeps the color and only fades alpha when nothing lies beneath', () => {
    expect(flat(layer(TOP, { opacity: 0.5, blend: 'multiply' }))).toEqual([60, 180, 220, 128]);
  });

  it('never changes its input', () => {
    const back = pixel(200, 100, 40);
    compositeLayers(1, 1, [layer(back), layer(TOP, { blend: 'multiply' })]);
    expect(Array.from(back.data)).toEqual([200, 100, 40, 255]);
  });

  it('returns a lone full-strength layer without copying it', () => {
    for (const { id } of BLEND_MODES) {
      expect(compositeLayers(1, 1, [layer(BACK, { blend: id })])).toBe(BACK);
    }
  });

  it('rejects layers of another size', () => {
    expect(() => compositeLayers(2, 1, [layer(BACK)])).toThrow(RangeError);
  });
});

describe('moveLayer', () => {
  const stack: StudioLayer[] = ['a', 'b', 'c'].map((id) => ({ ...DEFAULT_LAYERS[0]!, id }));
  const ids = (layers: StudioLayer[]) => layers.map((l) => l.id).join('');

  it('swaps neighbours and stops at both ends', () => {
    expect(ids(moveLayer(stack, 'a', 1))).toBe('bac');
    expect(ids(moveLayer(stack, 'c', -1))).toBe('acb');
    expect(moveLayer(stack, 'c', 1)).toBe(stack);
    expect(moveLayer(stack, 'a', -1)).toBe(stack);
    expect(moveLayer(stack, 'missing', 1)).toBe(stack);
  });
});

describe('createSolidBuffer', () => {
  it('fills every pixel opaquely', () => {
    const { data } = createSolidBuffer(2, 1, { r: 1, g: 2, b: 3 });
    expect(Array.from(data)).toEqual([1, 2, 3, 255, 1, 2, 3, 255]);
  });
});
