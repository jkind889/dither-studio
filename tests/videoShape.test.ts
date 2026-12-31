import { describe, expect, it } from 'vitest';
import { writeMp4, type Mp4Sample } from '../src/core/media/mp4';
import { croppedSide, movieCell, pickFrameRate, shapeVideo } from '../src/core/media/videoShape';

const hd = { width: 1280, height: 720 };

describe('shapeVideo', () => {
  it('covers a reel with even dots at every scale, each larger than the last', () => {
    const cells = [1, 2, 3, 4, 5, 6].map((scale) => {
      const { width, height } = shapeVideo(hd, 'reel', 0.5, scale, 720);
      const cell = movieCell(width, height);
      expect([width * cell, height * cell]).toEqual([1080, 1920]);
      return cell;
    });
    expect(cells).toEqual([...new Set(cells)].sort((a, b) => a - b));
  });

  it('keeps the chosen part of a wide video, undistorted', () => {
    const at = (position: number) => shapeVideo(hd, 'reel', position, 3, 720).crop;
    expect(at(0)).toEqual({ x: 0, y: 0, width: 405, height: 720 });
    expect(at(0.5).x).toBe(437.5);
    expect(at(1).x).toBe(875);
  });

  it('knows which side it cuts', () => {
    expect(croppedSide(hd, 'reel')).toBe('sideways');
    expect(croppedSide({ width: 720, height: 1280 }, 'wide')).toBe('upright');
    expect(croppedSide(hd, 'wide')).toBeNull();
    expect(croppedSide(hd, 'video')).toBeNull();
  });
});

describe('pickFrameRate', () => {
  it('finds the rate even when some frames were skipped', () => {
    expect(pickFrameRate([0.04, 0.04, 0.08, 0.04, 0.12])).toBe(25);
    expect(pickFrameRate([1001 / 24000, 1001 / 24000])).toBe(24);
    expect(pickFrameRate([1 / 30, 1 / 30])).toBe(30);
  });
  it('halves fast videos, and guesses 30 without a clue', () => {
    expect(pickFrameRate([1 / 60, 1 / 60, 1 / 60])).toBe(30);
    expect(pickFrameRate([0.02, 0.02, 0.02])).toBe(25);
    expect(pickFrameRate([])).toBe(30);
  });
});

describe('writeMp4', () => {
  const sample = (index: number, size: number): Mp4Sample => ({
    data: new Uint8Array(size).fill(index + 1),
    isKey: index === 0,
    index,
  });
  const movie = { width: 1080, height: 1920, fps: 25, description: Uint8Array.of(1, 100, 0, 40) };
  const find = (file: Uint8Array, type: string) =>
    new TextDecoder('latin1').decode(file).indexOf(type);

  it('points at the first picture, after the header', () => {
    const file = writeMp4({ ...movie, samples: [sample(0, 5), sample(1, 3)] });
    const view = new DataView(file.buffer);
    const first = view.getUint32(find(file, 'stco') + 12);
    expect(first).toBe(find(file, 'mdat') + 4);
    expect(Array.from(file.subarray(first))).toEqual([1, 1, 1, 1, 1, 2, 2, 2]);
    expect(find(file, 'moov')).toBeLessThan(find(file, 'mdat'));
  });

  it('has top-level boxes that add up to the whole file', () => {
    const file = writeMp4({ ...movie, samples: [sample(0, 5)] });
    const view = new DataView(file.buffer);
    let at = 0;
    for (let i = 0; i < 3; i++) at += view.getUint32(at);
    expect(at).toBe(file.length);
  });

  it('notes the order only when pictures were encoded out of it', () => {
    const inOrder = writeMp4({ ...movie, samples: [sample(0, 1), sample(1, 1), sample(2, 1)] });
    expect(find(inOrder, 'ctts')).toBe(-1);
    const mixed = writeMp4({ ...movie, samples: [sample(0, 1), sample(2, 1), sample(1, 1)] });
    const at = find(mixed, 'ctts');
    const view = new DataView(mixed.buffer);
    expect([16, 24, 32].map((o) => view.getInt32(at + o - 0))).toEqual([0, 512, -512]);
  });
});
