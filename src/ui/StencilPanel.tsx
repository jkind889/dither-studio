import type { Dispatch, SetStateAction } from 'react';
import type { Margins, WordDirection, WordSettings } from '../core/lettering';
import type { LatticeSettings, StencilShape } from '../core/stencil';
import { FontPicker } from './FontPicker';
import { SliderRow } from './SliderRow';
import { canSpaceLetters, type StencilSettings } from './stencilMask';

interface StencilPanelProps {
  settings: StencilSettings;
  onChange: Dispatch<SetStateAction<StencilSettings>>;
  palette: string[];
}

const DIRECTIONS: { id: WordDirection; name: string }[] = [
  { id: 'across', name: 'Horizontal' },
  { id: 'stacked', name: 'Vertical, stacked letters' },
  { id: 'down', name: 'Vertical, reading down' },
  { id: 'up', name: 'Vertical, reading up' },
];

const SIDES: { id: keyof Margins; name: string }[] = [
  { id: 'top', name: 'Top' },
  { id: 'bottom', name: 'Bottom' },
  { id: 'left', name: 'Left' },
  { id: 'right', name: 'Right' },
];

const percent = (v: number) => `${Math.round(v * 100)}%`;

export function StencilPanel({ settings, onChange, palette }: StencilPanelProps) {
  const { shape, font, words, lattice, invert, paper } = settings;
  // Fonts arrive late, so patches go onto the settings of that moment.
  const update = (patch: Partial<StencilSettings>) => onChange((s) => ({ ...s, ...patch }));
  const setWords = (patch: Partial<WordSettings>) => update({ words: { ...words, ...patch } });
  const setLattice = (patch: Partial<LatticeSettings>) =>
    update({ lattice: { ...lattice, ...patch } });

  return (
    <>
      <select
        value={shape ?? 'off'}
        aria-label="Stencil shape"
        onChange={(e) => {
          const { value } = e.target;
          update({ shape: value === 'off' ? null : (value as StencilShape) });
        }}
      >
        <option value="off">Whole picture</option>
        <option value="words">Words</option>
        <option value="lattice">Lattice</option>
      </select>

      {shape === 'words' ? (
        <>
          <textarea
            className="stencil-text"
            aria-label="Stencil words"
            rows={3}
            maxLength={300}
            spellCheck={false}
            value={words.text}
            onChange={(e) => setWords({ text: e.target.value })}
          />
          {words.text.trim() === '' ? (
            <p className="hint">Type something to cut the picture into letters.</p>
          ) : null}
          <FontPicker font={font} onChange={(next) => update({ font: next })} />
          <select
            value={words.direction}
            aria-label="Text direction"
            onChange={(e) => setWords({ direction: e.target.value as WordDirection })}
          >
            {DIRECTIONS.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <div className="field-pair">
            <select
              value={words.alignX}
              aria-label="Horizontal position"
              onChange={(e) => setWords({ alignX: Number(e.target.value) })}
            >
              <option value={0}>Left</option>
              <option value={0.5}>Center</option>
              <option value={1}>Right</option>
            </select>
            <select
              value={words.alignY}
              aria-label="Vertical position"
              onChange={(e) => setWords({ alignY: Number(e.target.value) })}
            >
              <option value={0}>Top</option>
              <option value={0.5}>Middle</option>
              <option value={1}>Bottom</option>
            </select>
          </div>
          <SliderRow
            label="Letter Size"
            display={percent(words.size)}
            min={0.2}
            max={2}
            step={0.05}
            value={words.size}
            onChange={(size) => setWords({ size })}
          />
          {words.direction === 'stacked' || canSpaceLetters() ? (
            <SliderRow
              label="Letter Spacing"
              display={percent(words.letterSpacing)}
              min={-0.1}
              max={1}
              step={0.01}
              value={words.letterSpacing}
              onChange={(letterSpacing) => setWords({ letterSpacing })}
            />
          ) : null}
          <SliderRow
            label="Line Spacing"
            display={percent(words.lineSpacing)}
            min={-0.3}
            max={1.5}
            step={0.01}
            value={words.lineSpacing}
            onChange={(lineSpacing) => setWords({ lineSpacing })}
          />
          <SliderRow
            label="Indent"
            display={percent(words.indent)}
            min={0}
            max={0.25}
            step={0.01}
            value={words.indent}
            onChange={(indent) => setWords({ indent })}
          />
          <p className="hint">Start a line with spaces to indent it by this much per space.</p>
          <div className="field-pair">
            {SIDES.map(({ id, name }) => (
              <SliderRow
                key={id}
                label={`${name} Margin`}
                display={percent(words.margins[id])}
                min={0}
                max={0.45}
                step={0.01}
                value={words.margins[id]}
                onChange={(v) => setWords({ margins: { ...words.margins, [id]: v } })}
              />
            ))}
          </div>
          <SliderRow
            label="Slant"
            display={`${words.slant}°`}
            min={-40}
            max={40}
            step={1}
            value={words.slant}
            onChange={(slant) => setWords({ slant })}
          />
          <SliderRow
            label="Letter Pixels"
            display={words.chunk === 1 ? 'Smooth' : `${words.chunk}px`}
            min={1}
            max={12}
            step={1}
            value={words.chunk}
            onChange={(chunk) => setWords({ chunk })}
          />
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={words.direction === 'stacked' ? words.fillStacked : words.fill}
              onChange={(e) =>
                setWords(
                  words.direction === 'stacked'
                    ? { fillStacked: e.target.checked }
                    : { fill: e.target.checked },
                )
              }
            />
            <span>
                {words.direction === 'stacked' ? 'Stretch letters to fill' : 'Stretch lines to fill'}
              </span>
          </label>
        </>
      ) : null}

      {shape === 'lattice' ? (
        <>
          <SliderRow
            label="Holes Across"
            display={String(lattice.across)}
            min={2}
            max={40}
            step={1}
            value={lattice.across}
            onChange={(across) => setLattice({ across })}
          />
          <SliderRow
            label="Squareness"
            display={lattice.squareness.toFixed(1)}
            min={1.2}
            max={6}
            step={0.1}
            value={lattice.squareness}
            onChange={(squareness) => setLattice({ squareness })}
          />
          <SliderRow
            label="Thickness"
            display={percent(lattice.thickness)}
            min={0}
            max={1}
            step={0.05}
            value={lattice.thickness}
            onChange={(thickness) => setLattice({ thickness })}
          />
          <SliderRow
            label="Variety"
            display={percent(lattice.variety)}
            min={0}
            max={1}
            step={0.05}
            value={lattice.variety}
            onChange={(variety) => setLattice({ variety })}
          />
        </>
      ) : null}

      {shape ? (
        <>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={invert}
              onChange={(e) => update({ invert: e.target.checked })}
            />
            <span>Swap ink and paper</span>
          </label>
          <div className="control-row">
            <label className="control-label" htmlFor="stencil-paper">
              <span>Paper</span>
            </label>
            <select
              id="stencil-paper"
              value={paper ?? 'auto'}
              onChange={(e) =>
                update({ paper: e.target.value === 'auto' ? null : Number(e.target.value) })
              }
            >
              <option value="auto">Lightest ink</option>
              {palette.map((hex, i) => (
                <option key={i} value={i}>
                  Ink {i + 1} · {hex}
                </option>
              ))}
            </select>
          </div>
        </>
      ) : null}
    </>
  );
}
