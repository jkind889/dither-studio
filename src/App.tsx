import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ALGORITHMS, getAlgorithmMeta, runDither } from './core/algorithms';
import {
  HALFTONE_SHAPES,
  runShapedHalftoneDither,
  type HalftoneSpotShape,
} from './core/algorithms/halftoneShapes';
import {
  computeVoronoiStipples,
  exportStipplesToSvg,
  selectStippleInkAndPaper,
} from './core/algorithms/stipple';
import { exportTspToSvg, solveStippleTsp } from './core/algorithms/tspLine';
import { BUILTIN_PALETTES, hexToRgb, relativeLuminance, rgbToHex } from './core/color';
import { applyEnhancements } from './core/enhance';
import {
  exportBufferToPng,
  exportDitherToSvg,
  triggerDownload,
} from './core/exporters';
import { encodeRgbaGif, type GifFrameRgba } from './core/gifEncoder';
import {
  applyGradientMap,
  DEFAULT_GRADIENT_STOPS,
  type GradientStop,
} from './core/gradientMap';
import {
  isWebGL2Supported,
  supportsGpuAlgorithm,
  WebGLDitherPipeline,
} from './core/gpu';
import {
  compositeLayers,
  createSolidBuffer,
  DEFAULT_LAYERS,
  type StudioLayer,
} from './core/layers';
import {
  computeVideoTargetDimensions,
  isWebcamSupported,
  requestWebcamStream,
  sampleVideoFrameToBuffer,
  stopMediaStream,
  type MediaSourceKind,
  type VideoFrameMetrics,
  type VideoFrameRenderer,
} from './core/media/videoController';
import {
  exportDitherToPsd,
  exportPaletteToAco,
  exportRisographToPsd,
  parseAcoPalette,
} from './core/photoshop';
import { preprocessBuffer } from './core/preprocess';
import { extractOklabPalette } from './core/quantize';
import { DEFAULT_RISO_CONFIG, runRisographSeparation } from './core/risograph';
import { exportRisographPlatesToSvg } from './core/risographExport';
import { generateSample, SAMPLES, type SampleId } from './core/samples';
import { knockOutColor } from './core/transparency';
import type {
  AlgorithmId,
  DitherOptions,
  DitherResult,
  PixelBuffer,
  PreprocessOptions,
  RisoConfig,
  RisoInkLayer,
} from './core/types';
import {
  CanvasVideoRecorder,
  isWebMRecordingSupported,
} from './core/videoExport';
import { PixelCanvas, WipeCanvas } from './ui/CanvasViewport';
import { ColorField } from './ui/ColorField';
import { GradientEditor } from './ui/GradientEditor';
import { LayersPanel } from './ui/LayersPanel';
import { VideoViewport } from './ui/VideoViewport';

type StudioMode = 'single' | 'compare' | 'risograph';

interface ActiveVideoSource {
  kind: MediaSourceKind;
  name: string;
  element: HTMLVideoElement;
  objectUrl?: string;
  stream?: MediaStream;
}

const SERPENTINE_ALGORITHMS = new Set<AlgorithmId>([
  'atkinson',
  'floyd-steinberg',
  'stucki',
  'jarvis-judice-ninke',
]);

const LUMINANCE_ONLY_ALGORITHMS = new Set<AlgorithmId>([
  'halftone',
  'voronoi-stipple',
]);

const GIF_CAPTURE_FRAMES = 24;
const GIF_CAPTURE_INTERVAL_MS = 80;

function loadImageFile(file: File): Promise<PixelBuffer> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // Cap longest dimension for instant interactive feedback
      const maxDim = 960;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      URL.revokeObjectURL(url);
      if (!ctx) {
        reject(new Error('Could not acquire 2D context'));
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      resolve({ width: w, height: h, data: data.data });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode image'));
    };
    img.src = url;
  });
}

function runDitherWithShape(
  source: PixelBuffer,
  options: DitherOptions,
  halftoneShape: HalftoneSpotShape,
): DitherResult {
  if (options.algorithm === 'halftone' && halftoneShape !== 'circle') {
    const t0 = performance.now();
    const res = runShapedHalftoneDither(source, options, halftoneShape);
    return {
      buffer: res.buffer,
      indices: res.indices,
      palette: options.palette,
      durationMs: performance.now() - t0,
    };
  }
  return runDither(source, options);
}

