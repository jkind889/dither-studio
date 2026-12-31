import { useCallback, useRef, useState } from 'react';
import { getAlgorithmMeta } from '../core/algorithms';
import { AdjustPanel } from '../ui/AdjustPanel';
import { BlocksPanel } from '../ui/BlocksPanel';
import { EnginePanel } from '../ui/EnginePanel';
import { GlowPanel } from '../ui/GlowPanel';
import { GradientPanel } from '../ui/GradientPanel';
import { LooksPanel } from '../ui/LooksPanel';
import { MotionLightPanel } from '../ui/MotionLightPanel';
import { PalettePanel } from '../ui/PalettePanel';
import { Section } from '../ui/Section';
import { useDitherSettings } from '../ui/useDitherSettings';
import { useVideoStudio } from '../ui/useVideoStudio';
import { VideoExportButtons } from '../ui/VideoExportButtons';
import { VideoStage } from '../ui/VideoStage';

/** Without a stencil, no ink is paper. */
const noPaper = () => 0;
const noop = () => {};

/** Video and webcam, made of light. Pictures and words belong in Dither Studio. */
export function GlowApp() {
  const [notice, setNotice] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const settings = useDitherSettings();
  const { algorithm, palette, blocks, setBlocks, blocksEnabled, setBlocksEnabled } = settings;
  const video = useVideoStudio({
    settings,
    riso: null,
    stencil: null,
    paperFor: noPaper,
    onOpen: noop,
    onNotice: setNotice,
    filePrefix: 'glow',
  });
  const { source, metrics, openFile } = video;
  const isWebcam = source?.kind === 'webcam';

  const handleFile = useCallback(
    (file: File) => {
      if (file.type.startsWith('video/')) openFile(file);
      else setNotice(`${file.name} is not a video. Pictures open in Dither Studio.`);
    },
    [openFile],
  );
  const pickFile = () => fileInputRef.current?.click();

  return (
    <div className="studio-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-title glow-title">Things That Glow</span>
        </div>
        {source ? (
          <div className="topbar-actions">
            <button type="button" className="btn" onClick={() => video.exportFrame(null)}>
              Export PNG
            </button>
            <VideoExportButtons video={video} />
          </div>
        ) : null}
      </header>

      <aside className="sidebar">
        <Section title="Video" status={source?.name ?? 'None'}>
          <div className="btn-row">
            <button type="button" className="btn" onClick={pickFile}>
              Load Video
            </button>
            <button
              type="button"
              className={`btn ${isWebcam ? 'danger' : ''}`}
              disabled={!video.webcamAvailable}
              title={video.webcamAvailable ? undefined : 'Webcam is unavailable in this browser'}
              onClick={() => void video.toggleWebcam()}
            >
              {isWebcam ? 'Stop Cam' : 'Webcam'}
            </button>
          </div>
          {notice ? (
            <p className="hint" role="status" style={{ color: 'var(--accent)' }}>
              {notice}
            </p>
          ) : null}
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFile(file);
              e.target.value = '';
            }}
          />
        </Section>

        <LooksPanel settings={settings.look} onApply={settings.applyLook} appliesOnStart />
        <MotionLightPanel settings={video.motionLight} onChange={video.setMotionLight} />
        <GlowPanel settings={settings} />
        <AdjustPanel
          settings={settings}
          width={metrics?.width ?? 0}
          height={metrics?.height ?? 0}
        />
        <PalettePanel palette={palette} onImport={(file) => void palette.importAco(file)} />
        <GradientPanel settings={settings} />
        <EnginePanel settings={settings} />
        <Section title="Color Blocks" status={blocksEnabled ? `${blocks.size}px` : 'Off'}>
          <BlocksPanel
            enabled={blocksEnabled}
            onToggle={setBlocksEnabled}
            settings={blocks}
            onChange={setBlocks}
          />
        </Section>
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
          const file = e.dataTransfer.files?.[0];
          if (file) handleFile(file);
        }}
      >
        <div className="viewport-toolbar">
          <span>
            {metrics
              ? `${metrics.width}×${metrics.height} px · ${metrics.frameTimeMs.toFixed(1)} ms · ${Math.round(metrics.fps)} FPS`
              : 'No video'}
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            {(['fit', 1, 2, 3] as const).map((z) => (
              <button
                key={z}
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
          {source ? (
            <VideoStage video={video} zoom={zoom} label={getAlgorithmMeta(algorithm).name} />
          ) : (
            <div className="glow-empty">
              <h2>Drop a video here</h2>
              <p>Dark scenes with one bright thing in them glow best.</p>
              <button type="button" className="btn primary" onClick={pickFile}>
                Choose a video
              </button>
              <p>
                Pictures and words are in <a href="../">Dither Studio</a>.
              </p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
