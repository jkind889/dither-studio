import { useRef, useState } from 'react';
import { rgbToHex } from '../core/color';
import {
  MAX_GRADIENT_STOPS,
  MIN_GRADIENT_STOPS,
  reverseStops,
  sampleGradient,
  sortStops,
  stopsFromInks,
  type GradientStop,
} from '../core/gradientMap';
import { ColorField } from './ColorField';

interface GradientEditorProps {
  stops: GradientStop[];
  onChange: (stops: GradientStop[]) => void;
  /** Copies the stop colors, darkest tone first, into the ink palette */
  onUseAsPalette?: (hexes: string[]) => void;
  /** The ink palette, offered as a gradient */
  inks?: string[];
}

let createdStops = 0;

const toPosition = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 100) / 100;

export function GradientEditor({ stops, onChange, onUseAsPalette, inks }: GradientEditorProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const sorted = sortStops(stops);
  const selected = stops.find((s) => s.id === selectedId) ?? sorted[0]!;

  const update = (id: string, patch: Partial<GradientStop>) =>
    onChange(stops.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  const positionAt = (clientX: number) => {
    const rect = trackRef.current!.getBoundingClientRect();
    return toPosition((clientX - rect.left) / rect.width);
  };

  const addStop = (position: number) => {
    if (stops.length >= MAX_GRADIENT_STOPS) return;
    const id = `stop-${++createdStops}`;
    onChange([...stops, { id, position, hex: rgbToHex(sampleGradient(stops, position)) }]);
    setSelectedId(id);
  };

  /** Splits the widest gap, so repeated clicks keep spreading stops out. */
  const addStopInWidestGap = () => {
    const edges = [0, ...sorted.map((s) => s.position), 1];
    let at = 0;
    let widest = 0;
    for (let i = 1; i < edges.length; i++) {
      const gap = edges[i]! - edges[i - 1]!;
      if (gap > widest) {
        widest = gap;
        at = (edges[i]! + edges[i - 1]!) / 2;
      }
    }
    addStop(toPosition(at));
  };

  const inkStops = inks ? stopsFromInks(inks) : null;
  const percent = Math.round(selected.position * 100);

  return (
    <div className="gradient-editor">
      <div className="gradient-ends" aria-hidden="true">
        <span>Shadow</span>
        <span>Highlight</span>
      </div>
      <div
        ref={trackRef}
        className="gradient-track"
        title="Click to add a color stop"
        style={{
          backgroundImage: `linear-gradient(in oklab to right, ${sorted
            .map((s) => `${s.hex} ${s.position * 100}%`)
            .join(', ')})`,
        }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) addStop(positionAt(e.clientX));
        }}
      >
        {stops.map((s) => (
          <button
            key={s.id}
            type="button"
            role="slider"
            className={`gradient-stop ${s.id === selected.id ? 'active' : ''}`}
            style={{ left: `${s.position * 100}%`, background: s.hex }}
            aria-label={`Color stop ${s.hex}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(s.position * 100)}
            onFocus={() => setSelectedId(s.id)}
            onPointerDown={(e) => {
              setSelectedId(s.id);
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const position = positionAt(e.clientX);
              if (position !== s.position) update(s.id, { position });
            }}
            onKeyDown={(e) => {
              const step =
                e.key === 'ArrowLeft' || e.key === 'ArrowDown'
                  ? -0.01
                  : e.key === 'ArrowRight' || e.key === 'ArrowUp'
                    ? 0.01
                    : 0;
              if (!step) return;
              e.preventDefault();
              update(s.id, { position: toPosition(s.position + step * (e.shiftKey ? 10 : 1)) });
            }}
          />
        ))}
      </div>

      <div className="gradient-selected">
        <ColorField
          key={selected.id}
          value={selected.hex}
          label="Stop color"
          onChange={(hex) => update(selected.id, { hex })}
        />
        <span className="control-value">at {percent}%</span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Remove selected stop"
          title="Remove selected stop"
          disabled={stops.length <= MIN_GRADIENT_STOPS}
          onClick={() => onChange(stops.filter((s) => s.id !== selected.id))}
        >
          ×
        </button>
      </div>

      <div className="btn-row" style={{ flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn"
          disabled={stops.length >= MAX_GRADIENT_STOPS}
          onClick={addStopInWidestGap}
        >
          + Stop
        </button>
        <button type="button" className="btn" onClick={() => onChange(reverseStops(stops))}>
          Reverse
        </button>
        {inks ? (
          <button
            type="button"
            className="btn"
            disabled={!inkStops}
            title={
              inkStops
                ? 'Replace the stops with the ink palette, each ink at its own lightness'
                : `A gradient holds at most ${MAX_GRADIENT_STOPS} colors`
            }
            onClick={() => inkStops && onChange(inkStops)}
          >
            From inks
          </button>
        ) : null}
        {onUseAsPalette ? (
          <button
            type="button"
            className="btn"
            title="Replace the ink palette with these colors"
            onClick={() => onUseAsPalette(sorted.map((s) => s.hex))}
          >
            Use as inks
          </button>
        ) : null}
      </div>
    </div>
  );
}