export function App() {
  const [mode, setMode] = useState<StudioMode>('single');
  const [sampleId, setSampleId] = useState<SampleId>('rotunda-glow');
  const [customSource, setCustomSource] = useState<{
    name: string;
    buffer: PixelBuffer;
  } | null>(null);
  const [videoSource, setVideoSource] = useState<ActiveVideoSource | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isLooping, setIsLooping] = useState(true);
  const [videoTime, setVideoTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoMetrics, setVideoMetrics] = useState<VideoFrameMetrics | null>(null);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [isRecordingWebM, setIsRecordingWebM] = useState(false);
  const [gifProgress, setGifProgress] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [preprocess, setPreprocess] = useState<PreprocessOptions>({
    pixelScale: 2,
    brightness: 0,
    contrast: 8,
    gamma: 1.0,
    grayscale: false,
  });
  const [sharpenAmount, setSharpenAmount] = useState(0);
  const [sCurve, setSCurve] = useState(0);
  const [gradientStops, setGradientStops] = useState<GradientStop[]>(DEFAULT_GRADIENT_STOPS);
  const [gradientEnabled, setGradientEnabled] = useState(false);

  const [algorithmA, setAlgorithmA] = useState<AlgorithmId>('atkinson');
  const [algorithmB, setAlgorithmB] = useState<AlgorithmId>('blue-noise');
  const [paletteId, setPaletteId] = useState<string>(BUILTIN_PALETTES[0]!.id);
  const [paletteHexes, setPaletteHexes] = useState<string[]>(
    BUILTIN_PALETTES[0]!.colors,
  );
  /** Palette index left out of the picture, or null to keep every ink */
  const [transparentInk, setTransparentInk] = useState<number | null>(null);
  const [layers, setLayers] = useState<StudioLayer[]>(DEFAULT_LAYERS);
  const [serpentine, setSerpentine] = useState(true);
  const [useOklab, setUseOklab] = useState(true);
  const [strength, setStrength] = useState(1.0);
  const [halftoneCellSize, setHalftoneCellSize] = useState(6);
  const [halftoneAngle, setHalftoneAngle] = useState(30);
  const [halftoneShape, setHalftoneShape] = useState<HalftoneSpotShape>('circle');

  const [riso, setRiso] = useState<RisoConfig>(DEFAULT_RISO_CONFIG);
  const [wipePercent, setWipePercent] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const acoInputRef = useRef<HTMLInputElement | null>(null);
  const videoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gpuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gpuPipelineRef = useRef<WebGLDitherPipeline | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recorderRef = useRef<CanvasVideoRecorder | null>(null);
  const webcamRequestIdRef = useRef(0);
  const isExportingPlatesRef = useRef(false);
  const gifCaptureRef = useRef<{
    active: boolean;
    frames: GifFrameRgba[];
    lastCaptureMs: number;
  }>({ active: false, frames: [], lastCaptureMs: 0 });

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
    };
  }, []);

  // Cleanup active video URL / webcam stream whenever videoSource changes or unmounts
  useEffect(() => {
    if (!videoSource) return;
    const { element, objectUrl, stream } = videoSource;

    const onTimeUpdate = () => setVideoTime(element.currentTime);
    const onDurationChange = () => setVideoDuration(element.duration);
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
  }, [videoSource]);

  const stopActiveVideo = useCallback(() => {
    webcamRequestIdRef.current++;
    if (recorderRef.current?.isRecording) {
      recorderRef.current.cancel();
      setIsRecordingWebM(false);
    }
    gifCaptureRef.current.active = false;
    gifCaptureRef.current.frames = [];
    setGifProgress(null);
    setVideoSource(null);
    setVideoMetrics(null);
    setVideoTime(0);
    setVideoDuration(0);
  }, []);

  const sourceBuffer = useMemo(
    () => customSource?.buffer ?? generateSample(sampleId, 640, 480),
    [customSource, sampleId],
  );

  /** The adjusted picture before any gradient map: the wipe's "before" side */
  const toned = useMemo(() => {
    const base = preprocessBuffer(sourceBuffer, preprocess);
    if (sharpenAmount === 0 && sCurve === 0) return base;
    return applyEnhancements(base, { sharpenAmount, sCurve });
  }, [sourceBuffer, preprocess, sharpenAmount, sCurve]);

  const needsGradient = gradientEnabled || layers.some((l) => l.kind === 'gradient');
  const gradientMapped = useMemo(
    () => (needsGradient ? applyGradientMap(toned, gradientStops) : null),
    [needsGradient, toned, gradientStops],
  );
  /** What the engines dither */
  const prepared = gradientEnabled && gradientMapped ? gradientMapped : toned;

  const paletteRgb = useMemo(
    () => paletteHexes.map(hexToRgb),
    [paletteHexes],
  );

  const resultA = useMemo(
    () =>
      mode === 'risograph' || videoSource !== null
        ? null
        : runDitherWithShape(
            prepared,
            {
              algorithm: algorithmA,
              palette: paletteRgb,
              serpentine,
              strength,
              halftoneCellSize,
              halftoneAngle,
              useOklab,
            },
            halftoneShape,
          ),
    [
      mode,
      videoSource,
      prepared,
      algorithmA,
      paletteRgb,
      serpentine,
      strength,
      halftoneCellSize,
      halftoneAngle,
      useOklab,
      halftoneShape,
    ],
  );

  const resultB = useMemo(
    () =>
      mode === 'compare' && videoSource === null
        ? runDitherWithShape(
            prepared,
            {
              algorithm: algorithmB,
              palette: paletteRgb,
              serpentine,
              strength,
              halftoneCellSize,
              halftoneAngle,
              useOklab,
            },
            halftoneShape,
          )
        : null,
    [
      mode,
      videoSource,
      prepared,
      algorithmB,
      paletteRgb,
      serpentine,
      strength,
      halftoneCellSize,
      halftoneAngle,
      useOklab,
      halftoneShape,
    ],
  );

  const risoResult = useMemo(
    () =>
      mode === 'risograph' && videoSource === null
        ? runRisographSeparation(prepared, riso)
        : null,
    [mode, videoSource, prepared, riso],
  );

  const needsPhotoLayer = layers.some((l) => l.kind === 'photo');
  /** The unadjusted source on the dither's own pixel grid */
  const photoLayer = useMemo(
    () =>
      needsPhotoLayer
        ? preprocessBuffer(sourceBuffer, {
            pixelScale: preprocess.pixelScale,
            brightness: 0,
            contrast: 0,
            gamma: 1,
            grayscale: false,
          })
        : null,
    [needsPhotoLayer, sourceBuffer, preprocess.pixelScale],
  );

  /** Turns an engine's output into the finished picture: transparent ink first, then layers. */
  const finish = useCallback(
    (output: PixelBuffer, isRiso: boolean): PixelBuffer => {
      const { width, height } = output;
      const ink = isRiso || transparentInk === null ? undefined : paletteRgb[transparentInk];
      const own = ink ? knockOutColor(output, ink) : output;
      return compositeLayers(
        width,
        height,
        layers.flatMap((layer) => {
          const buffer =
            layer.kind === 'dither'
              ? own
              : layer.kind === 'photo'
                ? photoLayer
                : layer.kind === 'gradient'
                  ? gradientMapped
                  : createSolidBuffer(width, height, hexToRgb(layer.hex));
          return buffer ? [{ ...layer, buffer }] : [];
        }),
      );
    },
    [transparentInk, paletteRgb, layers, photoLayer, gradientMapped],
  );

  const finalA = useMemo(() => resultA && finish(resultA.buffer, false), [resultA, finish]);
  const finalB = useMemo(() => resultB && finish(resultB.buffer, false), [resultB, finish]);
  const finalRiso = useMemo(
    () => risoResult && finish(risoResult.buffer, true),
    [risoResult, finish],
  );

  const replacePalette = useCallback((hexes: string[], id = 'custom') => {
    setPaletteHexes(hexes);
    setPaletteId(id);
    // The old index would now point at an unrelated color.
    setTransparentInk(null);
  }, []);

  const openVideoFile = useCallback(
    (file: File) => {
      stopActiveVideo();
      setMediaNotice(null);
      const objectUrl = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.src = objectUrl;
      video.loop = isLooping;
      video.muted = true;
      video.playsInline = true;
      video.crossOrigin = 'anonymous';
      setMode((prev) => (prev === 'compare' ? 'single' : prev));
      setVideoSource({
        kind: 'video-file',
        name: file.name,
        element: video,
        objectUrl,
      });
      void video.play().catch(() => setIsPlaying(false));
    },
    [isLooping, stopActiveVideo],
  );

  const handleToggleWebcam = useCallback(async () => {
    if (videoSource?.kind === 'webcam') {
      stopActiveVideo();
      setMediaNotice(null);
      return;
    }
    stopActiveVideo();
    setMediaNotice(null);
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
      setMode((prev) => (prev === 'compare' ? 'single' : prev));
      setVideoSource({
        kind: 'webcam',
        name: 'Live Webcam',
        element: video,
        stream,
      });
      await video.play();
    } catch (err) {
      setMediaNotice(
        err instanceof Error ? err.message : 'Unable to access webcam',
      );
    }
  }, [stopActiveVideo, videoSource]);

  const handleFile = useCallback(
    async (file: File) => {
      setMediaNotice(null);
      if (file.type.startsWith('video/')) {
        openVideoFile(file);
        return;
      }
      if (file.name.toLowerCase().endsWith('.aco')) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const parsed = parseAcoPalette(bytes);
          if (parsed.length < 2) {
            setMediaNotice('ACO file contained fewer than 2 supported swatches');
            return;
          }
          replacePalette(parsed.slice(0, 8).map((s) => s.hex));
        } catch (err) {
          setMediaNotice(
            err instanceof Error ? err.message : 'Failed to parse .ACO swatches',
          );
        }
        return;
      }
      if (!file.type.startsWith('image/')) return;
      stopActiveVideo();
      const buffer = await loadImageFile(file);
      setCustomSource({ name: file.name, buffer });
    },
    [openVideoFile, replacePalette, stopActiveVideo],
  );

  // Support Ctrl+V pasting screenshots directly into the studio
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((i) =>
        i.type.startsWith('image/'),
      );
      const file = item?.getAsFile();
      if (file) void handleFile(file);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleFile]);

  const renderVideoFrame = useCallback<VideoFrameRenderer>(
    (video, displayCanvas) => {
      const dims = computeVideoTargetDimensions(
        video.videoWidth,
        video.videoHeight,
        720,
        preprocess.pixelScale,
      );
      const { width, height } = dims;
      if (displayCanvas.width !== width) displayCanvas.width = width;
      if (displayCanvas.height !== height) displayCanvas.height = height;
      const ctx = displayCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;

      const mirror = videoSource?.kind === 'webcam';
      const canUseGpu =
        webglAvailable &&
        sharpenAmount === 0 &&
        sCurve === 0 &&
        !gradientEnabled &&
        (mode === 'risograph' ||
          (supportsGpuAlgorithm(algorithmA) &&
            (algorithmA !== 'halftone' || halftoneShape === 'circle')));

      let backend: 'webgl2' | 'cpu' = 'cpu';

      if (canUseGpu) {
        try {
          if (!gpuPipelineRef.current) {
            const offscreen = gpuCanvasRef.current ?? document.createElement('canvas');
            gpuCanvasRef.current = offscreen;
            gpuPipelineRef.current = new WebGLDitherPipeline(offscreen);
          }
          const gpu = gpuPipelineRef.current;
          const ok =
            mode === 'risograph'
              ? gpu.renderRisograph(video, width, height, riso, preprocess)
              : gpu.renderDither(
                  video,
                  width,
                  height,
                  {
                    algorithm: algorithmA,
                    palette: paletteRgb,
                    serpentine,
                    strength,
                    halftoneCellSize,
                    halftoneAngle,
                    useOklab,
                  },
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
        const sampled = sampleVideoFrameToBuffer(video, scratch, width, height);
        if (!sampled) return null;
        const prep = preprocessBuffer(sampled, { ...preprocess, pixelScale: 1 });
        const enhanced =
          sharpenAmount === 0 && sCurve === 0
            ? prep
            : applyEnhancements(prep, { sharpenAmount, sCurve });
        const mapped = gradientEnabled ? applyGradientMap(enhanced, gradientStops) : enhanced;
        const outBuf =
          mode === 'risograph'
            ? runRisographSeparation(mapped, riso).buffer
            : runDitherWithShape(
                mapped,
                {
                  algorithm: algorithmA,
                  palette: paletteRgb,
                  serpentine,
                  strength,
                  halftoneCellSize,
                  halftoneAngle,
                  useOklab,
                },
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

      // Live GIF burst capture directly from rendered frame
      const capture = gifCaptureRef.current;
      if (capture.active) {
        const now = performance.now();
        if (now - capture.lastCaptureMs >= GIF_CAPTURE_INTERVAL_MS) {
          capture.lastCaptureMs = now;
          const frameImg = ctx.getImageData(0, 0, width, height);
          capture.frames.push({
            buffer: {
              width,
              height,
              data: new Uint8ClampedArray(frameImg.data),
            },
            delayMs: GIF_CAPTURE_INTERVAL_MS,
          });
          const count = capture.frames.length;
          setGifProgress(count);
          if (count >= GIF_CAPTURE_FRAMES) {
            capture.active = false;
            const recorded = capture.frames;
            capture.frames = [];
            setGifProgress(null);
            try {
              const maxColors = mode === 'risograph' ? 32 : Math.max(2, paletteRgb.length);
              const bytes = encodeRgbaGif(recorded, maxColors);
              triggerDownload(
                new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' }),
                `dither-${mode === 'risograph' ? 'riso' : algorithmA}.gif`,
              );
            } catch (err) {
              setMediaNotice(
                err instanceof Error ? err.message : 'GIF export failed',
              );
            }
          }
        }
      }

      return { backend, width, height };
    },
    [
      algorithmA,
      gradientEnabled,
      gradientStops,
      halftoneAngle,
      halftoneCellSize,
      halftoneShape,
      mode,
      paletteRgb,
      preprocess,
      riso,
      sCurve,
      serpentine,
      sharpenAmount,
      strength,
      useOklab,
      videoSource?.kind,
      webglAvailable,
    ],
  );

  const selectPresetPalette = (id: string) => {
    const found = BUILTIN_PALETTES.find((p) => p.id === id);
    if (found) replacePalette([...found.colors], id);
  };

  const updateRisoLayer = (
    layerId: string,
    patch: Partial<RisoInkLayer>,
  ) => {
    setRiso((prev) => ({
      ...prev,
      layers: prev.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l)),
    }));
  };

  const handleExportPng = () => {
    if (videoSource && videoCanvasRef.current) {
      const c = videoCanvasRef.current;
      const ctx = c.getContext('2d');
      if (!ctx || c.width === 0 || c.height === 0) return;
      const img = ctx.getImageData(0, 0, c.width, c.height);
      const frame = { width: c.width, height: c.height, data: img.data };
      const ink =
        mode === 'risograph' || transparentInk === null ? undefined : paletteRgb[transparentInk];
      exportBufferToPng(
        ink ? knockOutColor(frame, ink) : frame,
        Math.max(1, preprocess.pixelScale),
        `dither-${mode === 'risograph' ? 'riso' : algorithmA}-frame.png`,
      );
      return;
    }
    const target = mode === 'risograph' ? finalRiso : finalA;
    if (!target) return;
    exportBufferToPng(
      target,
      Math.max(1, preprocess.pixelScale),
      `dither-${mode === 'risograph' ? 'riso' : algorithmA}.png`,
    );
  };

  const handleAutoExtractPalette = () => {
    const extracted = extractOklabPalette(prepared, paletteHexes.length);
    const unique = Array.from(new Set(extracted));
    if (unique.length === 1) {
      const only = unique[0]!;
      const contrast =
        relativeLuminance(hexToRgb(only)) > 0.5 ? '#111111' : '#f4f2eb';
      const pair = [only, contrast].sort(
        (a, b) => relativeLuminance(hexToRgb(a)) - relativeLuminance(hexToRgb(b)),
      );
      replacePalette(pair);
    } else if (unique.length >= 2) {
      replacePalette(unique);
    }
  };

  const handleExportAco = () => {
    const bytes = exportPaletteToAco(paletteRgb, paletteHexes);
    triggerDownload(
      new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' }),
      `dither-palette-${paletteId}.aco`,
    );
  };

  const handleExportPsd = () => {
    if (mode === 'risograph') {
      const bytes = exportRisographToPsd(prepared, riso);
      triggerDownload(
        new Blob([bytes.buffer as ArrayBuffer], { type: 'image/vnd.adobe.photoshop' }),
        'dither-risograph-layers.psd',
      );
      return;
    }
    if (!resultA) return;
    const bytes = exportDitherToPsd(resultA, toned, { splitInkLayers: true });
    triggerDownload(
      new Blob([bytes.buffer as ArrayBuffer], { type: 'image/vnd.adobe.photoshop' }),
      `dither-${algorithmA}.psd`,
    );
  };

  const handleExportSvg = () => {
    const scale = Math.max(1, preprocess.pixelScale);
    if (mode === 'risograph') {
      const { combinedSvg } = exportRisographPlatesToSvg(prepared, riso, {
        scale,
      });
      triggerDownload(
        new Blob([combinedSvg], { type: 'image/svg+xml;charset=utf-8' }),
        'dither-riso-combined.svg',
      );
      return;
    }
    if (!resultA) return;
    if (algorithmA === 'voronoi-stipple') {
      const stipples =
        resultA.stipples ?? computeVoronoiStipples(prepared, { strength });
      const { ink, paper } = selectStippleInkAndPaper(paletteRgb);
      const svg = exportStipplesToSvg(
        stipples,
        rgbToHex(paletteRgb[ink]!),
        rgbToHex(paletteRgb[paper]!),
        scale,
      );
      triggerDownload(
        new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
        'dither-voronoi-stipple.svg',
      );
      return;
    }
    const svg = exportDitherToSvg(resultA, scale);
    triggerDownload(
      new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
      `dither-${algorithmA}.svg`,
    );
  };

  const handleExportTspSvg = () => {
    if (!resultA) return;
    const stipples =
      resultA.stipples ?? computeVoronoiStipples(prepared, { strength });
    const tour = solveStippleTsp(stipples);
    const { ink, paper } = selectStippleInkAndPaper(paletteRgb);
    const svg = exportTspToSvg(
      tour,
      rgbToHex(paletteRgb[ink]!),
      rgbToHex(paletteRgb[paper]!),
      { scale: Math.max(1, preprocess.pixelScale), strokeWidth: 0.9 },
    );
    triggerDownload(
      new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
      'dither-tsp-single-line.svg',
    );
  };

  const handleExportRisoPlates = () => {
    if (isExportingPlatesRef.current) return;
    isExportingPlatesRef.current = true;
    const { plates } = exportRisographPlatesToSvg(prepared, riso, {
      scale: Math.max(1, preprocess.pixelScale),
    });
    plates.forEach((plate, idx) => {
      const safeName = plate.id.replace(/[^a-zA-Z0-9_-]/g, '-') || `plate-${idx + 1}`;
      setTimeout(() => {
        triggerDownload(
          new Blob([plate.svg], { type: 'image/svg+xml;charset=utf-8' }),
          `dither-riso-plate-${safeName}.svg`,
        );
        if (idx === plates.length - 1) {
          isExportingPlatesRef.current = false;
        }
      }, idx * 120);
    });
    if (plates.length === 0) {
      isExportingPlatesRef.current = false;
    }
  };

  const handleToggleWebMRecord = async () => {
    if (isRecordingWebM && recorderRef.current) {
      setIsRecordingWebM(false);
      try {
        const blob = await recorderRef.current.stop();
        triggerDownload(
          blob,
          `dither-${mode === 'risograph' ? 'riso' : algorithmA}.webm`,
        );
      } catch (err) {
        setMediaNotice(
          err instanceof Error ? err.message : 'WebM recording failed',
        );
      }
      return;
    }
    const canvas = videoCanvasRef.current;
    if (!canvas) return;
    setMediaNotice(null);
    try {
      const recorder = recorderRef.current ?? new CanvasVideoRecorder();
      recorderRef.current = recorder;
      recorder.start(canvas, { fps: 30, videoBitsPerSecond: 6_000_000 });
      setIsRecordingWebM(true);
    } catch (err) {
      setMediaNotice(
        err instanceof Error ? err.message : 'Unable to start WebM recording',
      );
    }
  };

  const handleCaptureGif = () => {
    if (!videoSource) return;
    if (gifCaptureRef.current.active) {
      gifCaptureRef.current.active = false;
      gifCaptureRef.current.frames = [];
      setGifProgress(null);
      return;
    }
    setMediaNotice(null);
    gifCaptureRef.current = { active: true, frames: [], lastCaptureMs: 0 };
    setGifProgress(0);
    if (!isPlaying) {
      void videoSource.element.play().catch(() => {});
    }
  };

  const activeDurationMs = videoSource
    ? videoMetrics?.frameTimeMs ?? 0
    : mode === 'risograph'
      ? risoResult?.durationMs ?? 0
      : resultA?.durationMs ?? 0;

  const activeWidth = videoSource ? videoMetrics?.width ?? 0 : prepared.width;
  const activeHeight = videoSource ? videoMetrics?.height ?? 0 : prepared.height;

  /** Every preview on screen shares one frame size, so pictures line up for comparison. */
  const frame = {
    width: prepared.width,
    height: prepared.height,
    zoom,
    panels: (mode === 'compare' ? 2 : 1) + (showOriginal ? 1 : 0),
  };

  return (
    <div className="studio-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-title">Halftone / Dither Studio</span>
          <span className="brand-tag">v0.2 · WebGL2 + Video + PSD + Vector SVG</span>
        </div>

        <div className="mode-tabs" role="tablist" aria-label="Studio Mode">
          {(['single', 'compare', 'risograph'] as StudioMode[]).map((m) => (
            <button
              key={m}
              type="button"
              className={`btn ${mode === m ? 'active' : ''}`}
              disabled={m === 'compare' && videoSource !== null}
              title={
                m === 'compare' && videoSource !== null
                  ? 'Compare mode is for still images'
                  : undefined
              }
              onClick={() => setMode(m)}
            >
              {m}
            </button>
          ))}
        </div>

        <div className="topbar-actions">
          <button type="button" className="btn" onClick={handleExportPng}>
            Export PNG
          </button>
          {videoSource ? (
            <>
              <button
                type="button"
                className={`btn ${gifProgress !== null ? 'active' : ''}`}
                title="Capture a 24-frame animated GIF loop from live video/webcam"
                onClick={handleCaptureGif}
              >
                {gifProgress !== null
                  ? `GIF ${gifProgress}/${GIF_CAPTURE_FRAMES}`
                  : 'Capture GIF'}
              </button>
              <button
                type="button"
                className={`btn ${isRecordingWebM ? 'danger' : 'primary'}`}
                disabled={!webmAvailable}
                title={
                  webmAvailable
                    ? 'Record live dithered canvas to WebM video'
                    : 'WebM recording is not supported in this browser'
                }
                onClick={() => void handleToggleWebMRecord()}
              >
                {isRecordingWebM ? 'Stop WebM' : 'Record WebM'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                title={
                  mode === 'risograph'
                    ? 'Export multi-layer Adobe Photoshop .PSD (Paper + Multiply ink plates)'
                    : 'Export layered Adobe Photoshop .PSD with per-ink layers'
                }
                onClick={handleExportPsd}
              >
                Export PSD
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={handleExportSvg}
                title={
                  mode === 'risograph'
                    ? 'Export combined multiply-blended Risograph SVG'
                    : algorithmA === 'voronoi-stipple'
                      ? 'Export crisp plotter-ready vector <circle> stipple SVG'
                      : 'Export run-length merged crisp vector SVG'
                }
              >
                Export SVG
              </button>
            </>
          )}
        </div>
      </header>

      <aside className="sidebar">
        <section className="section">
          <div className="section-header">
            <span>Source Media</span>
            <span>
              {videoSource
                ? videoSource.name
                : customSource
                  ? customSource.name
                  : sampleId}
            </span>
          </div>
          <div className="sample-grid">
            {SAMPLES.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`btn ${!videoSource && !customSource && sampleId === s.id ? 'active' : ''}`}
                onClick={() => {
                  stopActiveVideo();
                  setCustomSource(null);
                  setSampleId(s.id);
                }}
              >
                {s.name.split(' ')[0]}
              </button>
            ))}
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              style={{ flex: 1 }}
              onClick={() => fileInputRef.current?.click()}
            >
              Load Image / Video
            </button>
            <button
              type="button"
              className={`btn ${videoSource?.kind === 'webcam' ? 'danger' : ''}`}
              disabled={!webcamAvailable}
              title={
                webcamAvailable
                  ? 'Toggle live webcam dithering'
                  : 'Webcam is unavailable in this browser'
              }
              onClick={() => void handleToggleWebcam()}
            >
              {videoSource?.kind === 'webcam' ? 'Stop Cam' : 'Webcam'}
            </button>
          </div>
          {mediaNotice ? <p className="hint" style={{ color: 'var(--accent)' }}>{mediaNotice}</p> : null}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,video/*,.aco"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = '';
            }}
          />
        </section>

        {mode !== 'risograph' ? (
          <>
            <section className="section">
              <div className="section-header">
                <span>Algorithm</span>
                <span>{getAlgorithmMeta(algorithmA).family}</span>
              </div>

              <div className="control-row">
                <label className="control-label" htmlFor="algo-a">
                  <span>{mode === 'compare' ? 'Left (A)' : 'Engine'}</span>
                </label>
                <select
                  id="algo-a"
                  value={algorithmA}
                  onChange={(e) => setAlgorithmA(e.target.value as AlgorithmId)}
                >
                  {ALGORITHMS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <p className="hint">{getAlgorithmMeta(algorithmA).summary}</p>
              </div>

              {mode === 'compare' && !videoSource ? (
                <div className="control-row">
                  <label className="control-label" htmlFor="algo-b">
                    <span>Right (B)</span>
                  </label>
                  <select
                    id="algo-b"
                    value={algorithmB}
                    onChange={(e) =>
                      setAlgorithmB(e.target.value as AlgorithmId)
                    }
                  >
                    {ALGORITHMS.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div className="control-row">
                <div className="control-label">
                  <span>Dither Strength</span>
                  <span className="control-value">{strength.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1.8}
                  step={0.05}
                  value={strength}
                  onChange={(e) => setStrength(Number(e.target.value))}
                />
              </div>

              {(algorithmA === 'halftone' ||
                (mode === 'compare' && algorithmB === 'halftone')) && (
                <>
                  <div className="control-row">
                    <label className="control-label" htmlFor="halftone-shape">
                      <span>Spot Shape</span>
                    </label>
                    <select
                      id="halftone-shape"
                      value={halftoneShape}
                      onChange={(e) =>
                        setHalftoneShape(e.target.value as HalftoneSpotShape)
                      }
                    >
                      {HALFTONE_SHAPES.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="control-row">
                    <div className="control-label">
                      <span>Halftone Cell Size</span>
                      <span className="control-value">{halftoneCellSize}px</span>
                    </div>
                    <input
                      type="range"
                      min={2}
                      max={18}
                      step={1}
                      value={halftoneCellSize}
                      onChange={(e) =>
                        setHalftoneCellSize(Number(e.target.value))
                      }
                    />
                  </div>
                  <div className="control-row">
                    <div className="control-label">
                      <span>Screen Angle</span>
                      <span className="control-value">{halftoneAngle}°</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={90}
                      step={1}
                      value={halftoneAngle}
                      onChange={(e) => setHalftoneAngle(Number(e.target.value))}
                    />
                  </div>
                </>
              )}

              {algorithmA === 'voronoi-stipple' && !videoSource ? (
                <button
                  type="button"
                  className="btn"
                  title="Connect stipple dots into one continuous crossing-free TSP pen-plotter SVG path"
                  onClick={handleExportTspSvg}
                >
                  Export TSP Single-Line SVG
                </button>
              ) : null}

              {(!LUMINANCE_ONLY_ALGORITHMS.has(algorithmA) ||
                (mode === 'compare' &&
                  !videoSource &&
                  !LUMINANCE_ONLY_ALGORITHMS.has(algorithmB))) && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={useOklab}
                    onChange={(e) => setUseOklab(e.target.checked)}
                  />
                  <span>Perceptual OKLab matching</span>
                </label>
              )}

              {(SERPENTINE_ALGORITHMS.has(algorithmA) ||
                (mode === 'compare' &&
                  !videoSource &&
                  SERPENTINE_ALGORITHMS.has(algorithmB))) && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={serpentine}
                    onChange={(e) => setSerpentine(e.target.checked)}
                  />
                  <span>Serpentine scan (error diffusion)</span>
                </label>
              )}
            </section>

            <section className="section">
              <div className="section-header">
                <span>Palette</span>
                <span>{paletteHexes.length} inks</span>
              </div>
              <select
                value={paletteId}
                onChange={(e) => selectPresetPalette(e.target.value)}
              >
                {paletteId === 'custom' ? (
                  <option value="custom" disabled>
                    Custom / Extracted
                  </option>
                ) : null}
                {BUILTIN_PALETTES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <div className="ink-grid">
                {paletteHexes.map((hex, i) => (
                  <div className="ink-item" key={i}>
                    <ColorField
                      value={hex}
                      label={`Ink ${i + 1}`}
                      onChange={(next) => {
                        setPaletteHexes(paletteHexes.map((h, idx) => (idx === i ? next : h)));
                        setPaletteId('custom');
                      }}
                    />
                    {paletteHexes.length > 2 ? (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Remove ink ${i + 1}`}
                        title="Remove ink"
                        onClick={() => {
                          setPaletteHexes(paletteHexes.filter((_, idx) => idx !== i));
                          setPaletteId('custom');
                          setTransparentInk((ink) =>
                            ink === null || ink === i ? null : ink > i ? ink - 1 : ink,
                          );
                        }}
                      >
                        ×
                      </button>
                    ) : null}
                  </div>
                ))}
                {paletteHexes.length < 8 ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setPaletteHexes([...paletteHexes, '#ff48b0']);
                      setPaletteId('custom');
                    }}
                  >
                    + Ink
                  </button>
                ) : null}
              </div>

              <div className="control-row">
                <div className="control-label">
                  <span>Transparent Ink</span>
                  <span className="control-value">
                    {transparentInk === null ? 'None' : paletteHexes[transparentInk]}
                  </span>
                </div>
                <div className="knockout-row">
                  <button
                    type="button"
                    className={`knockout-chip ${transparentInk === null ? 'active' : ''}`}
                    aria-label="Keep every ink"
                    aria-pressed={transparentInk === null}
                    title="Keep every ink"
                    onClick={() => setTransparentInk(null)}
                  >
                    –
                  </button>
                  {paletteHexes.map((hex, i) => (
                    <button
                      key={i}
                      type="button"
                      className={`knockout-chip ${transparentInk === i ? 'active' : ''}`}
                      style={{ background: transparentInk === i ? undefined : hex }}
                      aria-label={`Make ink ${i + 1} (${hex}) transparent`}
                      aria-pressed={transparentInk === i}
                      title={`Make ${hex} transparent`}
                      onClick={() => setTransparentInk(i)}
                    />
                  ))}
                </div>
                <p className="hint">
                  {videoSource
                    ? 'Applies to exported PNG frames.'
                    : 'Applies to the preview and PNG exports.'}
                </p>
              </div>

              <button
                type="button"
                className="btn"
                disabled={videoSource !== null}
                title="Extract perceptual OKLab k-means++ palette from the current image"
                onClick={handleAutoExtractPalette}
              >
                Auto Extract (OKLab)
              </button>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn"
                  style={{ flex: 1 }}
                  title="Import Adobe Photoshop .ACO color swatch palette"
                  onClick={() => acoInputRef.current?.click()}
                >
                  Import .ACO
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ flex: 1 }}
                  title="Export current palette as Adobe Photoshop .ACO swatches"
                  onClick={handleExportAco}
                >
                  Export .ACO
                </button>
              </div>
              <input
                ref={acoInputRef}
                type="file"
                accept=".aco"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFile(f);
                  e.target.value = '';
                }}
              />
            </section>
          </>
        ) : (
          <section className="section">
            <div className="section-header">
              <span>Risograph Plates</span>
              <span>{riso.layers.length} inks</span>
            </div>

            <div className="riso-layer-card riso-layer-head">
              <ColorField
                value={riso.paperHex}
                label="Paper stock color"
                onChange={(paperHex) => setRiso((prev) => ({ ...prev, paperHex }))}
              />
              <strong>Paper Stock</strong>
            </div>

            {riso.layers.map((layer) => (
              <div className="riso-layer-card" key={layer.id}>
                <div className="riso-layer-head">
                  <ColorField
                    value={layer.hex}
                    label={`${layer.name} color`}
                    onChange={(hex) => updateRisoLayer(layer.id, { hex })}
                  />
                  <strong>{layer.name}</strong>
                </div>
                <div className="riso-mini-grid">
                  <label className="control-row">
                    <span className="control-value">Angle {layer.angle}°</span>
                    <input
                      type="range"
                      min={0}
                      max={90}
                      value={layer.angle}
                      onChange={(e) =>
                        updateRisoLayer(layer.id, {
                          angle: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="control-row">
                    <span className="control-value">Cell {layer.cellSize}px</span>
                    <input
                      type="range"
                      min={3}
                      max={14}
                      value={layer.cellSize}
                      onChange={(e) =>
                        updateRisoLayer(layer.id, {
                          cellSize: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="control-row">
                    <span className="control-value">Offset X {layer.offsetX}</span>
                    <input
                      type="range"
                      min={-6}
                      max={6}
                      value={layer.offsetX}
                      onChange={(e) =>
                        updateRisoLayer(layer.id, {
                          offsetX: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="control-row">
                    <span className="control-value">Gain {layer.gain.toFixed(2)}</span>
                    <input
                      type="range"
                      min={0.3}
                      max={1.8}
                      step={0.05}
                      value={layer.gain}
                      onChange={(e) =>
                        updateRisoLayer(layer.id, {
                          gain: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                </div>
              </div>
            ))}

            {!videoSource ? (
              <button
                type="button"
                className="btn"
                title="Download individual per-ink halftone SVG plates with print marks"
                onClick={handleExportRisoPlates}
              >
                Export Plates
              </button>
            ) : null}
          </section>
        )}

        <section className="section">
          <div className="section-header">
            <span>Gradient Map</span>
            <span>{gradientStops.length} stops</span>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={gradientEnabled}
              onChange={(e) => setGradientEnabled(e.target.checked)}
            />
            <span>Recolor tones before dithering</span>
          </label>
          {needsGradient ? (
            <GradientEditor
              stops={gradientStops}
              onChange={setGradientStops}
              onUseAsPalette={mode === 'risograph' ? undefined : (hexes) => replacePalette(hexes)}
            />
          ) : null}
        </section>

        <section className="section">
          <div className="section-header">
            <span>Layers</span>
            <span>{layers.length}</span>
          </div>
          {videoSource ? (
            <p className="hint">Layers work on still images. Your stack is kept for later.</p>
          ) : (
            <>
              <LayersPanel
                layers={layers}
                onChange={setLayers}
                outputName={mode === 'risograph' ? 'Risograph' : 'Dither'}
              />
              <p className="hint">
                PNG exports include layers. SVG and PSD contain only the{' '}
                {mode === 'risograph' ? 'risograph' : 'dither'}.
              </p>
            </>
          )}
        </section>

        <section className="section">
          <div className="section-header">
            <span>Pre-Process</span>
            <span>
              {activeWidth}×{activeHeight}
            </span>
          </div>

          <div className="control-row">
            <div className="control-label">
              <span>Pixel Scale</span>
              <span className="control-value">{preprocess.pixelScale}×</span>
            </div>
            <input
              type="range"
              min={1}
              max={6}
              step={1}
              value={preprocess.pixelScale}
              onChange={(e) =>
                setPreprocess((p) => ({
                  ...p,
                  pixelScale: Number(e.target.value),
                }))
              }
            />
          </div>

          <div className="control-row">
            <div className="control-label">
              <span>Contrast</span>
              <span className="control-value">{preprocess.contrast}</span>
            </div>
            <input
              type="range"
              min={-80}
              max={100}
              step={2}
              value={preprocess.contrast}
              onChange={(e) =>
                setPreprocess((p) => ({
                  ...p,
                  contrast: Number(e.target.value),
                }))
              }
            />
          </div>

          <div className="control-row">
            <div className="control-label">
              <span>Brightness</span>
              <span className="control-value">{preprocess.brightness}</span>
            </div>
            <input
              type="range"
              min={-80}
              max={80}
              step={2}
              value={preprocess.brightness}
              onChange={(e) =>
                setPreprocess((p) => ({
                  ...p,
                  brightness: Number(e.target.value),
                }))
              }
            />
          </div>

          <div className="control-row">
            <div className="control-label">
              <span>Gamma</span>
              <span className="control-value">{preprocess.gamma.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.4}
              max={2.4}
              step={0.05}
              value={preprocess.gamma}
              onChange={(e) =>
                setPreprocess((p) => ({ ...p, gamma: Number(e.target.value) }))
              }
            />
          </div>

          <div className="control-row">
            <div className="control-label">
              <span>Edge Sharpen</span>
              <span className="control-value">{sharpenAmount.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={sharpenAmount}
              onChange={(e) => setSharpenAmount(Number(e.target.value))}
            />
          </div>

          <div className="control-row">
            <div className="control-label">
              <span>S-Curve Tone</span>
              <span className="control-value">{sCurve.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={sCurve}
              onChange={(e) => setSCurve(Number(e.target.value))}
            />
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={preprocess.grayscale}
              onChange={(e) =>
                setPreprocess((p) => ({ ...p, grayscale: e.target.checked }))
              }
            />
            <span>Pre-convert to monochrome</span>
          </label>
        </section>
      </aside>

      <main
        className={`viewport-area ${isDragging ? 'dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void handleFile(f);
        }}
      >
        <div className="viewport-toolbar">
          <span>
            {activeWidth}×{activeHeight} px · {activeDurationMs.toFixed(1)} ms
            {videoSource && videoMetrics
              ? ` · ${videoMetrics.backend.toUpperCase()} · ${Math.round(videoMetrics.fps)} FPS`
              : ''}
          </span>

          {!videoSource && mode !== 'compare' ? (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>Before/After Wipe</span>
              <input
                type="range"
                style={{ width: 120 }}
                min={0}
                max={100}
                value={wipePercent}
                onChange={(e) => setWipePercent(Number(e.target.value))}
              />
            </label>
          ) : null}

          <div style={{ display: 'flex', gap: 4 }}>
            {!videoSource ? (
              <button
                type="button"
                className={`btn ${showOriginal ? 'active' : ''}`}
                aria-pressed={showOriginal}
                title="Show the untouched source next to the preview"
                style={{ marginRight: 8 }}
                onClick={() => setShowOriginal(!showOriginal)}
              >
                Original
              </button>
            ) : null}
            {(['fit', 1, 2, 3] as const).map((z) => (
              <button
                key={String(z)}
                type="button"
                className={`btn ${zoom === z ? 'active' : ''}`}
                onClick={() => setZoom(z)}
              >
                {z === 'fit' ? 'Fit' : `${z}×`}
              </button>
            ))}
          </div>
        </div>

        <div className="canvas-stage">
          {videoSource ? (
            <VideoViewport
              videoElement={videoSource.element}
              kind={videoSource.kind}
              zoom={zoom}
              isPlaying={isPlaying}
              onTogglePlay={() => {
                if (videoSource.element.paused) {
                  void videoSource.element.play().catch(() => {});
                } else {
                  videoSource.element.pause();
                }
              }}
              currentTime={videoTime}
              duration={videoDuration}
              onSeek={(t) => {
                videoSource.element.currentTime = t;
                setVideoTime(t);
              }}
              isLooping={isLooping}
              onToggleLoop={() => {
                const next = !isLooping;
                videoSource.element.loop = next;
                setIsLooping(next);
              }}
              renderFrame={renderVideoFrame}
              canvasRef={videoCanvasRef}
              onMetrics={setVideoMetrics}
              label={
                mode === 'risograph'
                  ? `Risograph (${riso.layers.length} plates)`
                  : getAlgorithmMeta(algorithmA).name
              }
            />
          ) : null}

          {!videoSource ? (
            <div className="preview-row">
              {showOriginal ? (
                <PixelCanvas
                  buffer={sourceBuffer}
                  frame={frame}
                  label={`Original · ${sourceBuffer.width}×${sourceBuffer.height}`}
                  smooth
                />
              ) : null}

              {mode === 'single' && resultA && finalA ? (
                <WipeCanvas
                  original={toned}
                  processed={finalA}
                  wipePercent={wipePercent}
                  frame={frame}
                  label={`${getAlgorithmMeta(algorithmA).name} · ${resultA.durationMs.toFixed(1)}ms`}
                />
              ) : null}

              {mode === 'compare' && resultA && resultB && finalA && finalB ? (
                <>
                  <PixelCanvas
                    buffer={finalA}
                    frame={frame}
                    label={`A · ${getAlgorithmMeta(algorithmA).name} (${resultA.durationMs.toFixed(1)}ms)`}
                  />
                  <PixelCanvas
                    buffer={finalB}
                    frame={frame}
                    label={`B · ${getAlgorithmMeta(algorithmB).name} (${resultB.durationMs.toFixed(1)}ms)`}
                  />
                </>
              ) : null}

              {mode === 'risograph' && risoResult && finalRiso ? (
                <WipeCanvas
                  original={toned}
                  processed={finalRiso}
                  wipePercent={wipePercent}
                  frame={frame}
                  label={`Risograph (${riso.layers.length} plates) · ${risoResult.durationMs.toFixed(1)}ms`}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
