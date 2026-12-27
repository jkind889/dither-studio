import { useEffect, useRef, type CSSProperties } from 'react';
import type { PixelBuffer } from '../core/types';

/** Size of one preview on screen, shared by all previews shown side by side */
export interface PreviewFrame {
  /** Size of the dithered picture in its own pixels */
  width: number;
  height: number;
  /** Screen pixels per dithered pixel, or 'fit' to fill the stage */
  zoom: number | 'fit';
  /** How many previews share the stage */
  panels: number;
}

/** Keep in step with the `.preview-row` gap. */
const PANEL_GAP = 20;

/** `cqw` and `cqh` measure the stage. The spare pixels leave room for the hairline borders. */
function getFrameStyle({ width, height, zoom, panels }: PreviewFrame): CSSProperties {
  if (zoom !== 'fit') return { width: width * zoom, height: height * zoom };
  const share = `(100cqw - ${(panels - 1) * PANEL_GAP}px) / ${panels} - 3px`;
  return {
    width: `min(${share}, (100cqh - 2px) * ${width / height})`,
    aspectRatio: `${width} / ${height}`,
  };
}

export function paint(canvas: HTMLCanvasElement | null, buffer: PixelBuffer | null): void {
  if (!canvas || !buffer) return;
  canvas.width = buffer.width;
  canvas.height = buffer.height;
  canvas
    .getContext('2d')
    ?.putImageData(
      new ImageData(new Uint8ClampedArray(buffer.data), buffer.width, buffer.height),
      0,
      0,
    );
}

interface PixelCanvasProps {
  /** Null leaves the frame empty until the first render is ready. */
  buffer: PixelBuffer | null;
  frame: PreviewFrame;
  label: string;
  /** For photographs, whose pixels need not stay crisp when resized */
  smooth?: boolean;
}

export function PixelCanvas({ buffer, frame, label, smooth }: PixelCanvasProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => paint(ref.current, buffer), [buffer]);

  return (
    <div className="canvas-frame shows-alpha" style={getFrameStyle(frame)}>
      <canvas ref={ref} role="img" aria-label={label} className={smooth ? 'smooth' : undefined} />
      <div className="canvas-badge">{label}</div>
    </div>
  );
}

interface LoopCanvasProps {
  /** At least one frame, all of one size */
  frames: PixelBuffer[];
  /** Length of one turn */
  seconds: number;
  frame: PreviewFrame;
  label: string;
}

/** Plays frames in an endless loop. */
export function LoopCanvas({ frames, seconds, frame, label }: LoopCanvasProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let shown = -1;
    let request = 0;
    const tick = (now: number) => {
      // Taken from the clock, not counted, so a busy page skips frames instead of slowing down.
      const turn = (now / 1000 / seconds) % 1;
      const next = Math.min(frames.length - 1, Math.floor(turn * frames.length));
      if (next !== shown) paint(ref.current, frames[next]!);
      shown = next;
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [frames, seconds]);

  return (
    <div className="canvas-frame shows-alpha" style={getFrameStyle(frame)}>
      <canvas ref={ref} role="img" aria-label={label} />
      <div className="canvas-badge">{label}</div>
    </div>
  );
}

interface WipeCanvasProps {
  original: PixelBuffer;
  processed: PixelBuffer;
  wipePercent: number;
  frame: PreviewFrame;
  label: string;
}

export function WipeCanvas({ original, processed, wipePercent, frame, label }: WipeCanvasProps) {
  const origRef = useRef<HTMLCanvasElement | null>(null);
  const procRef = useRef<HTMLCanvasElement | null>(null);

  const isWiping = wipePercent > 0;
  // The "before" canvas only exists while wiping, so it is painted again each time it appears.
  useEffect(() => paint(origRef.current, original), [original, isWiping]);
  useEffect(() => paint(procRef.current, processed), [processed]);

  return (
    <div className="canvas-frame shows-alpha" style={getFrameStyle(frame)}>
      <canvas ref={procRef} role="img" aria-label={label} />
      {isWiping ? (
        <div className="wipe-overlay" style={{ width: `${wipePercent}%` }}>
          <canvas
            ref={origRef}
            style={{ width: `${10000 / wipePercent}%`, height: '100%' }}
          />
        </div>
      ) : null}
      <div className="canvas-badge">{label}</div>
    </div>
  );
}
