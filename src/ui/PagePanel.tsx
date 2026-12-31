import { PAGES, type PageId } from '../core/page';
import { Section } from './Section';
import { SliderRow } from './SliderRow';
import type { PageStudio } from './usePage';

export function PagePanel({ page }: { page: PageStudio }) {
  const { size, cropped, position } = page;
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
