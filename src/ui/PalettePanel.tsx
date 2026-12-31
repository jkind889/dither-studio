import { useRef, useState, type ReactNode } from 'react';
import { BUILTIN_PALETTES, MAX_INKS, MIN_INKS } from '../core/color';
import { selectPalette, suggestInk } from '../core/palettes';
import type { PixelBuffer } from '../core/types';
import { ColorField } from './ColorField';
import { RenameField } from './RenameField';
import { Section } from './Section';
import type { PaletteEditor } from './usePaletteEditor';

interface PalettePanelProps {
  palette: PaletteEditor;
  /** What colors are extracted from. Null turns the button off, leaving it out removes it. */
  picture?: PixelBuffer | null;
  /** Receives an .ACO file */
  onImport: (file: File) => void;
  /** Extra settings about single inks */
  children?: ReactNode;
}

export function PalettePanel({ palette, picture, onImport, children }: PalettePanelProps) {
  const { book, hexes } = palette;
  const [isRenamingPalette, setIsRenamingPalette] = useState(false);
  const acoInputRef = useRef<HTMLInputElement | null>(null);
  return (
    <Section title="Palette" status={`${hexes.length} inks`}>
      <div className="palette-row">
        {isRenamingPalette ? (
          <RenameField
            name={book.current.name}
            label="Palette name"
            onDone={(name) => {
              setIsRenamingPalette(false);
              if (name !== null) palette.rename(name);
            }}
          />
        ) : (
          <select
            value={book.current.id}
            aria-label="Palette"
            onChange={(e) => {
              const id = e.target.value;
              palette.switchTo((b) => selectPalette(b, id));
            }}
          >
            {book.custom.length > 0 ? (
              <optgroup label="Yours">
                {book.custom.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label="Presets">
              {BUILTIN_PALETTES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          </select>
        )}
        {book.custom.includes(book.current) && !isRenamingPalette ? (
          <>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Rename palette ${book.current.name}`}
              title="Rename this palette"
              onClick={() => setIsRenamingPalette(true)}
            >
              ✎
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Delete palette ${book.current.name}`}
              title="Delete this palette"
              onClick={palette.deleteCurrent}
            >
              ×
            </button>
          </>
        ) : null}
      </div>
      {!palette.isSaved ? (
        <p className="hint">
          This browser is not saving your palettes. Export an .ACO to keep one.
        </p>
      ) : null}
      {palette.notice ? (
        <p className="hint" role="status" style={{ color: 'var(--accent)' }}>
          {palette.notice}
          {palette.canUndo ? (
            <>
              {' '}
              <button
                type="button"
                className="link-btn"
                onClick={palette.undoDelete}
              >
                Undo
              </button>
            </>
          ) : null}
        </p>
      ) : null}

      <div className="ink-grid">
        {hexes.map((hex, i) => (
          <div className="ink-item" key={i}>
            <ColorField
              value={hex}
              label={`Ink ${i + 1}`}
              onChange={(next) =>
                palette.editInks((colors) => colors.map((c, idx) => (idx === i ? next : c)))
              }
            />
            {hexes.length > MIN_INKS ? (
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove ink ${i + 1}`}
                title="Remove ink"
                onClick={() => palette.removeInk(i)}
              >
                ×
              </button>
            ) : null}
          </div>
        ))}
        {hexes.length < MAX_INKS ? (
          <button
            type="button"
            className="btn"
            onClick={() => palette.editInks((colors) => [...colors, suggestInk(colors)])}
          >
            + Ink
          </button>
        ) : null}
      </div>

      {children}

      {picture !== undefined ? (
        <div className="btn-row">
          <button
            type="button"
            className="btn"
            disabled={!picture}
            title="Extract perceptual OKLab k-means++ palette from the current image"
            onClick={() => {
              if (picture) palette.extractFrom(picture);
            }}
          >
            Auto Extract (OKLab)
          </button>
          <select
            className="extract-count"
            value={palette.extractCount}
            disabled={!picture}
            aria-label="Number of colors to extract"
            title="Number of colors to extract"
            onChange={(e) => palette.setExtractCount(Number(e.target.value))}
          >
            {Array.from({ length: MAX_INKS - MIN_INKS + 1 }, (_, i) => (
              <option key={i} value={i + MIN_INKS}>
                {i + MIN_INKS}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="btn-row">
        <button
          type="button"
          className="btn"
          style={{ flex: 1 }}
          title="Import Adobe Photoshop .ACO color swatch palette"
          onClick={() => acoInputRef.current?.click()}
        >
          Import .ACO
        </button>
        <button
          type="button"
          className="btn"
          style={{ flex: 1 }}
          title="Export current palette as Adobe Photoshop .ACO swatches"
          onClick={palette.exportAco}
        >
          Export .ACO
        </button>
      </div>
      <input
        ref={acoInputRef}
        type="file"
        accept=".aco"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImport(f);
          e.target.value = '';
        }}
      />
    </Section>
  );
}
