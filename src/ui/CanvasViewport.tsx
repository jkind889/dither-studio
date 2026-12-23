import { useEffect, useRef } from 'react';
import type { PixelBuffer } from '../core/types';

interface PixelCanvasProps {
  buffer: PixelBuffer;
  zoom: number | 'fit';
  label?: string;
}

export function PixelCanvas({ buffer, zoom, label }: PixelCanvasProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = buffer.width;
    canvas.height = buffer.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = new ImageData(
      new Uint8ClampedArray(buffer.data),
      buffer.width,
      buffer.height,
    );
    ctx.putImageData(img, 0, 0);
  }, [buffer]);

  const style =
    zoom === 'fit'
      ? { maxWidth: '100%', maxHeight: 'calc(100vh - 150px)', width: 'auto', height: 'auto' }
      : { width: `${buffer.width * zoom}px`, height: `${buffer.height * zoom}px` };

  return (
    <div className="canvas-frame">
      {label ? <div className="canvas-badge">{label}</div> : null}
      <canvas ref={ref} style={style} />
    </div>
  );
}

interface WipeCanvasProps {
  original: PixelBuffer;
  processed: PixelBuffer;
  wipePercent: number;
  zoom: number | 'fit';
  label: string;
}

export function WipeCanvas({
  original,
  processed,
  wipePercent,
  zoom,
  label,
}: WipeCanvasProps) {
  const origRef = useRef<HTMLCanvasElement | null>(null);
  const procRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const paint = (canvas: HTMLCanvasElement | null, buf: PixelBuffer) => {
      if (!canvas) return;
      canvas.width = buf.width;
      canvas.height = buf.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.putImageData(
        new ImageData(new Uint8ClampedArray(buf.data), buf.width, buf.height),
        0,
        0,
      );
    };
    paint(origRef.current, original);
    paint(procRef.current, processed);
  }, [original, processed]);

  const style =
    zoom === 'fit'
      ? {
          width: `${Math.min(760, processed.width * 1.4)}px`,
          maxWidth: '82vw',
          height: 'auto',
          aspectRatio: `${processed.width} / ${processed.height}`,
        }
      : {
          width: `${processed.width * zoom}px`,
          height: `${processed.height * zoom}px`,
        };

  return (
    <div className="canvas-frame" style={style}>
      <canvas
        ref={procRef}
        style={{ width: '100%', height: '100%' }}
      />
      {wipePercent > 0 ? (
        <div className="wipe-overlay" style={{ width: `${wipePercent}%` }}>
          <canvas
            ref={origRef}
            style={{
              width: `${10000 / Math.max(0.01, wipePercent)}%`,
              height: '100%',
            }}
          />
        </div>
      ) : null}
      <div className="canvas-badge">{label}</div>
    </div>
  );
}
