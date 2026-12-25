import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeVideoTargetDimensions,
  formatTimecode,
  formatVideoHud,
  isWebcamSupported,
  requestWebcamStream,
  RollingFpsCounter,
  sampleVideoFrameToBuffer,
  stopMediaStream,
  VideoFrameLoop,
  type RenderedVideoFrame,
  type VideoFrameMetrics,
  type VideoFrameRenderer,
} from '../src/core/media/videoController';
import { preprocessBuffer } from '../src/core/preprocess';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('computeVideoTargetDimensions', () => {
  it.each([
    ['landscape', [1920, 1080, 640, 1], [640, 360, 640, 360]],
    ['landscape in 2× blocks', [1920, 1080, 640, 2], [320, 180, 640, 360]],
    ['portrait phone clip', [1080, 1920, 640, 2], [180, 320, 360, 640]],
    ['square', [1080, 1080, 640, 4], [160, 160, 640, 640]],
    ['4:3 webcam already at the cap', [640, 480, 640, 2], [320, 240, 640, 480]],
    ['clip smaller than the cap', [320, 240, 640, 1], [320, 240, 320, 240]],
    ['width that does not divide evenly', [853, 480, 640, 3], [213, 120, 640, 360]],
    ['thin strip', [4000, 10, 640, 6], [106, 1, 640, 2]],
    ['clip without a cap', [1920, 1080, Infinity, 1], [1920, 1080, 1920, 1080]],
  ] as const)('sizes a %s', (_name, [w, h, maxDim, pixelScale], expected) => {
    const [width, height, sourceWidth, sourceHeight] = expected;
    expect(computeVideoTargetDimensions(w, h, maxDim, pixelScale)).toEqual({
      width,
      height,
      sourceWidth,
      sourceHeight,
    });
  });

  it.each([1, 2, 3, 4, 5, 6])(
    'matches the still-image preprocessor at pixelScale %i',
    (pixelScale) => {
      for (const [w, h] of [[1920, 1080], [1080, 1920], [853, 480], [37, 23], [5, 3]] as const) {
        const { width, height, sourceWidth, sourceHeight } = computeVideoTargetDimensions(
          w,
          h,
          200,
          pixelScale,
        );
        const still = preprocessBuffer(
          {
            width: sourceWidth,
            height: sourceHeight,
            data: new Uint8ClampedArray(sourceWidth * sourceHeight * 4),
          },
          { pixelScale, brightness: 0, contrast: 0, gamma: 1, grayscale: false },
        );
        expect([width, height]).toEqual([still.width, still.height]);
      }
    },
  );

  it('returns whole sides of at least 1, inside the cap, for every mix of bad inputs', () => {
    const values = [Number.NaN, -Infinity, -5, 0, 0.4, 1, 2.7, 640, Infinity];
    const broken: unknown[] = [];
    for (const w of values) {
      for (const h of values) {
        for (const maxDim of values) {
          for (const pixelScale of values) {
            const dims = computeVideoTargetDimensions(w, h, maxDim, pixelScale);
            const whole = Object.values(dims).every((side) => Number.isInteger(side) && side >= 1);
            const cap = maxDim >= 1 ? maxDim : 1;
            if (!whole || Math.max(dims.sourceWidth, dims.sourceHeight) > cap) {
              broken.push({ w, h, maxDim, pixelScale, dims });
            }
          }
        }
      }
    }
    expect(broken).toEqual([]);
  });
});

