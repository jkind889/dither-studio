import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAlgorithmMeta } from './core/algorithms';
import {
  computeVoronoiStipples,
  exportStipplesToSvg,
  selectStippleInkAndPaper,
} from './core/algorithms/stipple';
import { exportTspToSvg, solveStippleTsp } from './core/algorithms/tspLine';
import { applyColorBlocks } from './core/blocks';
import { hexToRgb, rgbToHex } from './core/color';
import { applyEnhancements } from './core/enhance';
import { exportDitherToSvg, triggerDownload } from './core/exporters';
import { GLOW_GIF_COLORS, lightestInk, stillGlowScale } from './core/glow';
import { applyGradientMap } from './core/gradientMap';
import { DEFAULT_LAYERS, type StudioLayer } from './core/layers';
import { exportDitherToPsd, exportRisographToPsd } from './core/photoshop';
import { inksByLightness, type LookSettings } from './core/looks';
import { addBorder, sizeSvg, type Border } from './core/page';
import { preprocessBuffer } from './core/preprocess';
import { DEFAULT_RISO_CONFIG } from './core/risograph';
import { LOOP_FRAME_COUNT, supportsMotion, type LoopMotion } from './core/loop';
import { exportRisographPlatesToSvg } from './core/risographExport';
import { generateSample, SAMPLES, type SampleId } from './core/samples';
import { DEFAULT_WORDS } from './core/lettering';
import { DEFAULT_LATTICE, resolvePaper } from './core/stencil';
import type { AlgorithmId, RisoConfig, RisoInkLayer } from './core/types';
import { encodeLoopGifAsync } from './core/worker/loopGif';
import { LoopCanvas, PixelCanvas, WipeCanvas } from './ui/CanvasViewport';
import { AdjustPanel } from './ui/AdjustPanel';
import { BlocksPanel } from './ui/BlocksPanel';
import { ColorField } from './ui/ColorField';
import { drawGlowingPicture } from './ui/drawGlow';
import { EnginePanel } from './ui/EnginePanel';
import { GlowPanel } from './ui/GlowPanel';
import { GradientPanel } from './ui/GradientPanel';
import { LayersPanel } from './ui/LayersPanel';
import { loadPicture, type Picture } from './ui/loadPicture';
import { LooksPanel } from './ui/LooksPanel';
import { MotionPanel } from './ui/MotionPanel';
import { PagePanel } from './ui/PagePanel';
import { PalettePanel } from './ui/PalettePanel';
import { enlarge, savePng } from './ui/savePng';
import { Section } from './ui/Section';
import { buildStencilMask, STENCIL_FONTS, type StencilSettings } from './ui/stencilMask';
import { StencilPanel } from './ui/StencilPanel';
import { useDitherSettings } from './ui/useDitherSettings';
import { usePage } from './ui/usePage';
import { useLoopRender, type LoopInput } from './ui/useLoopRender';
import {
  useFinishedPicture,
  useStillRender,
  type StillInput,
  type StillRender,
} from './ui/useStillRender';

type StudioMode = 'single' | 'compare' | 'risograph';

