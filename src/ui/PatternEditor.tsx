import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { MAX_TONE, previewGrid } from '../core/algorithms/pattern';
import { renameCurrentItem } from '../core/book';
import {
  BUILTIN_PATTERNS,
  paintCell,
  PATTERN_SIZES,
  removeCurrentPattern,
  resizePattern,
} from '../core/patterns';
import { paint } from './CanvasViewport';
import { RenameField } from './RenameField';
import type { PatternStudio } from './usePatternBook';

/** Brush tones, lightest first */
const SHADES = Array.from({ length: 8 }, (_, i) => MAX_TONE - i * 9);

const PREVIEW_STEPS = 7;
const PREVIEW_TILE = 16;

const ARROWS: Record<string, [dx: number, dy: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const percent = (tone: number) => Math.round((tone / MAX_TONE) * 100);

function toneToCss(tone: number): string {
  const v = 10 + percent(tone) * 2.4;
  return `rgb(${v}, ${v}, ${v})`;
}

export function PatternEditor({ patterns }: { patterns: PatternStudio }) {
  const { book, grid, isSaved, canUndo, change, select, undo } = patterns;
  const { size, cells } = grid;
  const { current, custom } = book;
  const [brush, setBrush] = useState(MAX_TONE);
  const [isRenaming, setIsRenaming] = useState(false);
  /** The one square that the Tab key stops at */
  const [focusCell, setFocusCell] = useState(0);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  /** The stroke in progress: where it was last, and whether it has changed anything yet */
  const strokeRef = useRef<{ x: number; y: number; hasPainted: boolean } | null>(null);

  const preview = useMemo(() => previewGrid(grid, PREVIEW_STEPS, PREVIEW_TILE), [grid]);
  useEffect(() => paint(previewRef.current, preview), [preview]);

  const isCustom = custom.includes(current);
  const starts = BUILTIN_PATTERNS.filter((p) => p.size === size);
  const tabCell = Math.min(focusCell, cells.length - 1);

  const paintAt = (x: number, y: number) => {
    const stroke = strokeRef.current;
    const box = gridRef.current?.getBoundingClientRect();
    if (!stroke || !box) return;
    const col = Math.floor(((x - box.left) / box.width) * size);
    const row = Math.floor(((y - box.top) / box.height) * size);
    if (col < 0 || row < 0 || col >= size || row >= size) return;
    const index = row * size + col;
    if (!stroke.hasPainted && cells[index] === brush) return;
    change((b) => paintCell(b, index, brush), stroke.hasPainted);
    stroke.hasPainted = true;
  };

  const startStroke = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    strokeRef.current = { x: e.clientX, y: e.clientY, hasPainted: false };
    paintAt(e.clientX, e.clientY);
  };

  const continueStroke = (e: PointerEvent<HTMLDivElement>) => {
    const stroke = strokeRef.current;
    if (!stroke) return;
    // A fast stroke reports points several squares apart, so the line between them is filled in.
    const dx = e.clientX - stroke.x;
    const dy = e.clientY - stroke.y;
    const halfCell = e.currentTarget.clientWidth / size / 2;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / halfCell));
    for (let i = 1; i <= steps; i++) {
      paintAt(stroke.x + (dx * i) / steps, stroke.y + (dy * i) / steps);
    }
    stroke.x = e.clientX;
    stroke.y = e.clientY;
  };

  const endStroke = () => {
    strokeRef.current = null;
  };

  const moveFocus = (e: KeyboardEvent, index: number) => {
    const step = ARROWS[e.key];
    if (!step) return;
    e.preventDefault();
    const col = Math.max(0, Math.min(size - 1, (index % size) + step[0]));
    const row = Math.max(0, Math.min(size - 1, Math.floor(index / size) + step[1]));
    const next = gridRef.current?.children[row * size + col];
    if (next instanceof HTMLElement) next.focus();
  };

  return (
    <div className="pattern-editor">
      <div className="palette-row">
        {isRenaming ? (
          <RenameField
            name={current.name}
            label="Pattern name"
            onDone={(name) => {
              setIsRenaming(false);
              if (name === null || name.trim() === '' || name.trim() === current.name) return;
              change((b) => renameCurrentItem(b, name));
            }}
          />
        ) : (
          <select
            value={current.id}
            aria-label="Pattern"
            onChange={(e) => select(e.target.value)}
          >
            {custom.length > 0 ? (
              <optgroup label="Yours">
                {custom.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label="Starting Points">
              {starts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          </select>
        )}
        {isCustom && !isRenaming ? (
          <>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Rename pattern ${current.name}`}
              title="Rename this pattern"
              onClick={() => setIsRenaming(true)}
            >
              ✎
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Delete pattern ${current.name}`}
              title="Delete this pattern"
              onClick={() => change(removeCurrentPattern)}
            >
              ×
            </button>
          </>
        ) : null}
      </div>

      <div className="pattern-bench">
        <div
          ref={gridRef}
          className="pattern-grid"
          role="group"
          aria-label={`Pattern squares, ${size} by ${size}`}
          style={{ gridTemplateColumns: `repeat(${size}, 1fr)` }}
          onPointerDown={startStroke}
          onPointerMove={continueStroke}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
        >
          {cells.map((tone, i) => (
            <button
              key={i}
              type="button"
              tabIndex={i === tabCell ? 0 : -1}
              aria-label={`Row ${Math.floor(i / size) + 1}, column ${(i % size) + 1}: ${percent(tone)}% light`}
              style={{ background: toneToCss(tone) }}
              onFocus={() => setFocusCell(i)}
              onKeyDown={(e) => moveFocus(e, i)}
              onClick={(e) => {
                // Only Enter and Space: the pointer has already painted.
                if (e.detail === 0 && tone !== brush) change((b) => paintCell(b, i, brush));
              }}
            />
          ))}
        </div>
        <div className="pattern-shades" role="group" aria-label="Brush">
          {SHADES.map((tone) => (
            <button
              key={tone}
              type="button"
              className={tone === brush ? 'active' : undefined}
              aria-pressed={tone === brush}
              aria-label={`Paint ${percent(tone)}% light`}
              title={`${percent(tone)}% light`}
              style={{ background: toneToCss(tone) }}
              onClick={() => setBrush(tone)}
            />
          ))}
        </div>
        <div className="pattern-tools">
          {PATTERN_SIZES.map((n) => (
            <button
              key={n}
              type="button"
              className={`btn ${n === size ? 'active' : ''}`}
              aria-pressed={n === size}
              onClick={() => {
                if (n !== size) change((b) => resizePattern(b, n));
              }}
            >
              {n}×{n}
            </button>
          ))}
          <button type="button" className="btn" disabled={!canUndo} onClick={undo}>
            Undo
          </button>
        </div>
      </div>

      <canvas
        ref={previewRef}
        className="pattern-preview"
        role="img"
        aria-label="The pattern in shadows, midtones and highlights"
      />
      <div className="pattern-ends">
        <span>Shadows</span>
        <span>Highlights</span>
      </div>
      {!isSaved ? <p className="hint">This browser is not saving your patterns.</p> : null}
    </div>
  );
}
