import { describe, expect, it, vi } from 'vitest';
import { encodeIndexedGif, encodeRgbaGif } from '../src/core/gifEncoder';
import { CanvasVideoRecorder, isWebMRecordingSupported, selectBestVideoMimeType } from '../src/core/videoExport';

// Independent decoder: reconstruct complete strings using the previous
// decoded string and the first symbol of the current one.
function decompress(data: number[], minimum: number) {
  const clear = 2 ** minimum;
  const dictionary = Array.from({ length: clear }, (_, i) => [i]);
  const output: number[] = [];
  let previous: number[] | undefined;
  let resets = 0;
  let width = minimum + 1;
  let offset = 0;
  while (true) {
    if (offset + width > data.length * 8) throw new Error('Missing EOI');
    let code = 0;
    for (let i = 0; i < width; i++, offset++) {
      code |= ((data[offset >> 3]! >> (offset % 8)) & 1) << i;
    }
    if (offset === width) expect(code).toBe(clear);
    if (code === clear) {
      if (resets++) expect(dictionary.length).toBe(4096);
      dictionary.length = clear + 2;
      previous = undefined;
      width = minimum + 1;
    } else if (code === clear + 1) {
      expect(Math.ceil(offset / 8)).toBe(data.length);
      return { indices: Uint8Array.from(output), resets };
    } else {
      const entry: number[] | undefined = code === dictionary.length && previous
        ? previous.concat(previous[0]!) : dictionary[code];
      if (!entry) throw new Error('Invalid LZW reference');
      output.push(...entry);
      if (previous && dictionary.length < 4096) {
        dictionary.push(previous.concat(entry[0]!));
        if (dictionary.length === 2 ** width && width < 12) width++;
      }
      previous = entry;
    }
  }
}

function decode(bytes: Uint8Array) {
  let pos = 0;
  const byte = () => {
    if (pos >= bytes.length) throw new Error('Truncated GIF');
    return bytes[pos++]!;
  };
  const word = () => byte() + 256 * byte();
  const read = (n: number) => Array.from({ length: n }, byte);
  expect(String.fromCharCode(...read(6))).toBe('GIF89a');
  const width = word(), height = word();
  const packed = byte();
  expect(packed & 128).toBe(128);
  const depth = (packed & 7) + 1;
  read(2);
  const palette = Array.from({ length: 2 ** depth }, () => ({ r: byte(), g: byte(), b: byte() }));
  let loop: number | null = null;
  if (bytes[pos + 1] === 255) {
    expect(read(3)).toEqual([33, 255, 11]);
    expect(String.fromCharCode(...read(11))).toBe('NETSCAPE2.0');
    expect(read(2)).toEqual([3, 1]);
    loop = word();
    expect(byte()).toBe(0);
  }
  const frames = [];
  while (bytes[pos] !== 59) {
    expect(read(4)).toEqual([33, 249, 4, 0]);
    const delay = word();
    expect(read(3)).toEqual([0, 0, 44]);
    expect([word(), word(), word(), word(), byte()]).toEqual([0, 0, width, height, 0]);
    const minimum = byte();
    expect(minimum).toBe(Math.max(2, depth));
    const data: number[] = [];
    const blocks: number[] = [];
    for (let n = byte(); n; n = byte()) {
      blocks.push(n);
      data.push(...read(n));
    }
    const decoded = decompress(data, minimum);
    expect(decoded.indices.length).toBe(width * height);
    frames.push({ delay, blocks, ...decoded });
  }
  expect(byte()).toBe(0x3b);
  expect(pos).toBe(bytes.length);
  return { width, height, palette, loop, frames };
}

function colors(n: number) {
  return Array.from({ length: n }, (_, i) => ({ r: i, g: 255 - i, b: (i * 67) % 256 }));
}

function noise(area: number, n: number) {
  let seed = 123;
  return [1, 95, 124].map(delayMs => ({
    delayMs,
    indices: Uint8Array.from({ length: area }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) % n;
    }),
  }));
}