describe('formatTimecode', () => {
  it.each([
    [0, '00:00'],
    [7, '00:07'],
    [1.5, '00:01.5'],
    [3.04, '00:03'],
    [59.96, '00:59.9'],
    [60, '01:00'],
    [65, '01:05'],
    [754.25, '12:34.2'],
    [3600, '60:00'],
    [7325.4, '122:05.4'],
    [-0.5, '00:00'],
    [-90, '00:00'],
    [Number.NaN, '00:00'],
    [Infinity, '00:00'],
    [-Infinity, '00:00'],
  ])('formats %d seconds as %s', (seconds, expected) => {
    expect(formatTimecode(seconds)).toBe(expected);
  });

  it('can pin the tenths digit on or off so a ticking readout keeps its width', () => {
    expect(formatTimecode(3, true)).toBe('00:03.0');
    expect(formatTimecode(3.4, true)).toBe('00:03.4');
    expect(formatTimecode(3.4, false)).toBe('00:03');
    expect(formatTimecode(Number.NaN, true)).toBe('00:00.0');
  });

  it('prints every tenth of an hour-long clip without floating-point slips', () => {
    const wrong: number[] = [];
    for (let k = 0; k <= 36000; k++) {
      const seconds = Math.floor(k / 10);
      const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
      const ss = String(seconds % 60).padStart(2, '0');
      if (formatTimecode(k / 10, true) !== `${mm}:${ss}.${k % 10}`) wrong.push(k / 10);
    }
    expect(wrong).toEqual([]);
  });
});

describe('RollingFpsCounter', () => {
  /** Records `seconds` of steady frames and returns the timestamp the next frame would have. */
  function feed(
    counter: RollingFpsCounter,
    fps: number,
    seconds: number,
    startMs = 0,
    frameMs = 4,
  ): number {
    const frames = Math.round(fps * seconds);
    for (let i = 0; i < frames; i++) counter.record(startMs + (i * 1000) / fps, frameMs);
    return startMs + (frames * 1000) / fps;
  }

  it.each([24, 30, 60, 144])('reads a steady %i fps', (fps) => {
    const counter = new RollingFpsCounter();
    feed(counter, fps, 3);
    expect(counter.getFps()).toBeCloseTo(fps, 6);
    expect(counter.getAvgFrameMs()).toBeCloseTo(4, 6);
  });

  it('has no rate until two frames exist', () => {
    const counter = new RollingFpsCounter();
    expect([counter.getFps(), counter.getAvgFrameMs()]).toEqual([0, 0]);
    counter.record(1000, 7);
    expect([counter.getFps(), counter.getAvgFrameMs()]).toEqual([0, 7]);
    counter.record(1020, 9);
    expect([counter.getFps(), counter.getAvgFrameMs()]).toEqual([50, 8]);
  });

  it('forgets the old rate once the window has rolled over', () => {
    const counter = new RollingFpsCounter();
    const slowdown = feed(counter, 60, 2, 0, 2);
    const halfway = feed(counter, 30, 0.5, slowdown, 20);
    expect(counter.getFps()).toBeGreaterThan(30);
    expect(counter.getFps()).toBeLessThan(60);
    feed(counter, 30, 0.6, halfway, 20);
    expect(counter.getFps()).toBeCloseTo(30, 6);
    expect(counter.getAvgFrameMs()).toBeCloseTo(20, 6);
  });

  it('honours a custom window length', () => {
    const counter = new RollingFpsCounter(200);
    const slowdown = feed(counter, 60, 1);
    feed(counter, 30, 0.3, slowdown);
    expect(counter.getFps()).toBeCloseTo(30, 6);
  });

  it('recovers straight after a hidden tab froze the loop', () => {
    const counter = new RollingFpsCounter();
    const hidden = feed(counter, 60, 1);
    feed(counter, 60, 0.1, hidden + 10_000);
    expect(counter.getFps()).toBeCloseTo(60, 6);
  });

  it('still reads renders slower than the window', () => {
    const counter = new RollingFpsCounter();
    for (const t of [0, 2000, 4000]) counter.record(t, 1900);
    expect(counter.getFps()).toBeCloseTo(0.5, 6);
    expect(counter.getAvgFrameMs()).toBe(1900);
  });

  it('ignores broken samples and starts over if the clock jumps back', () => {
    const counter = new RollingFpsCounter();
    feed(counter, 60, 1, 50_000);
    counter.record(Number.NaN, 4);
    counter.record(51_000, Number.NaN);
    counter.record(Infinity, 4);
    expect(counter.getFps()).toBeCloseTo(60, 6);
    expect(counter.getAvgFrameMs()).toBeCloseTo(4, 6);
    feed(counter, 30, 0.5, 0);
    expect(counter.getFps()).toBeCloseTo(30, 6);
  });

  it('reset clears both readings', () => {
    const counter = new RollingFpsCounter();
    const end = feed(counter, 60, 1);
    counter.reset();
    expect([counter.getFps(), counter.getAvgFrameMs()]).toEqual([0, 0]);
    feed(counter, 30, 0.2, end);
    expect(counter.getFps()).toBeCloseTo(30, 6);
  });
});

