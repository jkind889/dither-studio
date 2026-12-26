import { describe, expect, it } from 'vitest';
import { runDither } from '../src/core/algorithms';
import { generateSample } from '../src/core/samples';
import { knockOutColor } from '../src/core/transparency';

const PALETTE = [
  { r: 15, g: 15, b: 16 },
  { r: 255, g: 72, b: 176 },
  { r: 244, g: 242, b: 235 },
];

describe('knockOutColor', () => {
  const result = runDither(generateSample('rotunda-glow', 48, 36), {
    algorithm: 'atkinson',
    palette: PALETTE,
    serpentine: true,
    strength: 1,
    halftoneCellSize: 6,
    halftoneAngle: 30,
    useOklab: true,
  });

  it.each([0, 1, 2])('clears exactly the pixels of ink %i', (ink) => {
    const out = knockOutColor(result.buffer, PALETTE[ink]!);
    let cleared = 0;
    result.indices.forEach((index, i) => {
      expect(out.data[i * 4 + 3]).toBe(index === ink ? 0 : 255);
      if (index === ink) cleared++;
    });
    expect(cleared).toBeGreaterThan(0);
  });

  it('leaves the source and near-miss colors untouched', () => {
    const before = result.buffer.data.slice();
    const out = knockOutColor(result.buffer, { r: 15, g: 15, b: 17 });
    expect(out.data).toEqual(before);
    knockOutColor(result.buffer, PALETTE[0]!);
    expect(result.buffer.data).toEqual(before);
  });
});
