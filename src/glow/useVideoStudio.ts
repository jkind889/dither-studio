import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { runDitherWithShape } from '../core/algorithms/shapedDither';
import { applyColorBlocks } from '../core/blocks';
import { applyEnhancements } from '../core/enhance';
import { exportBufferToPng, triggerDownload } from '../core/exporters';
import { GLOW_GIF_COLORS, GLOW_SCALE, lightestInk } from '../core/glow';
import { isWebGL2Supported, supportsGpuAlgorithm, WebGLDitherPipeline } from '../core/gpu';
import { applyGradientMap } from '../core/gradientMap';
import { GIF_FRAME_MS, gifFrameSize, planGifLoop, type GifLoopPlan } from '../core/media/gifCapture';
import {
  DEFAULT_MOTION_LIGHT,
  leadIn,
  MotionLight,
  type MotionLightSettings,
} from '../core/media/motionLight';
import {
  computeVideoTargetDimensions,
  hasKnownDuration,
  isWebcamSupported,
  requestWebcamStream,
  sampleVideoFrameToBuffer,
  stopMediaStream,
  type MediaSourceKind,
  type VideoFrameMetrics,
  type VideoFrameRenderer,
} from '../core/media/videoController';
import { movieCell, shapeVideo, type VideoShape } from '../core/media/videoShape';
import { preprocessBuffer } from '../core/preprocess';
import type { PixelBuffer } from '../core/types';
import { CanvasVideoRecorder, isWebMRecordingSupported } from '../core/videoExport';
import { encodeLoopGifAsync, type LoopGifRequest } from '../core/worker/loopGif';
import { drawGlow } from '../ui/drawGlow';
import { measureFrameRate } from './measureFrameRate';
import { canEncodeMovies, MovieEncoder } from './movieEncoder';
import type { DitherSettings } from '../ui/useDitherSettings';

interface ActiveVideoSource {
  kind: MediaSourceKind;
  name: string;
  element: HTMLVideoElement;
  objectUrl?: string;
  stream?: MediaStream;
}

/** Length of a GIF from a source that never ends, such as a webcam */
export const GIF_BURST_FRAMES = 24;

/** One GIF being captured */
interface GifCapture {
  frames: PixelBuffer[];
  lastCaptureMs: number;
  /** Steps through one full turn of a video. Null takes a burst from a live source instead. */
  loop: (GifLoopPlan & { resumeAt: number; wasPlaying: boolean }) | null;
}

/** Longest side, in pixels before scaling, that a video is dithered at */
const MAX_VIDEO_SIDE = 720;

/** One MP4 being made, frame by frame */
interface MovieCapture {
  times: number[];
  fps: number;
  done: number;
  /** Made with the first frame, which tells the size */
  encoder: MovieEncoder | null;
  /** Whether a frame is on its way to the encoder */
  isBusy: boolean;
  resumeAt: number;
  wasPlaying: boolean;
}

/** Screen refreshes to wait after a jump during playback, instead of flashing an unlit frame */
const MAX_UNLIT_REFRESHES = 6;

/** Puts a video back to where it was before a GIF was captured from it. */
function resumeAfterGif(video: HTMLVideoElement, { loop }: GifCapture) {
  if (!loop) return;
  video.currentTime = loop.resumeAt;
  if (loop.wasPlaying) void video.play().catch(() => {});
}

interface VideoStudioOptions {
  settings: DitherSettings;
  /** Keep it the same between renders. */
  onNotice: (message: string | null) => void;
}