describe('webcam helpers', () => {
  it('safely reports no webcam in Node', async () => {
    expect(isWebcamSupported()).toBe(false);
    await expect(requestWebcamStream()).rejects.toThrow(/webcam/i);
  });

  it.each([
    ['no navigator', undefined, false],
    ['an insecure page without mediaDevices', {}, false],
    ['mediaDevices without getUserMedia', { mediaDevices: {} }, false],
    ['a camera API', { mediaDevices: { getUserMedia: () => undefined } }, true],
  ])('detects support given %s', (_name, navigator, supported) => {
    vi.stubGlobal('navigator', navigator);
    expect(isWebcamSupported()).toBe(supported);
  });

  it('asks for a 640×480 front camera without audio unless told otherwise', async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    await expect(requestWebcamStream()).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenLastCalledWith({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false,
    });

    const custom = { video: { facingMode: 'environment' } };
    await requestWebcamStream(custom);
    expect(getUserMedia).toHaveBeenLastCalledWith(custom);
  });

  it('hands the browser error back untouched when permission is denied', async () => {
    const denied = new DOMException('Permission denied', 'NotAllowedError');
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(denied) },
    });
    await expect(requestWebcamStream()).rejects.toBe(denied);
  });

  it('stops every track, and accepts a missing or empty stream', () => {
    const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }, { stop: vi.fn() }];
    stopMediaStream({ getTracks: () => tracks } as unknown as MediaStream);
    for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1);

    expect(() => stopMediaStream(null)).not.toThrow();
    expect(() => stopMediaStream({ getTracks: () => [] } as unknown as MediaStream)).not.toThrow();
  });
});

describe('sampleVideoFrameToBuffer', () => {
  const readyVideo = { readyState: 2, videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement;

  function fakeCanvas(hasContext = true) {
    let width = 300;
    let height = 150;
    const resized = vi.fn();
    const ctx = {
      drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4).fill(9),
      })),
    };
    const canvas = {
      get width() {
        return width;
      },
      set width(value: number) {
        width = value;
        resized();
      },
      get height() {
        return height;
      },
      set height(value: number) {
        height = value;
        resized();
      },
      getContext: () => (hasContext ? ctx : null),
    };
    return { canvas: canvas as unknown as HTMLCanvasElement, ctx, resized };
  }

  it('returns an RGBA buffer of exactly the requested size', () => {
    const { canvas, ctx } = fakeCanvas();
    const buffer = sampleVideoFrameToBuffer(readyVideo, canvas, 64, 36);
    expect(buffer).toEqual({
      width: 64,
      height: 36,
      data: new Uint8ClampedArray(64 * 36 * 4).fill(9),
    });
    expect(ctx.drawImage).toHaveBeenCalledWith(readyVideo, 0, 0, 64, 36);
  });

  it('reallocates the scratch canvas only when the size changes', () => {
    const { canvas, resized } = fakeCanvas();
    sampleVideoFrameToBuffer(readyVideo, canvas, 64, 36);
    const afterFirst = resized.mock.calls.length;
    for (let i = 0; i < 5; i++) sampleVideoFrameToBuffer(readyVideo, canvas, 64, 36);
    expect(resized).toHaveBeenCalledTimes(afterFirst);
    sampleVideoFrameToBuffer(readyVideo, canvas, 32, 18);
    expect([canvas.width, canvas.height]).toEqual([32, 18]);
  });

  it('rounds fractional targets down to whole pixels', () => {
    const { canvas } = fakeCanvas();
    const buffer = sampleVideoFrameToBuffer(readyVideo, canvas, 64.9, 36.2);
    expect([buffer?.width, buffer?.height, buffer?.data.length]).toEqual([64, 36, 64 * 36 * 4]);
  });

  it.each([
    ['nothing is loaded', { readyState: 0, videoWidth: 0, videoHeight: 0 }],
    ['only metadata is loaded or a seek is under way', { readyState: 1 }],
    ['the stream has no picture', { videoWidth: 0, videoHeight: 0 }],
  ])('returns null and leaves the canvas alone while %s', (_name, state) => {
    const { canvas, ctx, resized } = fakeCanvas();
    const video = { ...readyVideo, ...state } as HTMLVideoElement;
    expect(sampleVideoFrameToBuffer(video, canvas, 64, 36)).toBeNull();
    expect(ctx.drawImage).not.toHaveBeenCalled();
    expect(resized).not.toHaveBeenCalled();
  });

  it.each([
    [0, 36],
    [64, 0],
    [-64, 36],
    [0.5, 36],
    [Number.NaN, 36],
    [64, Infinity],
  ])('returns null for an unusable %d×%d target', (width, height) => {
    const { canvas, ctx } = fakeCanvas();
    expect(sampleVideoFrameToBuffer(readyVideo, canvas, width, height)).toBeNull();
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it('returns null when the canvas cannot give a 2D context', () => {
    const { canvas } = fakeCanvas(false);
    expect(sampleVideoFrameToBuffer(readyVideo, canvas, 64, 36)).toBeNull();
  });
});

