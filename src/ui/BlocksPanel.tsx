import type { BlockSettings } from '../core/blocks';
import { SliderRow } from './SliderRow';

interface BlocksPanelProps {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  settings: BlockSettings;
  onChange: (settings: BlockSettings) => void;
}

const percent = (v: number) => `${Math.round(v * 100)}%`;

export function BlocksPanel({ enabled, onToggle, settings, onChange }: BlocksPanelProps) {
  const update = (patch: Partial<BlockSettings>) => onChange({ ...settings, ...patch });

  return (
    <>
      <label className="checkbox-row">
        <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
        <span>Break color into blocks</span>
      </label>
      {enabled ? (
        <>
          <SliderRow
            label="Block Size"
            display={`${settings.size}px`}
            min={2}
            max={40}
            step={2}
            value={settings.size}
            onChange={(size) => update({ size })}
          />
          <SliderRow
            label="Mixed Sizes"
            display={percent(settings.variety)}
            min={0}
            max={1}
            step={0.05}
            value={settings.variety}
            onChange={(variety) => update({ variety })}
          />
          <SliderRow
            label="Scatter"
            display={percent(settings.scatter)}
            min={0}
            max={1}
            step={0.05}
            value={settings.scatter}
            onChange={(scatter) => update({ scatter })}
          />
          <button
            type="button"
            className="btn"
            title="Arrange the blocks differently"
            onClick={() => update({ seed: settings.seed + 1 })}
          >
            Shuffle
          </button>
        </>
      ) : null}
    </>
  );
}