/** A playing video or webcam: opening it, drawing its frames dithered, and saving them */
export function useVideoStudio({
  settings,
  onNotice,
}: VideoStudioOptions) {
  const fileName = `glow-${settings.algorithm}`;
  const {
    preprocess,
    sharpenAmount,
    sharpenRadius,
    sCurve,
    blocksEnabled,
    blocks,
    gradientStops,
    gradientEnabled,
    algorithm,
    halftoneShape,
    glow,
    options,
  } = settings;
  /** Lights up what moves in a video */
  const [motionLight, setMotionLight] = useState<MotionLightSettings>(DEFAULT_MOTION_LIGHT);
  const [source, setSource] = useState<ActiveVideoSource | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isLooping, setIsLooping] = useState(true);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [metrics, setMetrics] = useState<VideoFrameMetrics | null>(null);
  const [isRecordingWebM, setIsRecordingWebM] = useState(false);
  const [gifProgress, setGifProgress] = useState<{ done: number; total: number } | null>(null);
  const [isSavingGif, setIsSavingGif] = useState(false);
  const [movieProgress, setMovieProgress] = useState<{ done: number; total: number } | null>(null);
  const [shape, setShape] = useState<VideoShape>('video');
  /** Which part of the video stays when it is cropped, 0..1 */
  const [cropPosition, setCropPosition] = useState(0.5);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gpuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gpuPipelineRef = useRef<WebGLDitherPipeline | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  /** The dithered frame before its glow is added */
  const unlitCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recorderRef = useRef<CanvasVideoRecorder | null>(null);
  const webcamRequestIdRef = useRef(0);
  const gifCaptureRef = useRef<GifCapture | null>(null);
  const movieCaptureRef = useRef<MovieCapture | null>(null);
  const movieCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gifCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const motionLightRef = useRef(new MotionLight());
  const unlitRefreshesRef = useRef(0);
  /**
   * A paused video that jumped is being stepped up to its new position, to see what moves there.
   * `expected` is where it was last sent, `rest` where it goes next.
   */
  const leadInRef = useRef<{
    target: number;
    expected: number;
    rest: number[];
    hasBegun: boolean;
  } | null>(null);

  const webcamAvailable = useMemo(() => isWebcamSupported(), []);
  const webmAvailable = useMemo(() => isWebMRecordingSupported(), []);
  const webglAvailable = useMemo(() => isWebGL2Supported(), []);

  // Cleanup GPU pipeline & recorder on unmount
  useEffect(() => {
    return () => {
      gpuPipelineRef.current?.dispose();
      gpuPipelineRef.current = null;
      recorderRef.current?.cancel();
      recorderRef.current = null;
      movieCaptureRef.current?.encoder?.cancel();
      movieCaptureRef.current = null;
    };
  }, []);

  // Cleanup active video URL / webcam stream whenever source changes or unmounts
  useEffect(() => {
    if (!source) return;
    const { element, objectUrl, stream } = source;

    const onTimeUpdate = () => {
      // The timeline should not twitch while the video is stepped behind the scenes.
      if (!leadInRef.current) setTime(element.currentTime);
    };
    const onDurationChange = () => setDuration(element.duration);
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);

    element.addEventListener('timeupdate', onTimeUpdate);
    element.addEventListener('durationchange', onDurationChange);
    element.addEventListener('loadedmetadata', onDurationChange);
    element.addEventListener('play', onPlay);
    element.addEventListener('pause', onPause);

    return () => {
      element.removeEventListener('timeupdate', onTimeUpdate);
      element.removeEventListener('durationchange', onDurationChange);
      element.removeEventListener('loadedmetadata', onDurationChange);
      element.removeEventListener('play', onPlay);
      element.removeEventListener('pause', onPause);
      element.pause();
      element.srcObject = null;
      element.removeAttribute('src');
      element.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (stream) stopMediaStream(stream);
    };
  }, [source]);

  const close = useCallback(() => {
    webcamRequestIdRef.current++;
    if (recorderRef.current?.isRecording) {
      recorderRef.current.cancel();
      setIsRecordingWebM(false);
    }
    gifCaptureRef.current = null;
    movieCaptureRef.current?.encoder?.cancel();
    movieCaptureRef.current = null;
    setMovieProgress(null);
    motionLightRef.current.reset();
    leadInRef.current = null;
    setGifProgress(null);
    setSource(null);
    setMetrics(null);
    setTime(0);
    setDuration(0);
  }, []);

  const openFile = useCallback(
    (file: File) => {
      close();
      onNotice(null);
      const objectUrl = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.src = objectUrl;
      video.loop = isLooping;
      video.muted = true;
      video.playsInline = true;
      video.crossOrigin = 'anonymous';
      setSource({
        kind: 'video-file',
        name: file.name,
        element: video,
        objectUrl,
      });
      void video.play().catch(() => setIsPlaying(false));
    },
    [isLooping, close, onNotice],
  );

  const toggleWebcam = useCallback(async () => {
    if (source?.kind === 'webcam') {
      close();
      onNotice(null);
      return;
    }
    close();
    onNotice(null);
    const reqId = ++webcamRequestIdRef.current;
    try {
      const stream = await requestWebcamStream();
      if (webcamRequestIdRef.current !== reqId) {
        stopMediaStream(stream);
        return;
      }
      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      setSource({
        kind: 'webcam',
        name: 'Live Webcam',
        element: video,
        stream,
      });
      await video.play();
    } catch (err) {
      onNotice(
        err instanceof Error ? err.message : 'Unable to access webcam',
      );
    }
  }, [close, source, onNotice]);

  const saveGif = useCallback(async (request: LoopGifRequest, name: string) => {
    setIsSavingGif(true);
    try {
      const bytes = await encodeLoopGifAsync(request);
      triggerDownload(new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' }), name);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'GIF export failed');
    } finally {
      setIsSavingGif(false);
    }
  }, [onNotice]);

  const endMovie = useCallback((video: HTMLVideoElement, movie: MovieCapture) => {
    if (movieCaptureRef.current === movie) movieCaptureRef.current = null;
    movie.encoder?.cancel();
    setMovieProgress(null);
    video.currentTime = movie.resumeAt;
    if (movie.wasPlaying) void video.play().catch(() => {});
  }, []);

  const addMovieFrame = useCallback(
    async (video: HTMLVideoElement, movie: MovieCapture, canvas: HTMLCanvasElement) => {
      const isLive = () => movieCaptureRef.current === movie;
      movie.isBusy = true;
      try {
        // H.264 needs even sides. The odd last line is left out.
        const width = canvas.width & ~1;
        const height = canvas.height & ~1;
        movie.encoder ??= new MovieEncoder(width, height, movie.fps);
        await movie.encoder.add(canvas);
        if (!isLive()) return;
        movie.done++;
        const next = movie.times[movie.done];
        setMovieProgress({ done: movie.done, total: movie.times.length });
        if (next !== undefined) {
          video.currentTime = next;
          return;
        }
        const blob = await movie.encoder.finish();
        if (!isLive()) return;
        triggerDownload(blob, `${fileName}.mp4`);
        endMovie(video, movie);
      } catch (err) {
        if (!isLive()) return;
        onNotice(err instanceof Error ? `MP4 export failed: ${err.message}` : 'MP4 export failed');
        endMovie(video, movie);
      } finally {
        movie.isBusy = false;
      }
    },
    [endMovie, fileName, onNotice],
  );

  const renderFrame = useCallback<VideoFrameRenderer>(
    (video, shownCanvas) => {
      const isGlowing = glow > 0;
      const displayCanvas = isGlowing
        ? (unlitCanvasRef.current ??= document.createElement('canvas'))
        : shownCanvas;
      const own = { width: video.videoWidth, height: video.videoHeight };
      const shaped =
        shape === 'video'
          ? null
          : shapeVideo(own, shape, cropPosition, preprocess.pixelScale, MAX_VIDEO_SIDE);
      const crop = shaped?.crop ?? null;
      const { width, height } =
        shaped ??
        computeVideoTargetDimensions(own.width, own.height, MAX_VIDEO_SIDE, preprocess.pixelScale);
      if (displayCanvas.width !== width) displayCanvas.width = width;
      if (displayCanvas.height !== height) displayCanvas.height = height;
      const ctx = displayCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;

      const mirror = source?.kind === 'webcam';
      const isMotionLit = motionLight.amount > 0;
      const canUseGpu =
        webglAvailable &&
        !isMotionLit &&
        sharpenAmount === 0 &&
        sCurve === 0 &&
        !gradientEnabled &&
        !blocksEnabled &&
        supportsGpuAlgorithm(algorithm) &&
        (algorithm !== 'halftone' || halftoneShape === 'circle');

      let backend: 'webgl2' | 'cpu' = 'cpu';

      if (canUseGpu) {
        try {
          if (!gpuPipelineRef.current) {
            const offscreen = gpuCanvasRef.current ?? document.createElement('canvas');
            gpuCanvasRef.current = offscreen;
            gpuPipelineRef.current = new WebGLDitherPipeline(offscreen);
          }
          const gpu = gpuPipelineRef.current;
          let picture: HTMLVideoElement | HTMLCanvasElement = video;
          if (crop) {
            const canvas = (cropCanvasRef.current ??= document.createElement('canvas'));
            canvas.width = Math.round(crop.width);
            canvas.height = Math.round(crop.height);
            canvas
              .getContext('2d')
              ?.drawImage(
                video,
                crop.x,
                crop.y,
                crop.width,
                crop.height,
                0,
                0,
                canvas.width,
                canvas.height,
              );
            picture = canvas;
          }
          const ok = gpu.renderDither(
            picture,
            width,
            height,
            { ...options, algorithm },
            preprocess,
          );
          if (ok && gpuCanvasRef.current) {
            ctx.save();
            ctx.imageSmoothingEnabled = false;
            if (mirror) {
              ctx.translate(width, 0);
              ctx.scale(-1, 1);
            }
            ctx.drawImage(gpuCanvasRef.current, 0, 0, width, height);
            ctx.restore();
            backend = 'webgl2';
          }
        } catch {
          gpuPipelineRef.current?.dispose();
          gpuPipelineRef.current = null;
        }
      }

      if (backend === 'cpu') {
        const scratch = scratchCanvasRef.current ?? document.createElement('canvas');
        scratchCanvasRef.current = scratch;
        const sampled = sampleVideoFrameToBuffer(video, scratch, width, height, crop);
        if (!sampled) return null;
        let scene = sampled;
        const light = motionLightRef.current;
        if (isMotionLit) {
          if (video.seeking) return null;
          const at = video.currentTime;
          // Playing or scrubbing meanwhile takes over.
          if (leadInRef.current && Math.abs(at - leadInRef.current.expected) > 0.02) {
            leadInRef.current = null;
          }
          const hasPast = light.see(sampled, at, motionLight.trail);
          const lead = leadInRef.current;
          // A new pixel scale on the way there loses the past, so the approach starts over.
          if (!hasPast && video.paused && (!lead || lead.hasBegun)) {
            const target = lead?.target ?? at;
            const [first, ...rest] = leadIn(target, video.duration);
            if (first !== undefined) {
              light.reset();
              leadInRef.current = { target, expected: first, rest, hasBegun: false };
              video.currentTime = first;
              return null;
            }
          }
          if (lead) {
            lead.hasBegun = true;
            const next = lead.rest.shift();
            if (next !== undefined) {
              lead.expected = next;
              video.currentTime = next;
              return null;
            }
            leadInRef.current = null;
            setTime(at);
          }
          if (!hasPast && !video.paused && unlitRefreshesRef.current < MAX_UNLIT_REFRESHES) {
            unlitRefreshesRef.current++;
            return null;
          }
          unlitRefreshesRef.current = 0;
          scene = light.draw(motionLight);
        } else {
          light.reset();
        }
        const prep = preprocessBuffer(scene, { ...preprocess, pixelScale: 1 });
        const enhanced =
          sharpenAmount === 0 && sCurve === 0
            ? prep
            : applyEnhancements(prep, { sharpenAmount, sharpenRadius, sCurve });
        const blocky = blocksEnabled ? applyColorBlocks(enhanced, blocks) : enhanced;
        const mapped = gradientEnabled ? applyGradientMap(blocky, gradientStops) : blocky;
        const outBuf = runDitherWithShape(
          mapped,
          { ...options, algorithm },
          halftoneShape,
        ).buffer;
        if (mirror) {
          scratch.width = width;
          scratch.height = height;
          const sctx = scratch.getContext('2d');
          if (!sctx) return null;
          sctx.putImageData(
            new ImageData(new Uint8ClampedArray(outBuf.data), width, height),
            0,
            0,
          );
          ctx.save();
          ctx.translate(width, 0);
          ctx.scale(-1, 1);
          ctx.drawImage(scratch, 0, 0);
          ctx.restore();
        } else {
          ctx.putImageData(
            new ImageData(new Uint8ClampedArray(outBuf.data), width, height),
            0,
            0,
          );
        }
      }

      if (isGlowing) {
        const scratch = (scratchCanvasRef.current ??= document.createElement('canvas'));
        drawGlow(displayCanvas, shownCanvas, scratch, lightestInk(options.palette), glow);
      }

      const capture = gifCaptureRef.current;
      if (capture && !video.seeking) {
        const now = performance.now();
        const { loop, frames } = capture;
        const target = loop?.times[frames.length];
        const isDue =
          loop && target !== undefined
            ? video.paused && Math.abs(video.currentTime - target) * 1000 < loop.delayMs / 4
            : now - capture.lastCaptureMs >= GIF_FRAME_MS;
        if (isDue) {
          capture.lastCaptureMs = now;
          const size = gifFrameSize(width, height, Math.round(shownCanvas.width / width));
          const gifCanvas = (gifCanvasRef.current ??= document.createElement('canvas'));
          if (gifCanvas.width !== size.width) gifCanvas.width = size.width;
          if (gifCanvas.height !== size.height) gifCanvas.height = size.height;
          const gifCtx = gifCanvas.getContext('2d', { willReadFrequently: true });
          if (!gifCtx) return null;
          gifCtx.imageSmoothingQuality = 'high';
          gifCtx.drawImage(shownCanvas, 0, 0, size.width, size.height);
          const { data } = gifCtx.getImageData(0, 0, size.width, size.height);
          frames.push({ ...size, data });
          const total = loop ? loop.times.length : GIF_BURST_FRAMES;
          setGifProgress({ done: frames.length, total });
          if (frames.length >= total) {
            gifCaptureRef.current = null;
            setGifProgress(null);
            resumeAfterGif(video, capture);
            void saveGif(
              {
                frames,
                delayMs: loop?.delayMs ?? GIF_FRAME_MS,
                // Glowing frames are already enlarged.
                scale: isGlowing ? 1 : Math.max(1, preprocess.pixelScale),
                maxColors: isGlowing ? GLOW_GIF_COLORS : undefined,
              },
              `${fileName}.gif`,
            );
          }
        }
        const next = loop?.times[frames.length];
        if (gifCaptureRef.current && next !== undefined) {
          // Drawn again once the video gets there. Playing or scrubbing meanwhile is undone.
          video.pause();
          video.currentTime = next;
        }
      }

      const movie = movieCaptureRef.current;
      const movieTime = movie?.times[movie.done];
      if (movie && movieTime !== undefined && !movie.isBusy && !video.seeking) {
        if (video.paused && Math.abs(video.currentTime - movieTime) < 0.25 / movie.fps) {
          const cell = movieCell(width, height);
          const canvas = (movieCanvasRef.current ??= document.createElement('canvas'));
          if (isGlowing) {
            const scratch = (scratchCanvasRef.current ??= document.createElement('canvas'));
            drawGlow(displayCanvas, canvas, scratch, lightestInk(options.palette), glow, cell);
          } else {
            canvas.width = width * cell;
            canvas.height = height * cell;
            const movieCtx = canvas.getContext('2d', { willReadFrequently: true });
            if (!movieCtx) return null;
            movieCtx.imageSmoothingEnabled = false;
            movieCtx.drawImage(displayCanvas, 0, 0, canvas.width, canvas.height);
          }
          void addMovieFrame(video, movie, canvas);
        } else {
          // Playing or scrubbing meanwhile is undone.
          video.pause();
          video.currentTime = movieTime;
        }
      }

      return { backend, width, height };
    },
    [
      addMovieFrame,
      algorithm,
      blocks,
      blocksEnabled,
      cropPosition,
      fileName,
      glow,
      gradientEnabled,
      gradientStops,
      halftoneShape,
      motionLight,
      options,
      preprocess,
      sCurve,
      saveGif,
      sharpenAmount,
      shape,
      sharpenRadius,
      source?.kind,
      webglAvailable,
    ],
  );

  const toggleRecording = async () => {
    if (isRecordingWebM && recorderRef.current) {
      setIsRecordingWebM(false);
      try {
        const blob = await recorderRef.current.stop();
        triggerDownload(
          blob,
          `${fileName}.webm`,
        );
      } catch (err) {
        onNotice(
          err instanceof Error ? err.message : 'WebM recording failed',
        );
      }
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    onNotice(null);
    try {
      const recorder = recorderRef.current ?? new CanvasVideoRecorder();
      recorderRef.current = recorder;
      recorder.start(canvas, { fps: 30, videoBitsPerSecond: 6_000_000 });
      setIsRecordingWebM(true);
    } catch (err) {
      onNotice(
        err instanceof Error ? err.message : 'Unable to start WebM recording',
      );
    }
  };

  const captureGif = () => {
    if (!source) return;
    const video = source.element;
    const running = gifCaptureRef.current;
    if (running) {
      gifCaptureRef.current = null;
      setGifProgress(null);
      resumeAfterGif(video, running);
      return;
    }
    onNotice(null);
    const plan = source.kind === 'video-file' ? planGifLoop(video.duration) : null;
    gifCaptureRef.current = {
      frames: [],
      lastCaptureMs: 0,
      loop: plan && { ...plan, resumeAt: video.currentTime, wasPlaying: !video.paused },
    };
    setGifProgress({ done: 0, total: plan ? plan.times.length : GIF_BURST_FRAMES });
    if (plan) {
      video.pause();
      video.currentTime = plan.times[0]!;
    } else if (video.paused) {
      void video.play().catch(() => {});
    }
  };

  /** Saves the whole video as an MP4, or stops one that is being saved */
  const captureMovie = async () => {
    if (!source) return;
    const video = source.element;
    const running = movieCaptureRef.current;
    if (running) {
      endMovie(video, running);
      return;
    }
    onNotice(null);
    const movie: MovieCapture = {
      times: [],
      fps: 30,
      done: 0,
      encoder: null,
      isBusy: false,
      resumeAt: video.currentTime,
      wasPlaying: !video.paused,
    };
    movieCaptureRef.current = movie;
    setMovieProgress({ done: 0, total: 0 });
    const fps = await measureFrameRate(video);
    if (movieCaptureRef.current !== movie) return;
    video.pause();
    const count = Math.max(1, Math.round(video.duration * fps));
    movie.fps = fps;
    movie.times = Array.from({ length: count }, (_, i) =>
      Math.min((i + 0.5) / fps, video.duration - 0.001),
    );
    setMovieProgress({ done: 0, total: count });
    video.currentTime = movie.times[0]!;
  };

  /** Saves the frame on screen as a PNG */
  const exportFrame = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || canvas.width === 0 || canvas.height === 0) return;
    const { width, height } = canvas;
    const frame = { width, height, data: ctx.getImageData(0, 0, width, height).data };
    exportBufferToPng(
      frame,
      // A glowing frame is already enlarged.
      glow > 0
        ? Math.max(1, Math.round(preprocess.pixelScale / GLOW_SCALE))
        : Math.max(1, preprocess.pixelScale),
      `${fileName}-frame.png`,
    );
  };

  return {
    source,
    isPlaying,
    togglePlay: () => {
      if (!source) return;
      if (source.element.paused) void source.element.play().catch(() => {});
      else source.element.pause();
    },
    isLooping,
    toggleLoop: () => {
      const next = !isLooping;
      if (source) source.element.loop = next;
      setIsLooping(next);
    },
    time,
    duration,
    seek: (to: number) => {
      if (!source) return;
      source.element.currentTime = to;
      setTime(to);
    },
    metrics,
    setMetrics,
    canvasRef,
    renderFrame,
    motionLight,
    setMotionLight,
    openFile,
    toggleWebcam,
    webcamAvailable,
    close,
    captureGif,
    gifProgress,
    isSavingGif,
    toggleRecording,
    isRecordingWebM,
    webmAvailable,
    exportFrame,
    captureMovie,
    movieProgress,
    movieAvailable: canEncodeMovies() && hasKnownDuration(duration),
    shape,
    setShape,
    cropPosition,
    setCropPosition,
  };
}

export type VideoStudio = ReturnType<typeof useVideoStudio>;
