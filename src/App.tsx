import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAlgorithmMeta } from './core/algorithms';
import {
  computeVoronoiStipples,
  exportStipplesToSvg,
  selectStippleInkAndPaper,
} from './core/algorithms/stipple';
import { exportTspToSvg, solveStippleTsp } from './core/algorithms/tspLine';
import { applyColorBlocks } from './core/blocks';
import { rgbToHex } from './core/color';
import { applyEnhancements } from './core/enhance';
import { exportBufferToPng, exportDitherToSvg, triggerDownload } from './core/exporters';
import { GLOW_SCALE, GLOW_GIF_COLORS } from './core/glow';
import { applyGradientMap } from './core/gradientMap';
import { DEFAULT_LAYERS, type StudioLayer } from './core/layers';
import { exportDitherToPsd, exportRisographToPsd } from './core/photoshop';
import type { LookSettings } from './core/looks';
import { addPalette } from './core/palettes';
import { preprocessBuffer } from './core/preprocess';
import { DEFAULT_RISO_CONFIG } from './core/risograph';
import { LOOP_FRAME_COUNT, supportsMotion, type LoopMotion } from './core/loop';
import { exportRisographPlatesToSvg } from './core/risographExport';
import { generateSample, SAMPLES, type SampleId } from './core/samples';
import { DEFAULT_WORDS } from './core/lettering';
import { DEFAULT_LATTICE, resolvePaper } from './core/stencil';
import { knockOutColor } from './core/transparency';
import type { AlgorithmId, PixelBuffer, RisoConfig, RisoInkLayer } from './core/types';
import { encodeLoopGifAsync } from './core/worker/loopGif';
import { LoopCanvas, PixelCanvas, WipeCanvas } from './ui/CanvasViewport';
import { AdjustPanel } from './ui/AdjustPanel';
import { BlocksPanel } from './ui/BlocksPanel';
import { ColorField } from './ui/ColorField';
import { EnginePanel } from './ui/EnginePanel';
import { GradientEditor } from './ui/GradientEditor';
import { LayersPanel } from './ui/LayersPanel';
import { LooksPanel } from './ui/LooksPanel';
import { MotionLightPanel } from './ui/MotionLightPanel';
import { MotionPanel } from './ui/MotionPanel';
import { PalettePanel } from './ui/PalettePanel';
import { Section } from './ui/Section';
import { buildStencilMask, STENCIL_FONTS, type StencilSettings } from './ui/stencilMask';
import { StencilPanel } from './ui/StencilPanel';
import { useDitherSettings } from './ui/useDitherSettings';
import { useLoopRender, type LoopInput } from './ui/useLoopRender';
import {
  useFinishedPicture,
  useStillRender,
  type StillInput,
  type StillRender,
} from './ui/useStillRender';
import { SliderRow } from './ui/SliderRow';
import { GIF_BURST_FRAMES, useVideoStudio } from './ui/useVideoStudio';
import { VideoViewport } from './ui/VideoViewport';

type StudioMode = 'single' | 'compare' | 'risograph';