describe('indexed GIF', () => {
  it.each([1, 2, 3, 4, 8, 16, 256])('round trips %i colors', n => {
    const frames = noise(53 * 29, n);
    const gif = decode(encodeIndexedGif(frames, 53, 29, colors(n)));
    expect([gif.width, gif.height, gif.loop]).toEqual([53, 29, 0]);
    expect(gif.palette.length).toBe(Math.max(2, 2 ** Math.ceil(Math.log2(n))));
    expect(gif.palette.slice(0, n)).toEqual(colors(n));
    expect(gif.frames.map(f => f.delay)).toEqual([2, 10, 12]);
    frames.forEach((f, i) => expect(gif.frames[i]!.indices).toEqual(f.indices));
  });

  it('increases the code width just before EOI', () => {
    const frame = { indices: Uint8Array.of(0, 1, 0), delayMs: 20 };
    expect(decode(encodeIndexedGif([frame], 3, 1, colors(2))).frames[0]!.indices).toEqual(frame.indices);
  });

  it('resets full dictionaries across sub-blocks and frames', () => {
    const frames = noise(128 * 128, 256);
    const gif = decode(encodeIndexedGif(frames, 128, 128, colors(256), { loopCount: 513 }));
    expect(gif.loop).toBe(513);
    expect(gif.frames).toHaveLength(frames.length);
    gif.frames.forEach(({ indices, blocks, resets }, i) => {
      expect(resets).toBeGreaterThan(1);
      expect(blocks.length).toBeGreaterThan(1);
      expect(blocks[0]).toBe(255);
      expect(indices).toEqual(frames[i]!.indices);
    });
  });

  it.each([null, -1])('omits looping for %s', loopCount => {
    expect(decode(encodeIndexedGif(noise(1, 2), 1, 1, colors(2), { loopCount })).loop).toBeNull();
  });

  it('rejects invalid dimensions, frames, palettes and indices', () => {
    const frames = noise(4, 2);
    for (const n of [0, -1, 1.5, NaN, 65536]) {
      expect(() => encodeIndexedGif(frames, n, 2, colors(2))).toThrow(/width/);
      expect(() => encodeIndexedGif(frames, 2, n, colors(2))).toThrow(/height/);
    }
    for (const n of [0, 257]) {
      expect(() => encodeIndexedGif(frames, 2, 2, colors(n))).toThrow(/palette/);
    }
    expect(() => encodeIndexedGif([], 2, 2, colors(2))).toThrow(/frame/);
    expect(() => encodeIndexedGif(frames, 2, 3, colors(2))).toThrow(/length/);
    frames[2]!.indices[3] = 3;
    expect(() => encodeIndexedGif(frames, 2, 2, colors(3))).toThrow(/index/);
  });
});

describe('RGBA GIF', () => {
  const frames = [0, 12].map(start => ({
    delayMs: 90,
    buffer: {
      width: 4, height: 3,
      data: Uint8ClampedArray.from(colors(24).slice(start, start + 12).flatMap(c => [c.r, c.g, c.b, 255])),
    },
  }));

  it('preserves 24 distinct colors across frames', () => {
    const gif = decode(encodeRgbaGif(frames));
    expect(gif.frames.flatMap(f => Array.from(f.indices, i => gif.palette[i]))).toEqual(colors(24));
  });

  it.each([0, 8, 16])('reduces colors deterministically with limit %i', limit => {
    const bytes = encodeRgbaGif(frames, limit);
    expect(bytes).toEqual(encodeRgbaGif(frames, limit));
    const gif = decode(bytes);
    expect(gif.palette.length).toBe(Math.max(2, limit));
    expect(gif.frames).toHaveLength(2);
    for (const f of gif.frames) expect(Math.max(...f.indices)).toBeLessThan(gif.palette.length);
  });

  it('rejects missing or malformed buffers', () => {
    expect(() => encodeRgbaGif([])).toThrow(/frame/);
    expect(() => encodeRgbaGif([{ ...frames[0]!, buffer: { ...frames[0]!.buffer, width: 3 } }])).toThrow(/length/);
  });
});

it('guards recording APIs in Node', () => {
  expect(isWebMRecordingSupported()).toBe(false);
  expect(selectBestVideoMimeType()).toBeNull();
});

it('collects final WebM data and releases tracks on stop, cancellation and start failure', async () => {
  const release = vi.fn();
  const canvas = { captureStream: () => ({ getTracks: () => [{ stop: release }] }) } as unknown as HTMLCanvasElement;
  class Recorder {
    static isTypeSupported(type: string) { return type.endsWith('vp8'); }
    state = 'inactive';
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['final']) });
        this.onstop?.();
      });
    }
  }
  vi.stubGlobal('MediaRecorder', Recorder);
  try {
    const video = new CanvasVideoRecorder();
    video.start(canvas);
    expect(video.isRecording).toBe(true);
    expect(() => video.start(canvas)).toThrow();
    const blob = await video.stop();
    expect(blob.type).toBe('video/webm;codecs=vp8');
    expect(await blob.text()).toBe('final');
    expect(video.isRecording).toBe(false);
    video.start(canvas);
    const pending = video.stop();
    video.cancel();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    vi.stubGlobal('MediaRecorder', class extends Recorder {
      start() { throw new Error('start failed'); }
    });
    expect(() => video.start(canvas)).toThrow('start failed');
    expect(release).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
  }
});
