import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ALGORITHMS, getAlgorithmMeta, supportsInkMixing } from './core/algorithms';
import {
  HALFTONE_SHAPES,
  type HalftoneSpotShape,
} from './core/algorithms/halftoneShapes';
import { runDitherWithShape } from './core/algorithms/shapedDither';
import {
  computeVoronoiStipples,
  exportStipplesToSvg,
  selectStippleInkAndPaper,
} from './core/algorithms/stipple';
import { exportTspToSvg, solveStippleTsp } from './core/algorithms/tspLine';
import { applyColorBlocks, DEFAULT_BLOCKS, type BlockSettings } from './core/blocks';
import {
  BUILTIN_PALETTES,
  hexToRgb,
  MAX_INKS,
  MIN_INKS,
  relativeLuminance,
  rgbToHex,
} from './core/color';
import { applyEnhancements, MAX_RADIUS, MIN_RADIUS } from './core/enhance';
import {
  exportBufferToPng,
  exportDitherToSvg,
  triggerDownload,
} from './core/exporters';
import { GLOW_SCALE, lightestInk } from './core/glow';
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
import { DEFAULT_LAYERS, type StudioLayer } from './core/layers';
import { GIF_FRAME_MS, gifFrameSize, planGifLoop, type GifLoopPlan } from './core/media/gifCapture';
import {
  DEFAULT_MOTION_LIGHT,
  leadIn,
  MotionLight,
  type MotionLightSettings,
} from './core/media/motionLight';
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
import type { LookSettings } from './core/looks';
import {
  addPalette,
  editPalette,
  pickDistinctColors,
  removeCurrentPalette,
  renameCurrentPalette,
  selectPalette,
  suggestInk,
  uniqueColors,
  type PaletteBook,
} from './core/palettes';
import { addPattern } from './core/patterns';
import { preprocessBuffer } from './core/preprocess';
import { extractOklabPalette } from './core/quantize';
import { DEFAULT_RISO_CONFIG, runRisographSeparation } from './core/risograph';
import { LOOP_FRAME_COUNT, supportsMotion, type LoopMotion } from './core/loop';
import { exportRisographPlatesToSvg } from './core/risographExport';
import { generateSample, SAMPLES, type SampleId } from './core/samples';
import { DEFAULT_WORDS } from './core/lettering';
import { DEFAULT_LATTICE, resolvePaper } from './core/stencil';
import { knockOutColor } from './core/transparency';
import type {
  AlgorithmId,
  DitherOptions,
  PixelBuffer,
  PreprocessOptions,
  RisoConfig,
  RisoInkLayer,
} from './core/types';
import {
  CanvasVideoRecorder,
  isWebMRecordingSupported,
} from './core/videoExport';
import { encodeLoopGifAsync, type LoopGifRequest } from './core/worker/loopGif';
import { LoopCanvas, PixelCanvas, WipeCanvas } from './ui/CanvasViewport';
import { BlocksPanel } from './ui/BlocksPanel';
import { ColorField } from './ui/ColorField';
import { GradientEditor } from './ui/GradientEditor';
import { LayersPanel } from './ui/LayersPanel';
import { LooksPanel } from './ui/LooksPanel';
import { MotionPanel } from './ui/MotionPanel';
import { PatternEditor } from './ui/PatternEditor';
import { RenameField } from './ui/RenameField';
import { buildStencilMask, paperCutout, STENCIL_FONTS, type StencilSettings } from './ui/stencilMask';
import { StencilPanel } from './ui/StencilPanel';
import { usePaletteBook } from './ui/usePaletteBook';
import { usePatternBook } from './ui/usePatternBook';
import { useLoopRender, type LoopInput } from './ui/useLoopRender';
import {
  useFinishedPicture,
  useStillRender,
  type StillInput,
  type StillRender,
} from './ui/useStillRender';
import { drawGlow } from './ui/drawGlow';
import { SliderRow } from './ui/SliderRow';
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

const DEFAULT_STENCIL: StencilSettings = {
  shape: null,
  font: STENCIL_FONTS[0],
  words: DEFAULT_WORDS,
  lattice: DEFAULT_LATTICE,
  invert: false,
  paper: null,
};

/** Length of a GIF from a source that never ends, such as a webcam */
const GIF_BURST_FRAMES = 24;
/** Glow makes thousands of in-between colors. More of them doubles the file for no visible gain. */
const GLOW_GIF_COLORS = 64;

/** One GIF being captured */
interface GifCapture {
  frames: PixelBuffer[];
  lastCaptureMs: number;
  /** Steps through one full turn of a video. Null takes a burst from a live source instead. */
  loop: (GifLoopPlan & { resumeAt: number; wasPlaying: boolean }) | null;
}