const DEFAULT_STENCIL: StencilSettings = {
  shape: null,
  font: STENCIL_FONTS[0],
  words: DEFAULT_WORDS,
  lattice: DEFAULT_LATTICE,
  invert: false,
  paper: null,
};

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
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [algorithmB, setAlgorithmB] = useState<AlgorithmId>('blue-noise');
  /** Palette index left out of the picture, or null to keep every ink */
  const [transparentInk, setTransparentInk] = useState<number | null>(null);
  const [layers, setLayers] = useState<StudioLayer[]>(DEFAULT_LAYERS);
  const [stencil, setStencil] = useState<StencilSettings>(DEFAULT_STENCIL);
  const [riso, setRiso] = useState<RisoConfig>(DEFAULT_RISO_CONFIG);
  const [wipePercent, setWipePercent] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isExportingPlatesRef = useRef(false);

  const forgetInks = useCallback(() => {
    // The old index would now point at an unrelated color.
    setTransparentInk(null);
    setStencil((s) => (s.paper === null ? s : { ...s, paper: null }));
  }, []);
  const settings = useDitherSettings({
    onSwitch: forgetInks,
    onRemove: (i) => {
      setTransparentInk((ink) => (ink === null || ink === i ? null : ink > i ? ink - 1 : ink));
      setStencil((s) => {
        const { paper } = s;
        if (paper === null || paper < i) return s;
        return { ...s, paper: paper === i ? null : paper - 1 };
      });
    },
  });
  const {
    preprocess,
    sharpenAmount,
    sharpenRadius,
    sCurve,
    blocksEnabled,
    setBlocksEnabled,
    blocks,
    setBlocks,
    gradientStops,
    setGradientStops,
    gradientEnabled,
    setGradientEnabled,
    algorithm: algorithmA,
    strength,
    halftoneShape,
    glow,
    setGlow,
    palette,
    options: ditherOptions,
  } = settings;
  const { hexes: paletteHexes, rgb: paletteRgb, importAco } = palette;

  /** Stippling has a paper of its own, the lightest ink, which its SVG exports rely on. */
  const paperFor = useCallback(
    (algorithm: AlgorithmId) =>
      resolvePaper(paletteRgb, algorithm === 'voronoi-stipple' ? null : stencil.paper),
    [paletteRgb, stencil.paper],
  );
  const isRiso = mode === 'risograph';
  const leaveCompare = useCallback(() => setMode((m) => (m === 'compare' ? 'single' : m)), []);
  const video = useVideoStudio({
    settings,
    riso: isRiso ? riso : null,
    stencil,
    paperFor,
    onOpen: leaveCompare,
    onNotice: setMediaNotice,
  });
  const {
    source: videoSource,
    metrics: videoMetrics,
    openFile: openVideo,
    close: closeVideo,
  } = video;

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

  const isStill = videoSource === null;
  const { width: gridWidth, height: gridHeight } = prepared;
  const stencilMask = useMemo(
    () => (isStill ? buildStencilMask(stencil, gridWidth, gridHeight) : null),
    [isStill, stencil, gridWidth, gridHeight],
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

  const applyLook = (look: LookSettings, name: string) => {
    settings.applyLook(look, name);
    if (!look.gradient && motion === 'gradient') setMotion(null);
  };

  const handleFile = useCallback(
    async (file: File) => {
      setMediaNotice(null);
      if (file.type.startsWith('video/')) {
        openVideo(file);
        return;
      }
      if (file.name.toLowerCase().endsWith('.aco')) {
        await importAco(file);
        return;
      }
      if (!file.type.startsWith('image/')) return;
      closeVideo();
      const buffer = await loadImageFile(file);
      setCustomSource({ name: file.name, buffer });
    },
    [closeVideo, importAco, openVideo],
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
    if (videoSource && video.canvasRef.current) {
      const c = video.canvasRef.current;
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
                className={`btn ${video.gifProgress !== null ? 'active' : ''}`}
                title={
                  video.gifProgress
                    ? 'Stop and discard this GIF'
                    : videoSource.kind === 'video-file'
                      ? 'Save one full loop of the video as an animated GIF'
                      : `Save the next ${GIF_BURST_FRAMES} frames as an animated GIF`
                }
                disabled={video.isSavingGif || video.isRecordingWebM}
                onClick={video.captureGif}
              >
                {video.isSavingGif
                  ? 'Saving GIF'
                  : video.gifProgress
                    ? `GIF ${video.gifProgress.done}/${video.gifProgress.total}`
                    : 'Capture GIF'}
              </button>
              <button
                type="button"
                className={`btn ${video.isRecordingWebM ? 'danger' : 'primary'}`}
                disabled={!video.webmAvailable || video.gifProgress !== null}
                title={
                  video.webmAvailable
                    ? 'Record live dithered canvas to WebM video'
                    : 'WebM recording is not supported in this browser'
                }
                onClick={() => void video.toggleRecording()}
              >
                {video.isRecordingWebM ? 'Stop WebM' : 'Record WebM'}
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
                  closeVideo();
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
              disabled={!video.webcamAvailable}
              title={
                video.webcamAvailable
                  ? 'Toggle live webcam dithering'
                  : 'Webcam is unavailable in this browser'
              }
              onClick={() => void video.toggleWebcam()}
            >
              {videoSource?.kind === 'webcam' ? 'Stop Cam' : 'Webcam'}
            </button>
          </div>
          {mediaNotice ? <p className="hint" style={{ color: 'var(--accent)' }}>{mediaNotice}</p> : null}
          {mode === 'risograph' && palette.notice ? (
            <p className="hint" style={{ color: 'var(--accent)' }}>{palette.notice}</p>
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
            <LooksPanel settings={settings.look} onApply={applyLook} />

            <EnginePanel
              settings={settings}
              second={
                mode === 'compare' && !videoSource
                  ? { algorithm: algorithmB, onChange: setAlgorithmB }
                  : null
              }
            >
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
            </EnginePanel>

            <PalettePanel
              palette={palette}
              picture={videoSource ? null : prepared}
              onImport={(file) => void handleFile(file)}
            >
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
            </PalettePanel>
          </>
        ) : (
          <Section title="Risograph Plates" status={`${riso.layers.length} inks`}>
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
          </Section>
        )}

        {mode !== 'risograph' ? (
          <Section title="Stencil" status={stencil.shape ?? 'Off'}>
            <StencilPanel settings={stencil} onChange={setStencil} palette={paletteHexes} />
          </Section>
        ) : null}

        <Section title="Color Blocks" status={blocksEnabled ? `${blocks.size}px` : 'Off'}>
          <BlocksPanel
            enabled={blocksEnabled}
            onToggle={setBlocksEnabled}
            settings={blocks}
            onChange={setBlocks}
          />
        </Section>

        <Section title="Gradient Map" status={`${gradientStops.length} stops`}>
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
                  : (hexes) => palette.switchTo((book) => addPalette(book, 'From gradient', hexes))
              }
            />
          ) : null}
        </Section>

        {mode !== 'risograph' ? (
          <Section title="Glow" status={glow > 0 ? 'On' : 'Off'}>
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
          </Section>
        ) : null}

        <Section title="Layers" status={layers.length}>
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
        </Section>

        {videoSource ? (
          <MotionLightPanel settings={video.motionLight} onChange={video.setMotionLight} />
        ) : null}

        {mode === 'single' && isStill ? (
          <Section title="Motion" status={loopInput ? 'Loop' : 'Off'}>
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
          </Section>
        ) : null}

        <AdjustPanel settings={settings} width={activeWidth} height={activeHeight} />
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
              isPlaying={video.isPlaying}
              onTogglePlay={video.togglePlay}
              currentTime={video.time}
              duration={video.duration}
              onSeek={video.seek}
              isLooping={video.isLooping}
              onToggleLoop={video.toggleLoop}
              renderFrame={video.renderFrame}
              canvasRef={video.canvasRef}
              onMetrics={video.setMetrics}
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
