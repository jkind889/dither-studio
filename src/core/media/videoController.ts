import type { PixelBuffer } from '../types';
import type { Crop } from './videoShape';

export type MediaSourceKind = 'video-file' | 'webcam';

export interface VideoFrameMetrics {
  /** Frames drawn per second; 0 while paused or before a rate can be measured */
  fps: number;
  /** Average time spent inside `renderFrame` */
  frameTimeMs: number;
  backend: 'webgl2' | 'cpu';
  width: number;
  height: number;
}

export type RenderedVideoFrame = Pick<VideoFrameMetrics, 'backend' | 'width' | 'height'>;

/**
 * Draws the video's current frame onto `canvas` and reports what it drew, or
 * returns null when it has nothing to show (the previous picture stays up).
 *
 * A canvas only ever hands out one type of context. A renderer that can switch
 * between WebGL 2 and the CPU must keep its GL context on a canvas of its own
 * and copy the result onto this one with a 2D `drawImage`.
 */
export type VideoFrameRenderer = (
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
) => RenderedVideoFrame | null;

/** HTMLMediaElement.HAVE_CURRENT_DATA, which does not exist in Node. */
const HAVE_CURRENT_DATA = 2;

const METRICS_INTERVAL_MS = 250;

const DEFAULT_WEBCAM_CONSTRAINTS: MediaStreamConstraints = {
  video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
  audio: false,
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

function atLeastOne(value: number): number {
  return value >= 1 ? value : 1; // NaN fails the comparison too
}

/**
 * Sizes one video frame. `sourceWidth/Height` is what to read from the video:
 * its own size, shrunk so the longest side fits `maxDim`. `width/height` is the
 * dithered result, and equals what `preprocessBuffer` makes of that source at
 * the same `pixelScale`.
 */
export function computeVideoTargetDimensions(
  videoWidth: number,
  videoHeight: number,
  maxDim: number,
  pixelScale: number,
): { width: number; height: number; sourceWidth: number; sourceHeight: number } {
  const nativeWidth = Number.isFinite(videoWidth) ? atLeastOne(videoWidth) : 1;
  const nativeHeight = Number.isFinite(videoHeight) ? atLeastOne(videoHeight) : 1;
  const cap = Math.floor(atLeastOne(maxDim));
  const shrink = Math.min(1, cap / Math.max(nativeWidth, nativeHeight));
  const sourceWidth = Math.max(1, Math.round(nativeWidth * shrink));
  const sourceHeight = Math.max(1, Math.round(nativeHeight * shrink));

  const block = Math.floor(atLeastOne(pixelScale));
  return {
    width: Math.max(1, Math.floor(sourceWidth / block)),
    height: Math.max(1, Math.floor(sourceHeight / block)),
    sourceWidth,
    sourceHeight,
  };
}

/** False for the NaN, 0 and Infinity that browsers report for unknown lengths. */
export function hasKnownDuration(duration: number): boolean {
  return Number.isFinite(duration) && duration > 0;
}

/**
 * `MM:SS`, or `MM:SS.d` when there is a fraction to show. `showTenths` pins the
 * digit on or off, so that a ticking readout does not change width.
 */
export function formatTimecode(seconds: number, showTenths?: boolean): string {
  // Cut rather than rounded: a clock must not reach a second early.
  const tenths = hasKnownDuration(seconds) ? Math.floor(seconds * 10) : 0;
  const wholeSeconds = Math.floor(tenths / 10);
  const minutes = String(Math.floor(wholeSeconds / 60)).padStart(2, '0');
  const clock = `${minutes}:${String(wholeSeconds % 60).padStart(2, '0')}`;
  const digit = tenths % 10;
  return (showTenths ?? digit > 0) ? `${clock}.${digit}` : clock;
}

export interface VideoHudState {
  kind: MediaSourceKind;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  /** Null until a frame has been drawn */
  metrics: VideoFrameMetrics | null;
}

/** For example `VIDEO · 00:03 / 00:10 · 60 FPS · GPU`. */
export function formatVideoHud(state: VideoHudState): string {
  const { kind, isPlaying, currentTime, duration, metrics } = state;
  const parts = [kind === 'webcam' ? 'LIVE WEBCAM' : 'VIDEO'];
  if (kind === 'video-file') {
    const total = hasKnownDuration(duration) ? formatTimecode(duration, false) : '--:--';
    parts.push(`${formatTimecode(currentTime, false)} / ${total}`);
  }
  if (!metrics) {
    parts.push('NO SIGNAL');
  } else {
    if (!isPlaying) parts.push('PAUSED');
    else parts.push(`${metrics.fps > 0 ? Math.round(metrics.fps) : '--'} FPS`);
    parts.push(metrics.backend === 'webgl2' ? 'GPU' : 'CPU');
  }
  return parts.join(' · ');
}

/** Frame rate and average frame time over a sliding window. */
export class RollingFpsCounter {
  private samples: { timestampMs: number; frameDurationMs: number }[] = [];

  constructor(private readonly windowMs = 1000) {}

  record(timestampMs: number, frameDurationMs: number): void {
    if (!Number.isFinite(timestampMs) || !Number.isFinite(frameDurationMs)) return;
    const latest = this.samples.at(-1);
    if (latest && timestampMs < latest.timestampMs) this.reset();
    this.samples.push({ timestampMs, frameDurationMs });
    // Two samples always stay, so frames slower than the window still have a rate.
    while (
      this.samples.length > 2 &&
      this.samples[0]!.timestampMs < timestampMs - this.windowMs
    ) {
      this.samples.shift();
    }
  }

  /** 0 until two frames have been recorded. */
  getFps(): number {
    if (this.samples.length < 2) return 0;
    const elapsedMs = this.samples.at(-1)!.timestampMs - this.samples[0]!.timestampMs;
    return elapsedMs > 0 ? ((this.samples.length - 1) * 1000) / elapsedMs : 0;
  }

  getAvgFrameMs(): number {
    if (this.samples.length === 0) return 0;
    const total = this.samples.reduce((sum, sample) => sum + sample.frameDurationMs, 0);
    return total / this.samples.length;
  }

  reset(): void {
    this.samples = [];
  }
}

// ---------------------------------------------------------------------------
// Browser media helpers (safe to import, and to probe, in Node)
// ---------------------------------------------------------------------------

/** Also false on insecure pages, where browsers leave out `mediaDevices`. */
export function isWebcamSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

/**
 * Opens the camera. A refusal rejects with the browser's own DOMException
 * (`NotAllowedError`, `NotFoundError`, `NotReadableError`...).
 *
 * The permission prompt can outlive the view that asked for it: if the stream
 * is no longer wanted when this resolves, pass it to `stopMediaStream`, or the
 * camera stays on.
 */
export async function requestWebcamStream(
  constraints: MediaStreamConstraints = DEFAULT_WEBCAM_CONSTRAINTS,
): Promise<MediaStream> {
  if (!isWebcamSupported()) {
    throw new Error('Webcam capture needs a browser with camera access on a secure page');
  }
  return navigator.mediaDevices.getUserMedia(constraints);
}

/** Stops every track, which is what turns the camera light off. */
export function stopMediaStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

/** True once a camera was unplugged, revoked or stopped. Its last frame stays readable. */
function hasLostCamera(video: HTMLVideoElement): boolean {
  const source = video.srcObject;
  return source !== null && 'active' in source && !source.active;
}

/** False while loading and during a seek, when drawing the video draws nothing. */
export function isVideoFrameReady(video: HTMLVideoElement): boolean {
  return video.readyState >= HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0;
}

/**
 * Reads the video's current frame as RGBA pixels at the target size, or returns
 * null when there is no frame to read. Reuse one `scratchCanvas` across frames. `crop` reads only
 * that part of the video.
 */
export function sampleVideoFrameToBuffer(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
  targetWidth: number,
  targetHeight: number,
  crop?: Crop | null,
): PixelBuffer | null {
  const width = Math.floor(targetWidth);
  const height = Math.floor(targetHeight);
  if (!(width >= 1 && height >= 1 && Number.isFinite(width * height))) return null;
  if (!isVideoFrameReady(video)) return null;

  // Assigning a canvas size reallocates it, even when nothing changes.
  if (scratchCanvas.width !== width) scratchCanvas.width = width;
  if (scratchCanvas.height !== height) scratchCanvas.height = height;
  const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  // The default filter can alias on large reductions, which dithers into shimmer.
  ctx.imageSmoothingQuality = 'medium';
  // Replace instead of blend, or a transparent clip would pile up its old frames.
  ctx.globalCompositeOperation = 'copy';
  if (crop) {
    ctx.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  } else {
    ctx.drawImage(video, 0, 0, width, height);
  }
  return { width, height, data: ctx.getImageData(0, 0, width, height).data };
}

// ---------------------------------------------------------------------------
// Real-time loop
// ---------------------------------------------------------------------------

export interface VideoFrameLoopOptions {
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
  /**
   * Four times a second while playing, at once when size or backend changes, and
   * per paused draw. Null when a live camera has gone away.
   */
  onMetrics: (metrics: VideoFrameMetrics | null) => void;
  /** Should move `video` to this time */
  onSeek: (time: number) => void;
  /** The newest requested position has landed, or its source is gone */
  onSeekSettled: () => void;
}

/**
 * Draws a video onto a canvas with requestAnimationFrame: on every display frame
 * while playing, and while paused only when there is something new to show.
 */
export class VideoFrameLoop {
  private readonly counter = new RollingFpsCounter();
  private renderFrame: VideoFrameRenderer | null = null;
  private isPlaying = false;
  private needsDraw = false;
  private waitingSeek: number | null = null;
  private frameRequest: number | null = null;
  private published: { metrics: VideoFrameMetrics; atMs: number } | null = null;

  constructor(private readonly options: VideoFrameLoopOptions) {
    options.video.addEventListener('loadeddata', this.handleLoaded);
    options.video.addEventListener('seeked', this.handleSeeked);
  }

  /** Adopts the current settings and play state, and draws at least once with them. */
  update(renderFrame: VideoFrameRenderer, isPlaying: boolean): void {
    if (isPlaying !== this.isPlaying) {
      this.counter.reset();
      this.published = null;
    }
    this.renderFrame = renderFrame;
    this.isPlaying = isPlaying;
    this.invalidate();
  }

  /**
   * Requests a new position. A browser asked to seek again mid-seek throws away
   * the frame it was fetching, so a dragged scrubber would freeze the picture.
   * Instead the newest position waits until the previous one has been drawn.
   */
  seek(time: number): void {
    this.waitingSeek = time;
    this.requestTick();
  }

  dispose(): void {
    const { video } = this.options;
    video.removeEventListener('loadeddata', this.handleLoaded);
    video.removeEventListener('seeked', this.handleSeeked);
    if (this.frameRequest !== null) cancelAnimationFrame(this.frameRequest);
    this.frameRequest = null;
  }

  private readonly handleSeeked = (): void => {
    if (this.waitingSeek === null) this.options.onSeekSettled();
    this.invalidate();
  };

  private readonly handleLoaded = (): void => {
    // A position picked on the previous source means nothing on this one.
    this.waitingSeek = null;
    this.options.onSeekSettled();
    this.invalidate();
  };

  private invalidate(): void {
    this.needsDraw = true;
    this.requestTick();
  }

  private requestTick(): void {
    this.frameRequest ??= requestAnimationFrame(this.tick);
  }

  private readonly tick = (timestampMs: number): void => {
    this.frameRequest = null;
    if (this.isPlaying || this.needsDraw) this.draw(timestampMs);
    if (this.waitingSeek !== null && !this.options.video.seeking) {
      const time = this.waitingSeek;
      this.waitingSeek = null;
      this.options.onSeek(time);
    }
    if (this.isPlaying) this.requestTick();
  };

  private draw(timestampMs: number): void {
    const { video, canvas } = this.options;
    this.needsDraw = false;
    // A frame frozen with pause may outlive its camera, but must never pass for live.
    if (this.isPlaying && hasLostCamera(video)) {
      if (this.published) this.options.onMetrics(null);
      this.published = null;
      return;
    }
    if (!this.renderFrame || !isVideoFrameReady(video)) return;

    const startedAt = performance.now();
    const frame = this.renderFrame(video, canvas);
    if (!frame) return;
    // A paused draw stands alone: it has no rate, only its own render time.
    if (!this.isPlaying) this.counter.reset();
    this.counter.record(timestampMs, performance.now() - startedAt);
    this.publish(frame, timestampMs);
  }

  private publish({ backend, width, height }: RenderedVideoFrame, timestampMs: number): void {
    if (this.isPlaying && this.published) {
      const { metrics, atMs } = this.published;
      const isSameOutput =
        metrics.backend === backend && metrics.width === width && metrics.height === height;
      if (isSameOutput && timestampMs - atMs < METRICS_INTERVAL_MS) return;
    }
    const metrics: VideoFrameMetrics = {
      fps: this.counter.getFps(),
      frameTimeMs: this.counter.getAvgFrameMs(),
      backend,
      width,
      height,
    };
    this.published = { metrics, atMs: timestampMs };
    this.options.onMetrics(metrics);
  }
}
