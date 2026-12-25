import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ALGORITHMS, getAlgorithmMeta, runDither } from './core/algorithms';
import {
  computeVoronoiStipples,
  exportStipplesToSvg,
  selectStippleInkAndPaper,
} from './core/algorithms/stipple';
import { BUILTIN_PALETTES, hexToRgb, relativeLuminance, rgbToHex } from './core/color';
import {
  exportBufferToPng,
  exportDitherToSvg,
  triggerDownload,
} from './core/exporters';
import { preprocessBuffer } from './core/preprocess';
import { extractOklabPalette } from './core/quantize';
import { DEFAULT_RISO_CONFIG, runRisographSeparation } from './core/risograph';
import { exportRisographPlatesToSvg } from './core/risographExport';
import { generateSample, SAMPLES, type SampleId } from './core/samples';
import type {
  AlgorithmId,
  PixelBuffer,
  PreprocessOptions,
  RisoConfig,
  RisoInkLayer,
} from './core/types';
import { PixelCanvas, WipeCanvas } from './ui/CanvasViewport';

type StudioMode = 'single' | 'compare' | 'risograph';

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

export function App() {
  const [mode, setMode] = useState<StudioMode>('single');
  const [sampleId, setSampleId] = useState<SampleId>('rotunda-glow');
  const [customSource, setCustomSource] = useState<{
    name: string;
    buffer: PixelBuffer;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [preprocess, setPreprocess] = useState<PreprocessOptions>({
    pixelScale: 2,
    brightness: 0,
    contrast: 8,
    gamma: 1.0,
    grayscale: false,
  });

  const [algorithmA, setAlgorithmA] = useState<AlgorithmId>('atkinson');
  const [algorithmB, setAlgorithmB] = useState<AlgorithmId>('blue-noise');
  const [paletteId, setPaletteId] = useState<string>(BUILTIN_PALETTES[0]!.id);
  const [paletteHexes, setPaletteHexes] = useState<string[]>(
    BUILTIN_PALETTES[0]!.colors,
  );
  const [serpentine, setSerpentine] = useState(true);
  const [useOklab, setUseOklab] = useState(true);
  const [strength, setStrength] = useState(1.0);
  const [halftoneCellSize, setHalftoneCellSize] = useState(6);
  const [halftoneAngle, setHalftoneAngle] = useState(30);

  const [riso, setRiso] = useState<RisoConfig>(DEFAULT_RISO_CONFIG);
  const [wipePercent, setWipePercent] = useState(0);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isExportingPlatesRef = useRef(false);

  const sourceBuffer = useMemo(
    () => customSource?.buffer ?? generateSample(sampleId, 640, 480),
    [customSource, sampleId],
  );

  const prepared = useMemo(
    () => preprocessBuffer(sourceBuffer, preprocess),
    [sourceBuffer, preprocess],
  );

  const paletteRgb = useMemo(
    () => paletteHexes.map(hexToRgb),
    [paletteHexes],
  );

  const resultA = useMemo(
    () =>
      mode === 'risograph'
        ? null
        : runDither(prepared, {
            algorithm: algorithmA,
            palette: paletteRgb,
            serpentine,
            strength,
            halftoneCellSize,
            halftoneAngle,
            useOklab,
          }),
    [
      mode,
      prepared,
      algorithmA,
      paletteRgb,
      serpentine,
      strength,
      halftoneCellSize,
      halftoneAngle,
      useOklab,
    ],
  );

  const resultB = useMemo(
    () =>
      mode === 'compare'
        ? runDither(prepared, {
            algorithm: algorithmB,
            palette: paletteRgb,
            serpentine,
            strength,
            halftoneCellSize,
            halftoneAngle,
            useOklab,
          })
        : null,
    [
      mode,
      prepared,
      algorithmB,
      paletteRgb,
      serpentine,
      strength,
      halftoneCellSize,
      halftoneAngle,
      useOklab,
    ],
  );

  const risoResult = useMemo(
    () => (mode === 'risograph' ? runRisographSeparation(prepared, riso) : null),
    [mode, prepared, riso],
  );

  const handleFile = useCallback(async (file: File) => {
    if (!file.type.startsWith('image/')) return;
    const buffer = await loadImageFile(file);
    setCustomSource({ name: file.name, buffer });
  }, []);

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

  const selectPresetPalette = (id: string) => {
    setPaletteId(id);
    const found = BUILTIN_PALETTES.find((p) => p.id === id);
    if (found) setPaletteHexes([...found.colors]);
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
    const target = mode === 'risograph' ? risoResult?.buffer : resultA?.buffer;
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
      setPaletteHexes(pair);
    } else if (unique.length >= 2) {
      setPaletteHexes(unique);
    }
    setPaletteId('custom');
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

  const activeDurationMs =
    mode === 'risograph'
      ? risoResult?.durationMs ?? 0
      : resultA?.durationMs ?? 0;

  return (
    <div className="studio-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-title">Halftone / Dither Studio</span>
          <span className="brand-tag">v0.1 · OKLab + Riso + Vector SVG</span>
        </div>

        <div className="mode-tabs" role="tablist" aria-label="Studio Mode">
          {(['single', 'compare', 'risograph'] as StudioMode[]).map((m) => (
            <button
              key={m}
              type="button"
              className={`btn ${mode === m ? 'active' : ''}`}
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
        </div>
      </header>

      <aside className="sidebar">
        <section className="section">
          <div className="section-header">
            <span>Source Image</span>
            <span>{customSource ? customSource.name : sampleId}</span>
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
          <button
            type="button"
            className="btn"
            onClick={() => fileInputRef.current?.click()}
          >
            Load Image / Drop / Ctrl+V
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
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

              {mode === 'compare' ? (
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

              {(!LUMINANCE_ONLY_ALGORITHMS.has(algorithmA) ||
                (mode === 'compare' && !LUMINANCE_ONLY_ALGORITHMS.has(algorithmB))) && (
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
                (mode === 'compare' && SERPENTINE_ALGORITHMS.has(algorithmB))) && (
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

              <div className="swatch-row">
                {paletteHexes.map((hex, i) => (
                  <div className="swatch-item" key={`${i}-${hex}`}>
                    <input
                      type="color"
                      value={hex}
                      onChange={(e) => {
                        const next = [...paletteHexes];
                        next[i] = e.target.value;
                        setPaletteHexes(next);
                        setPaletteId('custom');
                      }}
                    />
                    {paletteHexes.length > 2 ? (
                      <button
                        type="button"
                        className="swatch-remove"
                        aria-label="Remove color"
                        onClick={() => {
                          setPaletteHexes(paletteHexes.filter((_, idx) => idx !== i));
                          setPaletteId('custom');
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
              <button
                type="button"
                className="btn"
                title="Extract perceptual OKLab k-means++ palette from the current image"
                onClick={handleAutoExtractPalette}
              >
                Auto Extract (OKLab)
              </button>
            </section>
          </>
        ) : (
          <section className="section">
            <div className="section-header">
              <span>Risograph Plates</span>
              <input
                type="color"
                value={riso.paperHex}
                title="Paper stock color"
                onChange={(e) =>
                  setRiso((prev) => ({ ...prev, paperHex: e.target.value }))
                }
              />
            </div>

            {riso.layers.map((layer) => (
              <div className="riso-layer-card" key={layer.id}>
                <div className="riso-layer-head">
                  <input
                    type="color"
                    value={layer.hex}
                    onChange={(e) =>
                      updateRisoLayer(layer.id, { hex: e.target.value })
                    }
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
          </section>
        )}

        <section className="section">
          <div className="section-header">
            <span>Pre-Process</span>
            <span>
              {prepared.width}×{prepared.height}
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
            {prepared.width}×{prepared.height} px · {activeDurationMs.toFixed(1)} ms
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
          {mode === 'single' && resultA ? (
            <WipeCanvas
              original={prepared}
              processed={resultA.buffer}
              wipePercent={wipePercent}
              zoom={zoom}
              label={`${getAlgorithmMeta(algorithmA).name} · ${resultA.durationMs.toFixed(1)}ms`}
            />
          ) : null}

          {mode === 'compare' && resultA && resultB ? (
            <div className="compare-grid">
              <PixelCanvas
                buffer={resultA.buffer}
                zoom={zoom}
                label={`A · ${getAlgorithmMeta(algorithmA).name} (${resultA.durationMs.toFixed(1)}ms)`}
              />
              <PixelCanvas
                buffer={resultB.buffer}
                zoom={zoom}
                label={`B · ${getAlgorithmMeta(algorithmB).name} (${resultB.durationMs.toFixed(1)}ms)`}
              />
            </div>
          ) : null}

          {mode === 'risograph' && risoResult ? (
            <WipeCanvas
              original={prepared}
              processed={risoResult.buffer}
              wipePercent={wipePercent}
              zoom={zoom}
              label={`Risograph (${riso.layers.length} plates) · ${risoResult.durationMs.toFixed(1)}ms`}
            />
          ) : null}
        </div>
      </main>
    </div>
  );
}