/** Screen refreshes to wait after a jump during playback, instead of flashing an unlit frame */
const MAX_UNLIT_REFRESHES = 6;

/** Puts a video back to where it was before a GIF was captured from it. */
function resumeAfterGif(video: HTMLVideoElement, { loop }: GifCapture) {
  if (!loop) return;
  video.currentTime = loop.resumeAt;
  if (loop.wasPlaying) void video.play().catch(() => {});
}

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

/** Exports made from the rendered preview, which must be up to date first */
type PreviewExport = 'png' | 'svg' | 'psd' | 'tsp';

function describeRender({ input, durationMs }: StillRender): string {
  const name =
    input.kind === 'risograph'
      ? `Risograph (${input.config.layers.length} plates)`
      : getAlgorithmMeta(input.options.algorithm).name;
  return `${name} · ${durationMs.toFixed(1)}ms`;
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
  const [gifProgress, setGifProgress] = useState<{ done: number; total: number } | null>(null);
  const [isSavingGif, setIsSavingGif] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const [preprocess, setPreprocess] = useState<PreprocessOptions>({
    pixelScale: 2,
    brightness: 0,
    contrast: 8,
    gamma: 1.0,
    grayscale: false,
  });
  const [sharpenAmount, setSharpenAmount] = useState(0);
  const [sharpenRadius, setSharpenRadius] = useState(MIN_RADIUS);
  const [sCurve, setSCurve] = useState(0);
  const [blocksEnabled, setBlocksEnabled] = useState(false);
  const [blocks, setBlocks] = useState<BlockSettings>(DEFAULT_BLOCKS);
  const [gradientStops, setGradientStops] = useState<GradientStop[]>(DEFAULT_GRADIENT_STOPS);
  const [gradientEnabled, setGradientEnabled] = useState(false);

  const [algorithmA, setAlgorithmA] = useState<AlgorithmId>('atkinson');
  const [algorithmB, setAlgorithmB] = useState<AlgorithmId>('blue-noise');
  const { book: paletteBook, setBook: setPaletteBook, isSaved: palettesSaved } = usePaletteBook();
  const { id: paletteId, colors: paletteHexes } = paletteBook.current;
  const [paletteNotice, setPaletteNotice] = useState<string | null>(null);
  const [isRenamingPalette, setIsRenamingPalette] = useState(false);
  const [extractCount, setExtractCount] = useState(4);
  /** The palettes as they were before a deletion, until something else changes them */
  const [deletedFrom, setDeletedFrom] = useState<PaletteBook | null>(null);
  /** Palette index left out of the picture, or null to keep every ink */
  const [transparentInk, setTransparentInk] = useState<number | null>(null);
  const [layers, setLayers] = useState<StudioLayer[]>(DEFAULT_LAYERS);
  const [stencil, setStencil] = useState<StencilSettings>(DEFAULT_STENCIL);
  const [serpentine, setSerpentine] = useState(true);
  const [useOklab, setUseOklab] = useState(true);
  const [mixInks, setMixInks] = useState(false);
  const [strength, setStrength] = useState(1.0);
  const [halftoneCellSize, setHalftoneCellSize] = useState(6);
  const [halftoneAngle, setHalftoneAngle] = useState(30);
  const [halftoneShape, setHalftoneShape] = useState<HalftoneSpotShape>('circle');

  const patterns = usePatternBook();
  const pattern = patterns.grid;

  const [riso, setRiso] = useState<RisoConfig>(DEFAULT_RISO_CONFIG);
  /** Light spilling from the lightest ink, 0 (off) to 1 */
  const [glow, setGlow] = useState(0);
  /** Lights up what moves in a video */
  const [motionLight, setMotionLight] = useState<MotionLightSettings>(DEFAULT_MOTION_LIGHT);
  const [wipePercent, setWipePercent] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const acoInputRef = useRef<HTMLInputElement | null>(null);
  const videoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gpuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gpuPipelineRef = useRef<WebGLDitherPipeline | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  /** The dithered frame before its glow is added */
  const unlitCanvasRef = useRef<HTMLCanvasElement | null>(null);
  /** The stencil as last laid over a video frame, kept while its settings and size stay the same */
  const cutoutRef = useRef<{
    stencil: StencilSettings;
    paperHex: string;
    width: number;
    height: number;
    canvas: HTMLCanvasElement | null;
  } | null>(null);
  const recorderRef = useRef<CanvasVideoRecorder | null>(null);
  const webcamRequestIdRef = useRef(0);
  const isExportingPlatesRef = useRef(false);
  const gifCaptureRef = useRef<GifCapture | null>(null);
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
    };
  }, []);

  // Cleanup active video URL / webcam stream whenever videoSource changes or unmounts
  useEffect(() => {
    if (!videoSource) return;
    const { element, objectUrl, stream } = videoSource;

    const onTimeUpdate = () => {
      // The timeline should not twitch while the video is stepped behind the scenes.
      if (!leadInRef.current) setVideoTime(element.currentTime);
    };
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
    gifCaptureRef.current = null;
    motionLightRef.current.reset();
    leadInRef.current = null;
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

  const enhanced = useMemo(() => {
    const base = preprocessBuffer(sourceBuffer, preprocess);
    if (sharpenAmount === 0 && sCurve === 0) return base;
    return applyEnhancements(base, { sharpenAmount, sharpenRadius, sCurve });
  }, [sourceBuffer, preprocess, sharpenAmount, sharpenRadius, sCurve]);

  /** The adjusted picture before any gradient map: the wipe's "before" side */
  const toned = useMemo(
    () => (blocksEnabled ? applyColorBlocks(enhanced, blocks) : enhanced),
    [enhanced, blocksEnabled, blocks],
  );

  /** What the engines dither */
  const prepared = useMemo(
    () => (gradientEnabled ? applyGradientMap(toned, gradientStops) : toned),
    [gradientEnabled, toned, gradientStops],
  );

  const paletteRgb = useMemo(
    () => paletteHexes.map(hexToRgb),
    [paletteHexes],
  );

  const isStill = videoSource === null;
  const isRiso = mode === 'risograph';
  const ditherOptions = useMemo<Omit<DitherOptions, 'algorithm'>>(
    () => ({
      palette: paletteRgb,
      serpentine,
      strength,
      halftoneCellSize,
      halftoneAngle,
      useOklab,
      pattern,
      mixInks,
    }),
    [paletteRgb, serpentine, strength, halftoneCellSize, halftoneAngle, useOklab, pattern, mixInks],
  );
  const { width: gridWidth, height: gridHeight } = prepared;
  const stencilMask = useMemo(
    () => (isStill ? buildStencilMask(stencil, gridWidth, gridHeight) : null),
    [isStill, stencil, gridWidth, gridHeight],
  );
  /** Stippling has a paper of its own, the lightest ink, which its SVG exports rely on. */
  const paperFor = useCallback(
    (algorithm: AlgorithmId) =>
      resolvePaper(paletteRgb, algorithm === 'voronoi-stipple' ? null : stencil.paper),
    [paletteRgb, stencil.paper],
  );
  const { pixelScale } = preprocess;
  const stillBase = useMemo(
    () => ({ source: prepared, toned, original: sourceBuffer, pixelScale }),
    [prepared, toned, sourceBuffer, pixelScale],
  );

  const ditherInputA = useMemo<StillInput | null>(
    () =>
      isStill && !isRiso
        ? {
            ...stillBase,
            kind: 'dither',
            options: { ...ditherOptions, algorithm: algorithmA },
            halftoneShape,
            stencil: stencilMask && { mask: stencilMask, paper: paperFor(algorithmA) },
          }
        : null,
    [isStill, isRiso, stillBase, ditherOptions, algorithmA, halftoneShape, stencilMask, paperFor],
  );
  const risoInput = useMemo<StillInput | null>(
    () => (isStill && isRiso ? { ...stillBase, kind: 'risograph', config: riso } : null),
    [isStill, isRiso, stillBase, riso],
  );
  const inputB = useMemo<StillInput | null>(
    () =>
      isStill && mode === 'compare'
        ? {
            ...stillBase,
            kind: 'dither',
            options: { ...ditherOptions, algorithm: algorithmB },
            halftoneShape,
            stencil: stencilMask && { mask: stencilMask, paper: paperFor(algorithmB) },
          }
        : null,
    [isStill, mode, stillBase, ditherOptions, algorithmB, halftoneShape, stencilMask, paperFor],
  );

  /** The single, left (A) or Risograph preview: the one that exports are made from */
  const main = useStillRender(ditherInputA ?? risoInput);
  const second = useStillRender(inputB);
  const mainPicture = useFinishedPicture(main.shown, layers, gradientStops, transparentInk, glow);
  const secondPicture = useFinishedPicture(second.shown, layers, gradientStops, transparentInk, glow);
  const [motion, setMotion] = useState<LoopMotion | null>(null);
  const [loopSeconds, setLoopSeconds] = useState(2);
  const [isSavingLoop, setIsSavingLoop] = useState(false);
  const loopInput = useMemo<LoopInput | null>(
    () =>
      mode === 'single' &&
      motion &&
      supportsMotion(motion, algorithmA) &&
      ditherInputA?.kind === 'dither'
        ? { still: ditherInputA, motion, gradientStops, layers, transparentInk, glow }
        : null,
    [mode, motion, algorithmA, ditherInputA, gradientStops, layers, transparentInk, glow],
  );
  const loopRender = useLoopRender(loopInput);
  const [queuedExport, setQueuedExport] = useState<PreviewExport | null>(null);

  /** Switches to other colors. The palette in use stays in the menu. */
  const switchPalette = useCallback((change: (book: PaletteBook) => PaletteBook) => {
    setPaletteBook(change);
    setPaletteNotice(null);
    setDeletedFrom(null);
    // The old index would now point at an unrelated color.
    setTransparentInk(null);
    setStencil((s) => (s.paper === null ? s : { ...s, paper: null }));
  }, [setPaletteBook]);

  const lookSettings: LookSettings = {
    algorithm: algorithmA,
    strength,
    serpentine,
    useOklab,
    mixInks,
    pixelScale: preprocess.pixelScale,
    glow,
    inks: paletteHexes,
    gradient: gradientEnabled
      ? gradientStops.map(({ position, hex }) => ({ position, hex }))
      : null,
    pattern: algorithmA === 'pattern' ? pattern : null,
    halftone:
      algorithmA === 'halftone'
        ? { cellSize: halftoneCellSize, angle: halftoneAngle, shape: halftoneShape }
        : null,
  };

  const applyLook = (look: LookSettings, name: string) => {
    setAlgorithmA(look.algorithm);
    setStrength(look.strength);
    setSerpentine(look.serpentine);
    setUseOklab(look.useOklab);
    setMixInks(look.mixInks);
    setPreprocess((p) => ({ ...p, pixelScale: look.pixelScale }));
    setGlow(look.glow);
    switchPalette((book) => addPalette(book, name, look.inks));
    setGradientEnabled(look.gradient !== null);
    if (look.gradient) {
      setGradientStops(look.gradient.map((s, i) => ({ ...s, id: `look-${i + 1}` })));
    } else if (motion === 'gradient') {
      setMotion(null);
    }
    const { pattern: grid, halftone } = look;
    if (grid) patterns.change((book) => addPattern(book, name, grid));
    if (halftone) {
      setHalftoneCellSize(halftone.cellSize);
      setHalftoneAngle(halftone.angle);
      setHalftoneShape(halftone.shape);
    }
  };

  const editInks = (edit: (colors: string[]) => string[]) => {
    setPaletteBook((book) => editPalette(book, edit));
    setPaletteNotice(null);
    setDeletedFrom(null);
  };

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
          const found = uniqueColors(parseAcoPalette(bytes).map((swatch) => swatch.hex));
          if (found.length < MIN_INKS) {
            setPaletteNotice(`${file.name} has fewer than ${MIN_INKS} different usable colors.`);
            return;
          }
          const name = file.name.replace(/\.aco$/i, '') || 'Imported';
          switchPalette((book) => addPalette(book, name, pickDistinctColors(found, MAX_INKS)));
          if (found.length > MAX_INKS) {
            setPaletteNotice(
              `${file.name} has ${found.length} colors. Kept the ${MAX_INKS} most different ones.`,
            );
          }
        } catch (err) {
          setPaletteNotice(err instanceof Error ? err.message : 'Failed to parse .ACO swatches');
        }
        return;
      }
      if (!file.type.startsWith('image/')) return;
      stopActiveVideo();
      const buffer = await loadImageFile(file);
      setCustomSource({ name: file.name, buffer });
    },
    [openVideoFile, stopActiveVideo, switchPalette],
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

  const saveGif = useCallback(async (request: LoopGifRequest, name: string) => {
    setIsSavingGif(true);
    try {
      const bytes = await encodeLoopGifAsync(request);
      triggerDownload(new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' }), name);
    } catch (err) {
      setMediaNotice(err instanceof Error ? err.message : 'GIF export failed');
    } finally {
      setIsSavingGif(false);
    }
  }, []);

  const renderVideoFrame = useCallback<VideoFrameRenderer>(
    (video, shownCanvas) => {
      const isGlowing = glow > 0 && mode !== 'risograph';
      const displayCanvas = isGlowing
        ? (unlitCanvasRef.current ??= document.createElement('canvas'))
        : shownCanvas;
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
      const isMotionLit = motionLight.amount > 0;
      const canUseGpu =
        webglAvailable &&
        !isMotionLit &&
        sharpenAmount === 0 &&
        sCurve === 0 &&
        !gradientEnabled &&
        !blocksEnabled &&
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
                    mixInks,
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
            setVideoTime(at);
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
                  pattern,
                  mixInks,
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

      if (mode !== 'risograph' && stencil.shape) {
        const paperHex = rgbToHex(paletteRgb[paperFor(algorithmA)]!);
        let cutout = cutoutRef.current;
        if (
          cutout?.stencil !== stencil ||
          cutout.paperHex !== paperHex ||
          cutout.width !== width ||
          cutout.height !== height
        ) {
          const mask = buildStencilMask(stencil, width, height);
          const canvas = mask && paperCutout(mask, paperHex);
          cutout = { stencil, paperHex, width, height, canvas };
          cutoutRef.current = cutout;
        }
        // Laid over a mirrored webcam unmirrored, so words stay readable.
        if (cutout.canvas) ctx.drawImage(cutout.canvas, 0, 0);
      }

      if (isGlowing) {
        const scratch = (scratchCanvasRef.current ??= document.createElement('canvas'));
        drawGlow(displayCanvas, shownCanvas, scratch, lightestInk(paletteRgb), glow);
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
              `dither-${mode === 'risograph' ? 'riso' : algorithmA}.gif`,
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

      return { backend, width, height };
    },
    [
      algorithmA,
      blocks,
      blocksEnabled,
      glow,
      gradientEnabled,
      gradientStops,
      halftoneAngle,
      halftoneCellSize,
      halftoneShape,
      mixInks,
      mode,
      motionLight,
      paletteRgb,
      paperFor,
      pattern,
      preprocess,
      riso,
      sCurve,
      saveGif,
      serpentine,
      sharpenAmount,
      sharpenRadius,
      stencil,
      strength,
      useOklab,
      videoSource?.kind,
      webglAvailable,
    ],
  );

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
        // A glowing frame is already enlarged.
        glow > 0 && mode !== 'risograph'
          ? Math.max(1, Math.round(preprocess.pixelScale / GLOW_SCALE))
          : Math.max(1, preprocess.pixelScale),
        `dither-${mode === 'risograph' ? 'riso' : algorithmA}-frame.png`,
      );
      return;
    }
    if (!mainPicture) return;
    // A glowing picture is already enlarged.
    const enlarged = mainPicture.width / (main.shown?.buffer.width ?? mainPicture.width);
    exportBufferToPng(
      mainPicture,
      Math.max(1, Math.round(preprocess.pixelScale / enlarged)),
      `dither-${mode === 'risograph' ? 'riso' : algorithmA}.png`,
    );
  };

  const handleAutoExtractPalette = () => {
    const extracted = extractOklabPalette(prepared, extractCount);
    const unique = Array.from(new Set(extracted));
    if (unique.length === 1) {
      const only = unique[0]!;
      const contrast =
        relativeLuminance(hexToRgb(only)) > 0.5 ? '#111111' : '#f4f2eb';
      const pair = [only, contrast].sort(
        (a, b) => relativeLuminance(hexToRgb(a)) - relativeLuminance(hexToRgb(b)),
      );
      switchPalette((book) => addPalette(book, 'Extracted', pair));
    } else if (unique.length >= 2) {
      switchPalette((book) => addPalette(book, 'Extracted', unique));
    }
    if (unique.length < extractCount) {
      setPaletteNotice(
        `This image only has ${unique.length} distinct ${unique.length === 1 ? 'color' : 'colors'}.`,
      );
    }
  };

  const handleExportAco = () => {
    const bytes = exportPaletteToAco(paletteRgb, paletteHexes);
    triggerDownload(
      new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' }),
      // The name comes back on import. These characters are not allowed in file names.
      `${paletteBook.current.name.replace(/[\\/:*?"<>|]/g, '-')}.aco`,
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
    const result = main.shown?.dither;
    if (!result) return;
    const bytes = exportDitherToPsd(result, toned, { splitInkLayers: true });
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
    const result = main.shown?.dither;
    if (!result) return;
    if (algorithmA === 'voronoi-stipple') {
      const stipples =
        result.stipples ?? computeVoronoiStipples(prepared, { strength });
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
    const svg = exportDitherToSvg(result, scale);
    triggerDownload(
      new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
      `dither-${algorithmA}.svg`,
    );
  };

  const handleExportTspSvg = () => {
    const result = main.shown?.dither;
    if (!result) return;
    const stipples =
      result.stipples ?? computeVoronoiStipples(prepared, { strength });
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

  const runExport = (kind: PreviewExport) => {
    if (kind === 'png') handleExportPng();
    else if (kind === 'svg') handleExportSvg();
    else if (kind === 'psd') handleExportPsd();
    else handleExportTspSvg();
  };

  /** Exports now, or as soon as the preview has caught up with the settings. */
  const requestExport = (kind: PreviewExport) => {
    if (main.isCurrent) runExport(kind);
    else setQueuedExport(kind);
  };

  // Runs after every render, because the export has to see that render's picture and settings.
  useEffect(() => {
    if (!queuedExport) return;
    if (isStill && !main.isCurrent && !main.error) return;
    setQueuedExport(null);
    if (isStill && main.isCurrent) runExport(queuedExport);
  });

  const handleExportLoop = async () => {
    const { loop } = loopRender;
    if (!loop || !motion) return;
    setMediaNotice(null);
    setIsSavingLoop(true);
    try {
      const bytes = await encodeLoopGifAsync({
        frames: loop.frames,
        delayMs: (loopSeconds * 1000) / LOOP_FRAME_COUNT,
        // Glowing frames are already enlarged.
        scale: glow > 0 ? 1 : Math.max(1, pixelScale),
        maxColors: glow > 0 ? GLOW_GIF_COLORS : undefined,
      });
      triggerDownload(
        new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' }),
        `dither-${algorithmA}-${motion}.gif`,
      );
    } catch (err) {
      setMediaNotice(err instanceof Error ? err.message : 'GIF export failed');
    } finally {
      setIsSavingLoop(false);
    }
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
    const video = videoSource.element;
    const running = gifCaptureRef.current;
    if (running) {
      gifCaptureRef.current = null;
      setGifProgress(null);
      resumeAfterGif(video, running);
      return;
    }
    setMediaNotice(null);
    const plan = videoSource.kind === 'video-file' ? planGifLoop(video.duration) : null;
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

  const activeDurationMs = videoSource
    ? videoMetrics?.frameTimeMs ?? 0
    : main.shown?.durationMs ?? 0;

  const activeWidth = videoSource ? videoMetrics?.width ?? 0 : prepared.width;
  const activeHeight = videoSource ? videoMetrics?.height ?? 0 : prepared.height;

  /** Belongs to the render on screen, so both change together when the image does. */
  const original = main.shown?.input.original ?? sourceBuffer;
  const renderError = main.error ?? second.error;

  /** Every preview on screen shares one frame size, so pictures line up for comparison. */
  const frame = {
    width: main.shown?.buffer.width ?? prepared.width,
    height: main.shown?.buffer.height ?? prepared.height,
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
              onClick={() => {
                setQueuedExport(null);
                setMode(m);
              }}
            >
              {m}
            </button>
          ))}
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="btn"
            disabled={queuedExport !== null}
            onClick={() => requestExport('png')}
          >
            Export PNG
          </button>
          {videoSource ? (
            <>
              <button
                type="button"
                className={`btn ${gifProgress !== null ? 'active' : ''}`}
                title={
                  gifProgress
                    ? 'Stop and discard this GIF'
                    : videoSource.kind === 'video-file'
                      ? 'Save one full loop of the video as an animated GIF'
                      : `Save the next ${GIF_BURST_FRAMES} frames as an animated GIF`
                }
                disabled={isSavingGif || isRecordingWebM}
                onClick={handleCaptureGif}
              >
                {isSavingGif
                  ? 'Saving GIF'
                  : gifProgress
                    ? `GIF ${gifProgress.done}/${gifProgress.total}`
                    : 'Capture GIF'}
              </button>
              <button
                type="button"
                className={`btn ${isRecordingWebM ? 'danger' : 'primary'}`}
                disabled={!webmAvailable || gifProgress !== null}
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
                disabled={queuedExport !== null}
                onClick={() => requestExport('psd')}
              >
                Export PSD
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={queuedExport !== null}
                onClick={() => requestExport('svg')}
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
          {mode === 'risograph' && paletteNotice ? (
            <p className="hint" style={{ color: 'var(--accent)' }}>{paletteNotice}</p>
          ) : null}
          {renderError ? (
            <p className="hint" style={{ color: 'var(--accent)' }}>
              Could not render the preview: {renderError}
            </p>
          ) : null}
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
            <LooksPanel settings={lookSettings} onApply={applyLook} />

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

              {algorithmA === 'pattern' || (mode === 'compare' && algorithmB === 'pattern') ? (
                <PatternEditor patterns={patterns} />
              ) : null}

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
                  disabled={queuedExport !== null}
                  onClick={() => requestExport('tsp')}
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

              {(supportsInkMixing(algorithmA) ||
                (mode === 'compare' && !videoSource && supportsInkMixing(algorithmB))) && (
                <>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={mixInks}
                      onChange={(e) => setMixInks(e.target.checked)}
                    />
                    <span>Mix inks</span>
                  </label>
                  <p className="hint">
                    Plans a blend of inks for every color, for truer hues (Knoll dithering).
                  </p>
                </>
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
              <div className="palette-row">
                {isRenamingPalette ? (
                  <RenameField
                    name={paletteBook.current.name}
                    label="Palette name"
                    onDone={(name) => {
                      setIsRenamingPalette(false);
                      if (name === null) return;
                      setPaletteBook((book) => renameCurrentPalette(book, name));
                      setPaletteNotice(null);
                      setDeletedFrom(null);
                    }}
                  />
                ) : (
                  <select
                    value={paletteId}
                    aria-label="Palette"
                    onChange={(e) => {
                      const id = e.target.value;
                      switchPalette((book) => selectPalette(book, id));
                    }}
                  >
                    {paletteBook.custom.length > 0 ? (
                      <optgroup label="Yours">
                        {paletteBook.custom.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    <optgroup label="Presets">
                      {BUILTIN_PALETTES.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                )}
                {paletteBook.custom.includes(paletteBook.current) && !isRenamingPalette ? (
                  <>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Rename palette ${paletteBook.current.name}`}
                      title="Rename this palette"
                      onClick={() => setIsRenamingPalette(true)}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Delete palette ${paletteBook.current.name}`}
                      title="Delete this palette"
                      onClick={() => {
                        switchPalette(removeCurrentPalette);
                        setPaletteNotice(`Deleted ${paletteBook.current.name}.`);
                        setDeletedFrom(paletteBook);
                      }}
                    >
                      ×
                    </button>
                  </>
                ) : null}
              </div>
              {!palettesSaved ? (
                <p className="hint">
                  This browser is not saving your palettes. Export an .ACO to keep one.
                </p>
              ) : null}
              {paletteNotice ? (
                <p className="hint" role="status" style={{ color: 'var(--accent)' }}>
                  {paletteNotice}
                  {deletedFrom ? (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => switchPalette(() => deletedFrom)}
                      >
                        Undo
                      </button>
                    </>
                  ) : null}
                </p>
              ) : null}

              <div className="ink-grid">
                {paletteHexes.map((hex, i) => (
                  <div className="ink-item" key={i}>
                    <ColorField
                      value={hex}
                      label={`Ink ${i + 1}`}
                      onChange={(next) =>
                        editInks((colors) => colors.map((c, idx) => (idx === i ? next : c)))
                      }
                    />
                    {paletteHexes.length > MIN_INKS ? (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Remove ink ${i + 1}`}
                        title="Remove ink"
                        onClick={() => {
                          editInks((colors) => colors.filter((_, idx) => idx !== i));
                          setTransparentInk((ink) =>
                            ink === null || ink === i ? null : ink > i ? ink - 1 : ink,
                          );
                          setStencil((s) => {
                            const { paper } = s;
                            if (paper === null || paper < i) return s;
                            return { ...s, paper: paper === i ? null : paper - 1 };
                          });
                        }}
                      >
                        ×
                      </button>
                    ) : null}
                  </div>
                ))}
                {paletteHexes.length < MAX_INKS ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => editInks((colors) => [...colors, suggestInk(colors)])}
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

              <div className="btn-row">
                <button
                  type="button"
                  className="btn"
                  disabled={videoSource !== null}
                  title="Extract perceptual OKLab k-means++ palette from the current image"
                  onClick={handleAutoExtractPalette}
                >
                  Auto Extract (OKLab)
                </button>
                <select
                  className="extract-count"
                  value={extractCount}
                  disabled={videoSource !== null}
                  aria-label="Number of colors to extract"
                  title="Number of colors to extract"
                  onChange={(e) => setExtractCount(Number(e.target.value))}
                >
                  {Array.from({ length: MAX_INKS - MIN_INKS + 1 }, (_, i) => (
                    <option key={i} value={i + MIN_INKS}>
                      {i + MIN_INKS}
                    </option>
                  ))}
                </select>
              </div>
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

        {mode !== 'risograph' ? (
          <section className="section">
            <div className="section-header">
              <span>Stencil</span>
              <span>{stencil.shape ?? 'Off'}</span>
            </div>
            <StencilPanel settings={stencil} onChange={setStencil} palette={paletteHexes} />
          </section>
        ) : null}

        <section className="section">
          <div className="section-header">
            <span>Color Blocks</span>
            <span>{blocksEnabled ? `${blocks.size}px` : 'Off'}</span>
          </div>
          <BlocksPanel
            enabled={blocksEnabled}
            onToggle={setBlocksEnabled}
            settings={blocks}
            onChange={setBlocks}
          />
        </section>

        <section className="section">
          <div className="section-header">
            <span>Gradient Map</span>
            <span>{gradientStops.length} stops</span>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={gradientEnabled}
              onChange={(e) => {
                setGradientEnabled(e.target.checked);
                if (!e.target.checked && motion === 'gradient') setMotion(null);
              }}
            />
            <span>Recolor tones before dithering</span>
          </label>
          {gradientEnabled || layers.some((l) => l.kind === 'gradient') ? (
            <GradientEditor
              stops={gradientStops}
              onChange={setGradientStops}
              inks={mode === 'risograph' ? undefined : paletteHexes}
              onUseAsPalette={
                mode === 'risograph'
                  ? undefined
                  : (hexes) => switchPalette((book) => addPalette(book, 'From gradient', hexes))
              }
            />
          ) : null}
        </section>

        {mode !== 'risograph' ? (
          <section className="section">
            <div className="section-header">
              <span>Glow</span>
              <span>{glow > 0 ? 'On' : 'Off'}</span>
            </div>
            <SliderRow
              label="Light from Lightest Ink"
              display={`${Math.round(glow * 100)}%`}
              value={glow}
              min={0}
              max={1}
              step={0.05}
              onChange={setGlow}
            />
            {isStill && glow > 0 ? (
              <p className="hint">PNG and GIF exports include the glow. SVG and PSD do not.</p>
            ) : null}
          </section>
        ) : null}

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

        {videoSource ? (
          <section className="section">
            <div className="section-header">
              <span>Motion Light</span>
              <span>{motionLight.amount > 0 ? 'On' : 'Off'}</span>
            </div>
            <SliderRow
              label="Light from Movement"
              display={motionLight.amount > 0 ? `${motionLight.amount}×` : 'Off'}
              value={motionLight.amount}
              min={0}
              max={20}
              step={1}
              onChange={(amount) => setMotionLight((m) => ({ ...m, amount }))}
            />
            {motionLight.amount > 0 ? (
              <>
                <SliderRow
                  label="Trail"
                  display={`${motionLight.trail.toFixed(2)}s`}
                  value={motionLight.trail}
                  min={0.05}
                  max={1.5}
                  step={0.05}
                  onChange={(trail) => setMotionLight((m) => ({ ...m, trail }))}
                />
                <SliderRow
                  label="Still Scene"
                  display={`${Math.round(motionLight.background * 100)}%`}
                  value={motionLight.background}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={(background) => setMotionLight((m) => ({ ...m, background }))}
                />
              </>
            ) : null}
            <p className="hint">Lights up whatever just got brighter. Needs a steady camera.</p>
          </section>
        ) : null}

        {mode === 'single' && isStill ? (
          <section className="section">
            <div className="section-header">
              <span>Motion</span>
              <span>{loopInput ? 'Loop' : 'Off'}</span>
            </div>
            <MotionPanel
              motion={motion}
              onMotionChange={(next) => {
                setMotion(next);
                if (next === 'gradient') setGradientEnabled(true);
              }}
              algorithm={algorithmA}
              seconds={loopSeconds}
              onSecondsChange={setLoopSeconds}
              render={loopRender}
              isExporting={isSavingLoop}
              onExport={() => void handleExportLoop()}
              hasTransparentInk={transparentInk !== null}
            />
          </section>
        ) : null}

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

          {sharpenAmount > 0 ? (
            <SliderRow
              label="Sharpen Size"
              display={`${sharpenRadius}px`}
              value={sharpenRadius}
              min={MIN_RADIUS}
              max={MAX_RADIUS}
              step={1}
              onChange={setSharpenRadius}
            />
          ) : null}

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
            <span
              className={`render-status ${main.isCurrent && second.isCurrent ? '' : 'is-busy'}`}
            >
              {' '}
              · Rendering
            </span>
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
                  buffer={original}
                  frame={frame}
                  label={`Original · ${original.width}×${original.height}`}
                  smooth
                />
              ) : null}

              {loopRender.loop && wipePercent === 0 ? (
                <LoopCanvas
                  frames={loopRender.loop.frames}
                  seconds={loopSeconds}
                  frame={frame}
                  label={`${getAlgorithmMeta(algorithmA).name} · Loop`}
                />
              ) : mode !== 'compare' && main.shown && mainPicture ? (
                <WipeCanvas
                  original={main.shown.input.toned}
                  processed={mainPicture}
                  wipePercent={wipePercent}
                  frame={frame}
                  label={describeRender(main.shown)}
                />
              ) : (
                <PixelCanvas
                  buffer={mainPicture}
                  frame={frame}
                  label={`${mode === 'compare' ? 'A · ' : ''}${
                    main.shown ? describeRender(main.shown) : 'Rendering'
                  }`}
                />
              )}

              {mode === 'compare' ? (
                <PixelCanvas
                  buffer={secondPicture}
                  frame={frame}
                  label={`B · ${second.shown ? describeRender(second.shown) : 'Rendering'}`}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
