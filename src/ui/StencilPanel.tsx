import type { LatticeSettings, StencilShape, WordSettings } from '../core/stencil';
import { SliderRow } from './SliderRow';
import { STENCIL_FONTS, type StencilSettings } from './stencilMask';

interface StencilPanelProps {
  settings: StencilSettings;
  onChange: (settings: StencilSettings) => void;
  palette: string[];
}

const percent = (v: number) => `${Math.round(v * 100)}%`;

export function StencilPanel({ settings, onChange, palette }: StencilPanelProps) {
  const { shape, font, words, lattice, invert, paper } = settings;
  const update = (patch: Partial<StencilSettings>) => onChange({ ...settings, ...patch });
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
            maxLength={120}
            spellCheck={false}
            value={words.text}
            onChange={(e) => setWords({ text: e.target.value })}
          />
          {words.text.trim() === '' ? (
            <p className="hint">Type something to cut the picture into letters.</p>
          ) : null}
          <select
            value={font}
            aria-label="Lettering"
            onChange={(e) =>
              update({ font: STENCIL_FONTS.find((f) => f.id === e.target.value)!.id })
            }
          >
            {STENCIL_FONTS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <SliderRow
            label="Letter Size"
            display={percent(words.size)}
            min={0.2}
            max={2}
            step={0.05}
            value={words.size}
            onChange={(size) => setWords({ size })}
          />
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
              checked={words.fill}
              onChange={(e) => setWords({ fill: e.target.checked })}
            />
            <span>Stretch lines to fill</span>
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