const DEFAULT_STENCIL: StencilSettings = {
  shape: null,
  font: STENCIL_FONTS[0],
  words: DEFAULT_WORDS,
  lattice: DEFAULT_LATTICE,
  invert: false,
  paper: null,
};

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
  const [customSource, setCustomSource] = useState<Picture | null>(null);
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
    gradientEnabled,
    setGradientEnabled,
    algorithm: algorithmA,
    strength,
    halftoneShape,
    glow,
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
  const sample = useMemo(() => generateSample(sampleId, 640, 480), [sampleId]);
  const { pixelScale } = preprocess;
  const page = usePage(customSource?.full ?? sample, customSource?.small ?? sample, pixelScale);
  const { fitted, remainingScale, original: uncut, cell } = page;
  const border = useMemo<Border | null>(() => {
    if (page.border === 0) return null;
    const byLightness = inksByLightness({ inks: paletteHexes });
    const ink = page.borderColor === 'darkest' ? byLightness[0] : byLightness.at(-1);
    // Bare paper, which is what a Risograph leaves around its ink
    const hex = isRiso ? riso.paperHex : page.borderColor === 'white' ? '#ffffff' : ink!;
    return { size: page.border, hex };
  }, [page.border, page.borderColor, paletteHexes, isRiso, riso.paperHex]);

  const enhanced = useMemo(() => {
    const base = preprocessBuffer(fitted, { ...preprocess, pixelScale: remainingScale });
    if (sharpenAmount === 0 && sCurve === 0) return base;
    return applyEnhancements(base, { sharpenAmount, sharpenRadius, sCurve });
  }, [fitted, remainingScale, preprocess, sharpenAmount, sharpenRadius, sCurve]);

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

  const { width: gridWidth, height: gridHeight } = prepared;
  const stencilMask = useMemo(
    () => buildStencilMask(stencil, gridWidth, gridHeight),
    [stencil, gridWidth, gridHeight],
  );
  const stillBase = useMemo(
    () => ({
      source: prepared,
      toned,
      photo: fitted,
      pixelScale: remainingScale,
      original: uncut,
    }),
    [prepared, toned, fitted, remainingScale, uncut],
  );

  const ditherInputA = useMemo<StillInput | null>(
    () =>
      !isRiso
        ? {
            ...stillBase,
            kind: 'dither',
            options: { ...ditherOptions, algorithm: algorithmA },
            halftoneShape,
            stencil: stencilMask && { mask: stencilMask, paper: paperFor(algorithmA) },
          }
        : null,
    [isRiso, stillBase, ditherOptions, algorithmA, halftoneShape, stencilMask, paperFor],
  );
  const risoInput = useMemo<StillInput | null>(
    () => (isRiso ? { ...stillBase, kind: 'risograph', config: riso } : null),
    [isRiso, stillBase, riso],
  );
  const inputB = useMemo<StillInput | null>(
    () =>
      mode === 'compare'
        ? {
            ...stillBase,
            kind: 'dither',
            options: { ...ditherOptions, algorithm: algorithmB },
            halftoneShape,
            stencil: stencilMask && { mask: stencilMask, paper: paperFor(algorithmB) },
          }
        : null,
    [mode, stillBase, ditherOptions, algorithmB, halftoneShape, stencilMask, paperFor],
  );

  /** The single, left (A) or Risograph preview: the one that exports are made from */
  const main = useStillRender(ditherInputA ?? risoInput);
  const second = useStillRender(inputB);
  const { picture: mainPicture, plain: mainPlain } = useFinishedPicture(main.shown, layers, gradientStops, transparentInk, glow);
  const { picture: secondPicture } = useFinishedPicture(
    second.shown,
    layers,
    gradientStops,
    transparentInk,
    glow,
  );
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
        setMediaNotice(`${file.name} is a video. Videos open in Things That Glow.`);
        return;
      }
      if (file.name.toLowerCase().endsWith('.aco')) {
        await importAco(file);
        return;
      }
      if (!file.type.startsWith('image/')) return;
      try {
        setCustomSource(await loadPicture(file));
      } catch (err) {
        setMediaNotice(err instanceof Error ? err.message : 'Failed to open the picture');
      }
    },
    [importAco],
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

  const handleExportPng = async () => {
    if (!mainPlain || !main.shown) return;
    const { buffer, dither } = main.shown;
    let canvas: HTMLCanvasElement;
    if (glow > 0 && dither) {
      // Small pictures are enlarged further than their dots need, so the light has room to be soft.
      const soft = stillGlowScale(buffer.width, buffer.height);
      const scale = page.size ? cell : soft * Math.max(1, Math.round(cell / soft));
      canvas = drawGlowingPicture(mainPlain, buffer, lightestInk(dither.palette), glow, scale);
    } else {
      canvas = enlarge(mainPlain, cell);
    }
    const size = page.size ?? { width: canvas.width, height: canvas.height, ppi: null };
    try {
      await savePng(canvas, size, border, `dither-${mode === 'risograph' ? 'riso' : algorithmA}.png`);
    } catch (err) {
      setMediaNotice(err instanceof Error ? err.message : 'PNG export failed');
    }
  };

  /** Vector pictures at the size of the page */
  const fitPage = (svg: string) => (page.size ? sizeSvg(svg, page.size, border) : svg);

  /** Risograph sheets are larger than the page by a margin with marks for trimming. */
  const exportPlates = () => {
    const ppi = page.size?.ppi;
    const margin = ppi ? ppi / 4 : 24;
    const trimmed = page.size ?? { width: prepared.width * cell, height: prepared.height * cell };
    const { combinedSvg, plates } = exportRisographPlatesToSvg(prepared, riso, {
      scale: cell,
      margin,
      sheet: { ...trimmed, border: page.border },
    });
    const sheet = {
      width: trimmed.width + 2 * margin,
      height: trimmed.height + 2 * margin,
      ppi: ppi ?? null,
    };
    return {
      combinedSvg: sizeSvg(combinedSvg, sheet),
      plates: plates.map((p) => ({ ...p, svg: sizeSvg(p.svg, sheet) })),
    };
  };

  const handleExportPsd = () => {
    // One pixel per dot, which Photoshop still shows at the size of the page
    const sheet = {
      ppi: page.size?.ppi ? page.size.ppi / cell : undefined,
      border: border && { size: Math.round(border.size / cell), color: hexToRgb(border.hex) },
    };
    if (mode === 'risograph') {
      const bytes = exportRisographToPsd(prepared, riso, sheet);
      triggerDownload(
        new Blob([bytes.buffer as ArrayBuffer], { type: 'image/vnd.adobe.photoshop' }),
        'dither-risograph-layers.psd',
      );
      return;
    }
    const result = main.shown?.dither;
    if (!result) return;
    const bytes = exportDitherToPsd(result, toned, { splitInkLayers: true, ...sheet });
    triggerDownload(
      new Blob([bytes.buffer as ArrayBuffer], { type: 'image/vnd.adobe.photoshop' }),
      `dither-${algorithmA}.psd`,
    );
  };

  const handleExportSvg = () => {
    const scale = cell;
    if (mode === 'risograph') {
      const { combinedSvg } = exportPlates();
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
        new Blob([fitPage(svg)], { type: 'image/svg+xml;charset=utf-8' }),
        'dither-voronoi-stipple.svg',
      );
      return;
    }
    const svg = exportDitherToSvg(result, scale);
    triggerDownload(
      new Blob([fitPage(svg)], { type: 'image/svg+xml;charset=utf-8' }),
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
      { scale: cell, strokeWidth: 0.9 },
    );
    triggerDownload(
      new Blob([fitPage(svg)], { type: 'image/svg+xml;charset=utf-8' }),
      'dither-tsp-single-line.svg',
    );
  };

  const runExport = (kind: PreviewExport) => {
    if (kind === 'png') void handleExportPng();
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
    if (!main.isCurrent && !main.error) return;
    setQueuedExport(null);
    if (main.isCurrent) runExport(queuedExport);
  });

  const handleExportLoop = async () => {
    const { loop } = loopRender;
    if (!loop || !motion) return;
    setMediaNotice(null);
    setIsSavingLoop(true);
    try {
      const bytes = await encodeLoopGifAsync({
        frames: border
          ? loop.frames.map((f) =>
              addBorder(
                f,
                Math.round((border.size / cell) * (f.width / prepared.width)),
                hexToRgb(border.hex),
              ),
            )
          : loop.frames,
        delayMs: (loopSeconds * 1000) / LOOP_FRAME_COUNT,
        // Glowing frames are already enlarged.
        scale: glow > 0 ? 1 : Math.max(1, Math.floor(pixelScale)),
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
    const { plates } = exportPlates();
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

  const renderMs = main.shown?.durationMs ?? 0;

  /** Belongs to the render on screen, so both change together when the image does. */
  const original = main.shown?.input.original ?? uncut;
  const renderError = main.error ?? second.error;

  const borderDots = page.border / cell;
  /** Every preview on screen shares one frame size, so pictures line up for comparison. */
  const frame = {
    width: (main.shown?.buffer.width ?? prepared.width) + 2 * borderDots,
    height: (main.shown?.buffer.height ?? prepared.height) + 2 * borderDots,
    border: border && { size: borderDots, hex: border.hex },
    zoom,
    panels: (mode === 'compare' ? 2 : 1) + (showOriginal ? 1 : 0),
  };

  return (
    <div className="studio-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-title">Halftone / Dither Studio</span>
          <span className="brand-tag">v0.2 · PSD + Vector SVG</span>
          <a className="brand-link" href="glow/">
            Things That Glow
          </a>
        </div>

        <div className="mode-tabs" role="tablist" aria-label="Studio Mode">
          {(['single', 'compare', 'risograph'] as StudioMode[]).map((m) => (
            <button
              key={m}
              type="button"
              className={`btn ${mode === m ? 'active' : ''}`}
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
        </div>
      </header>

      <aside className="sidebar">
        <section className="section">
          <div className="section-header">
            <span>Source Media</span>
            <span>
              {customSource ? customSource.name : sampleId}
            </span>
          </div>
          <div className="sample-grid">
            {SAMPLES.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`btn ${!customSource && sampleId === s.id ? 'active' : ''}`}
                onClick={() => {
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
              Load Image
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
            accept="image/*,.aco"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = '';
            }}
          />
        </section>

        <PagePanel page={page} hasBorderColor={!isRiso} />

        {mode !== 'risograph' ? (
          <>
            <LooksPanel settings={settings.look} onApply={applyLook} />

            <EnginePanel
              settings={settings}
              second={
                mode === 'compare'
                  ? { algorithm: algorithmB, onChange: setAlgorithmB }
                  : null
              }
            >
              {algorithmA === 'voronoi-stipple' ? (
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
              picture={prepared}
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
                  Applies to the preview and PNG exports.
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

            <button
              type="button"
              className="btn"
              title="Download individual per-ink halftone SVG plates with print marks"
              onClick={handleExportRisoPlates}
            >
              Export Plates
            </button>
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

        <GradientPanel
          settings={settings}
          isNeeded={layers.some((l) => l.kind === 'gradient')}
          usesInks={mode !== 'risograph'}
          onTurnOff={() => {
            if (motion === 'gradient') setMotion(null);
          }}
        />

        {mode !== 'risograph' ? (
          <GlowPanel
            settings={settings}
            hint="PNG and GIF exports include the glow. SVG and PSD do not."
          />
        ) : null}

        <Section title="Layers" status={layers.length}>
          <LayersPanel
            layers={layers}
            onChange={setLayers}
            outputName={mode === 'risograph' ? 'Risograph' : 'Dither'}
          />
          <p className="hint">
            PNG exports include layers. SVG and PSD contain only the{' '}
            {mode === 'risograph' ? 'risograph' : 'dither'}.
          </p>
        </Section>

        {mode === 'single' ? (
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

        <AdjustPanel
          settings={settings}
          width={prepared.width}
          height={prepared.height}
          dot={page.size && { cell, ppi: page.size.ppi }}
        />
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
            {prepared.width}×{prepared.height} px · {renderMs.toFixed(1)} ms
            <span
              className={`render-status ${main.isCurrent && second.isCurrent ? '' : 'is-busy'}`}
            >
              {' '}
              · Rendering
            </span>
          </span>

          {mode !== 'compare' ? (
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
        </div>
      </main>
    </div>
  );
}