describe('formatVideoHud', () => {
  const gpu = { fps: 59.94, frameTimeMs: 2, backend: 'webgl2', width: 320, height: 180 } as const;
  const cpu = { ...gpu, fps: 21.7, backend: 'cpu' } as const;
  const starting = { ...gpu, fps: 0 };
  const cam = { kind: 'webcam', currentTime: 3.4, duration: Infinity } as const;
  const clip = { kind: 'video-file', currentTime: 3.4, duration: 10.2 } as const;

  it.each([
    ['LIVE WEBCAM · 60 FPS · GPU', { ...cam, isPlaying: true, metrics: gpu }],
    ['LIVE WEBCAM · 22 FPS · CPU', { ...cam, isPlaying: true, metrics: cpu }],
    ['LIVE WEBCAM · -- FPS · GPU', { ...cam, isPlaying: true, metrics: starting }],
    ['LIVE WEBCAM · PAUSED · GPU', { ...cam, isPlaying: false, metrics: gpu }],
    ['LIVE WEBCAM · NO SIGNAL', { ...cam, isPlaying: true, metrics: null }],
    ['LIVE WEBCAM · NO SIGNAL', { ...cam, isPlaying: false, metrics: null }],
    ['VIDEO · 00:03 / 00:10 · 60 FPS · GPU', { ...clip, isPlaying: true, metrics: gpu }],
    ['VIDEO · 00:03 / 00:10 · 22 FPS · CPU', { ...clip, isPlaying: true, metrics: cpu }],
    ['VIDEO · 00:03 / 00:10 · -- FPS · GPU', { ...clip, isPlaying: true, metrics: starting }],
    ['VIDEO · 00:03 / 00:10 · PAUSED · CPU', { ...clip, isPlaying: false, metrics: cpu }],
    ['VIDEO · 00:03 / 00:10 · NO SIGNAL', { ...clip, isPlaying: true, metrics: null }],
    ['VIDEO · 00:03 / 00:10 · NO SIGNAL', { ...clip, isPlaying: false, metrics: null }],
    [
      'VIDEO · 74:58 / 75:00 · 60 FPS · GPU',
      { ...clip, currentTime: 4498, duration: 4500, isPlaying: true, metrics: gpu },
    ],
  ] as const)('reads %s', (expected, state) => {
    expect(formatVideoHud(state)).toBe(expected);
  });

  it.each([Number.NaN, Infinity, 0, -1])('shows --:-- for an unknown length (%d)', (duration) => {
    expect(formatVideoHud({ ...clip, duration, isPlaying: true, metrics: gpu })).toBe(
      'VIDEO · 00:03 / --:-- · 60 FPS · GPU',
    );
  });
});

