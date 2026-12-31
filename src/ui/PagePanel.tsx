import { MAX_BORDER, PAGES, type PageId } from '../core/page';
import { Section } from './Section';
import { SliderRow } from './SliderRow';
import { BORDER_COLORS, type BorderColor, type PageStudio } from './usePage';

const COLOR_NAMES: Record<BorderColor, string> = {
  white: 'White paper',
  lightest: 'Lightest ink',
  darkest: 'Darkest ink',
};

interface PagePanelProps {
  page: PageStudio;
  /** Risograph borders are bare paper, so they have no color to pick */
  hasBorderColor: boolean;
}

export function PagePanel({ page, hasBorderColor }: PagePanelProps) {
  const { size, cropped, position, border } = page;
  const place = (start: string, end: string) =>
    position === 0.5 ? 'Center' : `${Math.round(Math.abs(position - 0.5) * 200)}% ${position < 0.5 ? start : end}`;
  return (
    <Section title="Page" status={size ? `${size.width}×${size.height}` : 'As is'}>
      <select
        aria-label="Page size"
        value={page.id}
        onChange={(e) => page.setId(e.target.value as PageId)}
      >
        {PAGES.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {page.id !== 'picture' ? (
        <div className="btn-row">
          {[false, true].map((isLandscape) => (
            <button
              key={String(isLandscape)}
              type="button"
              className={`btn ${page.isLandscape === isLandscape ? 'active' : ''}`}
              aria-pressed={page.isLandscape === isLandscape}
              onClick={() => page.setIsLandscape(isLandscape)}
            >
              {isLandscape ? 'Landscape' : 'Portrait'}
            </button>
          ))}
        </div>
      ) : null}
      {size && page.id !== 'picture' ? (
        <>
          <SliderRow
            label="Border"
            display={
              border === 0 ? 'None' : size.ppi ? `${(border / size.ppi).toFixed(2)} in` : `${border} px`
            }
            value={page.borderShare}
            min={0}
            max={MAX_BORDER}
            step={0.005}
            onChange={page.setBorderShare}
          />
          {border > 0 && hasBorderColor ? (
            <select
              aria-label="Border color"
              value={page.borderColor}
              onChange={(e) => page.setBorderColor(e.target.value as BorderColor)}
            >
              {BORDER_COLORS.map((c) => (
                <option key={c} value={c}>
                  {COLOR_NAMES[c]}
                </option>
              ))}
            </select>
          ) : null}
        </>
      ) : null}
      {cropped ? (
        <SliderRow
          label="Crop Position"
          display={cropped === 'sideways' ? place('left', 'right') : place('up', 'down')}
          value={position}
          min={0}
          max={1}
          step={0.05}
          onChange={page.setPosition}
        />
      ) : null}
      {size?.ppi ? (
        <p className="hint">
          PNG and SVG exports print at this size, at {size.ppi} pixels per inch.
        </p>
      ) : null}
    </Section>
  );
}
