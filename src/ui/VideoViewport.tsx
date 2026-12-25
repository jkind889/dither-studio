import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import {
  formatTimecode,
  formatVideoHud,
  hasKnownDuration,
  VideoFrameLoop,
  type MediaSourceKind,
  type VideoFrameMetrics,
  type VideoFrameRenderer,
} from '../core/media/videoController';

export interface VideoViewportProps {
  /** Played, paused and seeked by the caller. It does not need to be in the page. */
  videoElement: HTMLVideoElement | null;
  kind: MediaSourceKind;
  /** Screen pixels per dithered pixel, or 'fit' to fill the stage */
  zoom: number | 'fit';
  isPlaying: boolean;
  onTogglePlay: () => void;
  currentTime: number;
  /** Keep in step with `durationchange`: a recording can reveal its length late. */
  duration: number;
  onSeek: (time: number) => void;
  isLooping: boolean;
  onToggleLoop: () => void;
  /**
   * Draws one frame. A new function means the settings changed and redraws a
   * paused frame, so wrap it in `useCallback` with the settings it reads.
   */
  renderFrame: VideoFrameRenderer;
  canvasRef?: RefObject<HTMLCanvasElement | null>;
  /** Refreshes about 4 times a second. To catch every frame, hook `renderFrame`. */
  onMetrics?: (metrics: VideoFrameMetrics) => void;
  label: string;
}

const rootStyle: CSSProperties = {
  alignSelf: 'stretch',
  flex: '1 1 auto',
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
};

const pictureStyle: CSSProperties = {
  position: 'relative',
  flex: 'none',
  margin: 'auto',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 8,
};

/** Opaque, unlike the still view's badge: moving dither behind the text is hard to read past. */
const badgeStyle: CSSProperties = {
  background: 'var(--bg)',
  lineHeight: 1.5,
  whiteSpace: 'nowrap',
};

const labelStyle: CSSProperties = {
  maxWidth: '54ch',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  color: 'var(--muted)',
};

const disabledStyle: CSSProperties = { opacity: 0.45, cursor: 'default' };

/** Below this width on screen, the badge would hide most of the picture. */
const MIN_WIDTH_UNDER_BADGE = 480;

/** The frame area is a size container, so the canvas can be fitted in both directions. */
function getFrameAreaStyle(zoom: number | 'fit'): CSSProperties {
  return {
    flex: '1 1 0',
    minHeight: 160,
    display: 'flex',
    containerType: 'size',
    // Clipping would cut the frame's drop shadow, so only a zoomed picture scrolls.
    overflow: zoom === 'fit' ? 'visible' : 'auto',
    scrollbarWidth: 'thin',
    scrollbarColor: 'var(--border-strong) transparent',
  };
}

function getCanvasStyle(
  zoom: number | 'fit',
  drawn: VideoFrameMetrics | null,
): CSSProperties {
  const { width, height } = drawn ?? { width: 640, height: 480 };
  const shared: CSSProperties = {
    imageRendering: 'pixelated',
    visibility: drawn ? 'visible' : 'hidden',
  };
  if (zoom !== 'fit' && drawn) {
    return { ...shared, width: width * zoom, height: height * zoom };
  }
  // 2px leaves room for the frame's hairline border.
  return {
    ...shared,
    width: `min(100cqw - 2px, (100cqh - 2px) * ${width / height})`,
    aspectRatio: `${width} / ${height}`,
  };
}

export function VideoViewport({
  videoElement,
  kind,
  zoom,
  isPlaying,
  onTogglePlay,
  currentTime,
  duration,
  onSeek,
  isLooping,
  onToggleLoop,
  renderFrame,
  canvasRef,
  onMetrics,
  label,
}: VideoViewportProps) {
  const ownCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const targetRef = canvasRef ?? ownCanvasRef;
  const loopRef = useRef<VideoFrameLoop | null>(null);
  const callbacksRef = useRef({ onSeek, onMetrics });

  const [drawn, setDrawn] = useState<{
    video: HTMLVideoElement;
    metrics: VideoFrameMetrics;
  } | null>(null);
  /** Where the person has put the thumb, until the video gets there */
  const [scrubTime, setScrubTime] = useState<number | null>(null);

  useEffect(() => {
    callbacksRef.current = { onSeek, onMetrics };
  });

  useEffect(() => {
    const canvas = targetRef.current;
    if (!videoElement || !canvas) return;
    const loop = new VideoFrameLoop({
      video: videoElement,
      canvas,
      onMetrics: (metrics) => {
        setDrawn(metrics && { video: videoElement, metrics });
        if (metrics) callbacksRef.current.onMetrics?.(metrics);
      },
      onSeek: (time) => callbacksRef.current.onSeek(time),
      onSeekSettled: () => setScrubTime(null),
    });
    loopRef.current = loop;
    return () => {
      loop.dispose();
      loopRef.current = null;
      setScrubTime(null);
    };
  }, [videoElement, targetRef]);

  useEffect(() => {
    loopRef.current?.update(renderFrame, isPlaying);
  }, [videoElement, targetRef, renderFrame, isPlaying]);

  // A previous source's last picture must not pass for this one's.
  const metrics = drawn && drawn.video === videoElement ? drawn.metrics : null;
  const shownTime = scrubTime ?? currentTime;
  const isIdle = videoElement === null;
  const canScrub = !isIdle && hasKnownDuration(duration);
  const isSmall =
    zoom !== 'fit' && metrics !== null && metrics.width * zoom < MIN_WIDTH_UNDER_BADGE;

  return (
    <div style={rootStyle}>
      <div style={getFrameAreaStyle(zoom)}>
        <div style={pictureStyle}>
          <div className="canvas-frame">
            <canvas
              ref={targetRef}
              role="img"
              aria-label={label}
              style={getCanvasStyle(zoom, metrics)}
            />
          </div>
          <div
            className="canvas-badge"
            style={isSmall ? { ...badgeStyle, position: 'static', order: -1 } : badgeStyle}
          >
            <div>
              {formatVideoHud({ kind, isPlaying, currentTime: shownTime, duration, metrics })}
            </div>
            <div style={labelStyle}>{label}</div>
          </div>
        </div>
      </div>

      <div className="viewport-toolbar" style={{ border: '1px solid var(--border)' }}>
        <button
          type="button"
          className="btn"
          style={{ minWidth: 64, ...(isIdle ? disabledStyle : null) }}
          disabled={isIdle}
          onClick={onTogglePlay}
        >
          {isPlaying ? 'Pause' : 'Play'}
        </button>

        {kind === 'video-file' ? (
          <>
            <span>{formatTimecode(shownTime, true)}</span>
            <input
              type="range"
              aria-label="Timeline"
              aria-valuetext={formatTimecode(shownTime, true)}
              style={{ flex: 1, minWidth: 60 }}
              min={0}
              max={canScrub ? duration : 0}
              step="any"
              value={canScrub ? shownTime : 0}
              disabled={!canScrub}
              onChange={(e) => {
                const time = Number(e.target.value);
                setScrubTime(time);
                loopRef.current?.seek(time);
              }}
            />
            <span>{canScrub ? formatTimecode(duration, true) : '--:--'}</span>
            <button
              type="button"
              className={`btn ${isLooping ? 'active' : ''}`}
              style={isIdle ? disabledStyle : undefined}
              aria-pressed={isLooping}
              disabled={isIdle}
              onClick={onToggleLoop}
            >
              Loop
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