describe('VideoFrameLoop', () => {
  const GPU_FRAME: RenderedVideoFrame = { backend: 'webgl2', width: 320, height: 180 };
  const CPU_FRAME: RenderedVideoFrame = { ...GPU_FRAME, backend: 'cpu' };

  class FakeVideo extends EventTarget {
    readyState = 4;
    videoWidth = 1280;
    videoHeight = 720;
    seeking = false;
    /** Set for a camera, null for a file */
    srcObject: { active: boolean } | null = null;
  }

  /** A loop on a hand-cranked display: `frames(n)` is n screen refreshes. */
  function createRig(isPlaying: boolean) {
    let clock = 0;
    let nextId = 1;
    const queue = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      queue.set(nextId, callback);
      return nextId++;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      queue.delete(id);
    });
    vi.spyOn(performance, 'now').mockImplementation(() => clock);

    const video = new FakeVideo();
    const log: string[] = [];
    const metrics: (VideoFrameMetrics | null)[] = [];
    let renderMs = 0;
    const createRenderer = (name: string, frame: RenderedVideoFrame | null = GPU_FRAME) =>
      vi.fn<VideoFrameRenderer>(() => {
        log.push(name);
        clock += renderMs;
        return frame;
      });
    const renderer = createRenderer('draw');
    const onSeekSettled = vi.fn();
    const loop = new VideoFrameLoop({
      video: video as unknown as HTMLVideoElement,
      canvas: {} as HTMLCanvasElement,
      onMetrics: (m) => metrics.push(m),
      onSeek: (time) => log.push(`seek ${time}`),
      onSeekSettled,
    });

    return {
      loop,
      video,
      log,
      metrics,
      renderer,
      createRenderer,
      onSeekSettled,
      isPlaying,
      queued: () => queue.size,
      setRenderMs: (ms: number) => {
        renderMs = ms;
      },
      emit: (type: string) => video.dispatchEvent(new Event(type)),
      frames: (count: number, stepMs = 1000 / 60) => {
        for (let i = 0; i < count; i++) {
          clock += stepMs;
          const due = [...queue.values()];
          queue.clear();
          for (const callback of due) callback(clock);
        }
      },
      /** The browser starts seeking: no frame can be read until it lands. */
      startSeeking: () => {
        video.seeking = true;
        video.readyState = 1;
      },
      landSeek: () => {
        video.seeking = false;
        video.readyState = 4;
        video.dispatchEvent(new Event('seeked'));
      },
    };
  }

  type Rig = ReturnType<typeof createRig>;

  /** Runs the loop past its first draw, then clears the log. */
  function settledRig(isPlaying: boolean): Rig {
    const rig = createRig(isPlaying);
    rig.loop.update(rig.renderer, isPlaying);
    rig.frames(3);
    rig.log.length = 0;
    rig.metrics.length = 0;
    return rig;
  }

  const triggers: [string, number, (rig: Rig) => void][] = [
    ['nothing happens', 0, () => undefined],
    ['an unrelated event fires', 0, (rig) => rig.emit('timeupdate')],
    ['the settings change', 1, (rig) => rig.loop.update(rig.createRenderer('draw'), rig.isPlaying)],
    ['a seek lands', 1, (rig) => rig.landSeek()],
    ['a first frame loads', 1, (rig) => rig.emit('loadeddata')],
  ];

  it.each(triggers)('paused: draws only when needed if %s', (_name, draws, trigger) => {
    const rig = settledRig(false);
    trigger(rig);
    rig.frames(5);
    expect(rig.log).toHaveLength(draws);
    expect(rig.queued()).toBe(0);
  });

  it.each(triggers)('playing: draws once per display frame if %s', (_name, _draws, trigger) => {
    const rig = settledRig(true);
    trigger(rig);
    rig.frames(5);
    expect(rig.log).toHaveLength(5);
    expect(rig.queued()).toBe(1);
  });

  it.each(triggers)('no frame available: draws nothing if %s', (_name, _draws, trigger) => {
    for (const isPlaying of [true, false]) {
      const rig = settledRig(isPlaying);
      trigger(rig);
      rig.video.readyState = 1;
      rig.frames(5);
      expect(rig.log).toEqual([]);
      expect(rig.metrics).toEqual([]);
    }
  });

  it('draws the first frame as soon as a paused video has one', () => {
    const rig = createRig(false);
    rig.video.readyState = 0;
    rig.loop.update(rig.renderer, false);
    rig.frames(5);
    expect(rig.log).toEqual([]);
    rig.video.readyState = 4;
    rig.emit('loadeddata');
    rig.frames(5);
    expect(rig.log).toEqual(['draw']);
  });

  it('stops on pause after one last draw of the frame it stopped on, and starts again on play', () => {
    const rig = settledRig(true);
    rig.loop.update(rig.renderer, false);
    rig.frames(10);
    expect(rig.log).toEqual(['draw']);
    expect(rig.queued()).toBe(0);
    rig.loop.update(rig.renderer, true);
    rig.frames(10);
    expect(rig.log).toHaveLength(11);
  });

  it.each([true, false])(
    'folds many changes in one display frame into one draw (playing: %s)',
    (isPlaying) => {
      const rig = settledRig(isPlaying);
      for (let i = 0; i < 10; i++) {
        rig.loop.update(rig.createRenderer(`settings ${i}`), isPlaying);
        rig.emit('seeked');
      }
      rig.frames(1);
      expect(rig.log).toEqual(['settings 9']);
    },
  );

  it('keeps the last readings when the renderer has nothing to show', () => {
    const playing = settledRig(true);
    const empty = playing.createRenderer('empty', null);
    playing.loop.update(empty, true);
    playing.frames(30);
    expect(empty).toHaveBeenCalledTimes(30);
    expect(playing.metrics).toEqual([]);

    const paused = settledRig(false);
    paused.loop.update(paused.createRenderer('empty', null), false);
    paused.frames(30);
    expect(paused.log).toEqual(['empty']);
    expect(paused.metrics).toEqual([]);
  });

  it('reports no signal when a live camera goes away, and recovers with a new stream', () => {
    const rig = settledRig(true);
    rig.video.srcObject = { active: true };
    rig.frames(30);
    expect(rig.metrics.at(-1)).toMatchObject(GPU_FRAME);
    rig.log.length = 0;
    rig.metrics.length = 0;

    // The element keeps offering the camera's last frame; it must not pass for live.
    rig.video.srcObject = { active: false };
    rig.frames(30);
    expect(rig.log).toEqual([]);
    expect(rig.metrics).toEqual([null]);

    rig.video.srcObject = { active: true };
    rig.frames(1);
    expect(rig.log).toEqual(['draw']);
    expect(rig.metrics.at(-1)).toMatchObject(GPU_FRAME);
  });

  it('can still restyle a frozen camera frame after the camera is switched off', () => {
    const rig = settledRig(false);
    rig.video.srcObject = { active: false };
    rig.loop.update(rig.createRenderer('restyled'), false);
    rig.frames(5);
    expect(rig.log).toEqual(['restyled']);
    expect(rig.metrics).toEqual([expect.objectContaining(GPU_FRAME)]);
  });

  it.each([true, false])('dispose cancels everything (playing: %s)', (isPlaying) => {
    const rig = settledRig(isPlaying);
    rig.loop.update(rig.renderer, isPlaying);
    rig.loop.seek(4);
    expect(rig.queued()).toBe(1);
    rig.loop.dispose();
    expect(rig.queued()).toBe(0);
    rig.emit('seeked');
    rig.emit('loadeddata');
    rig.frames(5);
    expect(rig.queued()).toBe(0);
    expect(rig.log).toEqual([]);
    expect(rig.onSeekSettled).not.toHaveBeenCalled();
  });

  it('stops after a renderer error rather than failing on every frame, then recovers', () => {
    const rig = settledRig(true);
    const failing = vi.fn<VideoFrameRenderer>(() => {
      throw new Error('shader failed');
    });
    rig.loop.update(failing, true);
    expect(() => rig.frames(1)).toThrow('shader failed');
    rig.frames(10);
    expect(failing).toHaveBeenCalledTimes(1);
    rig.loop.update(rig.renderer, true);
    rig.frames(5);
    expect(rig.log).toHaveLength(5);
  });

  describe('seeking', () => {
    it('sends only the newest position of several inside one display frame', () => {
      const rig = settledRig(false);
      for (const time of [1, 2, 3, 4, 5]) rig.loop.seek(time);
      rig.frames(3);
      expect(rig.log).toEqual(['seek 5']);
    });

    it.each([true, false])(
      'draws each landed frame before the next seek and ends on the newest (playing: %s)',
      (isPlaying) => {
        const rig = settledRig(isPlaying);
        rig.loop.seek(1);
        rig.frames(1);
        rig.startSeeking();
        rig.log.length = 0;

        // The thumb keeps moving while the browser is still busy with the first seek.
        for (const time of [2, 3, 4]) {
          rig.loop.seek(time);
          rig.frames(2);
        }
        expect(rig.log).toEqual([]);
        expect(rig.onSeekSettled).not.toHaveBeenCalled();

        // Another slider tick arrives between the landing and the next display frame.
        rig.landSeek();
        rig.loop.seek(5);
        rig.frames(1);
        expect(rig.log).toEqual(['draw', 'seek 5']);
        expect(rig.onSeekSettled).not.toHaveBeenCalled();

        rig.startSeeking();
        rig.frames(4);
        rig.landSeek();
        expect(rig.onSeekSettled).toHaveBeenCalledTimes(1);
        rig.frames(1);
        expect(rig.log).toEqual(['draw', 'seek 5', 'draw']);
      },
    );

    it('drops a waiting seek when a different source loads', () => {
      const rig = settledRig(false);
      rig.startSeeking();
      rig.loop.seek(8);
      rig.frames(2);
      rig.video.seeking = false;
      rig.video.readyState = 4;
      rig.emit('loadeddata');
      rig.frames(3);
      expect(rig.log).toEqual(['draw']);
      expect(rig.onSeekSettled).toHaveBeenCalledTimes(1);
    });
  });

  describe('readings', () => {
    it('publishes about four times a second while playing', () => {
      const rig = createRig(true);
      rig.setRenderMs(5);
      rig.loop.update(rig.renderer, true);
      rig.frames(180, 1000 / 60 - 5);
      expect(rig.metrics.length).toBeGreaterThanOrEqual(11);
      expect(rig.metrics.length).toBeLessThanOrEqual(13);
      expect(rig.metrics[0]).toEqual({ fps: 0, frameTimeMs: 5, ...GPU_FRAME });
      const latest = rig.metrics.at(-1)!;
      expect(latest.fps).toBeCloseTo(60, 6);
      expect(latest.frameTimeMs).toBeCloseTo(5, 6);
    });

    it.each([
      ['the backend switches', CPU_FRAME],
      ['the width changes', { ...GPU_FRAME, width: 640 }],
      ['the height changes', { ...GPU_FRAME, height: 360 }],
    ])('publishes at once when %s', (_name, frame) => {
      const rig = settledRig(true);
      rig.loop.update(rig.createRenderer('changed', frame), true);
      rig.frames(1);
      expect(rig.metrics).toHaveLength(1);
      expect(rig.metrics[0]).toMatchObject(frame);
    });

    it('reports each paused draw on its own: no rate, and that render time', () => {
      const rig = settledRig(true);
      rig.loop.update(rig.renderer, false);
      rig.setRenderMs(3);
      rig.frames(1);
      rig.setRenderMs(40);
      rig.loop.update(rig.createRenderer('slow', CPU_FRAME), false);
      rig.frames(1);
      expect(rig.metrics).toEqual([
        { fps: 0, frameTimeMs: 3, ...GPU_FRAME },
        { fps: 0, frameTimeMs: 40, ...CPU_FRAME },
      ]);
    });

    it('starts a fresh rate after a pause instead of averaging over it', () => {
      const rig = settledRig(true);
      rig.loop.update(rig.renderer, false);
      rig.frames(1);
      rig.frames(1, 700);
      rig.metrics.length = 0;
      rig.loop.update(rig.renderer, true);
      rig.frames(20);
      expect(rig.metrics[0]!.fps).toBe(0);
      expect(rig.metrics.at(-1)!.fps).toBeCloseTo(60, 6);
    });
  });
});
