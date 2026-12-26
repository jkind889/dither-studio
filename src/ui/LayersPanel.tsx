import {
  BLEND_MODES,
  MAX_LAYERS,
  moveLayer,
  type BlendMode,
  type LayerKind,
  type StudioLayer,
} from '../core/layers';
import { ColorField } from './ColorField';

interface LayersPanelProps {
  /** Bottom layer first. The panel lists them top first, as they stack on screen. */
  layers: StudioLayer[];
  onChange: (layers: StudioLayer[]) => void;
  /** Name of the layer holding the studio's own output */
  outputName: string;
}

const KIND_NAMES: Record<Exclude<LayerKind, 'dither'>, string> = {
  color: 'Color',
  photo: 'Photo',
  gradient: 'Gradient',
};

/** Starting points that change the picture without covering it */
const NEW_LAYERS: Record<Exclude<LayerKind, 'dither'>, Pick<StudioLayer, 'blend' | 'opacity'>> = {
  color: { blend: 'multiply', opacity: 1 },
  photo: { blend: 'overlay', opacity: 0.6 },
  gradient: { blend: 'soft-light', opacity: 1 },
};

let createdLayers = 0;

export function LayersPanel({ layers, onChange, outputName }: LayersPanelProps) {
  const update = (id: string, patch: Partial<StudioLayer>) =>
    onChange(layers.map((l) => (l.id === id ? { ...l, ...patch } : l)));

  return (
    <>
      <ol className="layer-list">
        {[...layers].reverse().map((layer, fromTop) => {
          const name = layer.kind === 'dither' ? outputName : KIND_NAMES[layer.kind];
          const percent = Math.round(layer.opacity * 100);
          return (
            <li key={layer.id} className={`layer-card ${layer.visible ? '' : 'is-hidden'}`}>
              <div className="layer-head">
                <label className="checkbox-row layer-name">
                  <input
                    type="checkbox"
                    checked={layer.visible}
                    aria-label={`Show ${name} layer`}
                    onChange={(e) => update(layer.id, { visible: e.target.checked })}
                  />
                  <span>{name}</span>
                </label>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Move ${name} layer up`}
                  title="Move up"
                  disabled={fromTop === 0}
                  onClick={() => onChange(moveLayer(layers, layer.id, 1))}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Move ${name} layer down`}
                  title="Move down"
                  disabled={fromTop === layers.length - 1}
                  onClick={() => onChange(moveLayer(layers, layer.id, -1))}
                >
                  ↓
                </button>
                {layer.kind !== 'dither' ? (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Delete ${name} layer`}
                    title="Delete layer"
                    onClick={() => onChange(layers.filter((l) => l.id !== layer.id))}
                  >
                    ×
                  </button>
                ) : null}
              </div>
              {layer.kind === 'color' ? (
                <ColorField
                  value={layer.hex}
                  label="Layer color"
                  onChange={(hex) => update(layer.id, { hex })}
                />
              ) : null}
              <div className="layer-mix">
                <select
                  value={layer.blend}
                  aria-label={`${name} blend mode`}
                  onChange={(e) => update(layer.id, { blend: e.target.value as BlendMode })}
                >
                  {BLEND_MODES.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={percent}
                  aria-label={`${name} opacity`}
                  onChange={(e) => update(layer.id, { opacity: Number(e.target.value) / 100 })}
                />
                <span className="control-value">{percent}%</span>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="btn-row">
        {(['color', 'photo', 'gradient'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            className="btn"
            disabled={layers.length >= MAX_LAYERS}
            onClick={() =>
              onChange([
                ...layers,
                {
                  id: `layer-${++createdLayers}`,
                  kind,
                  visible: true,
                  hex: '#ffed00',
                  ...NEW_LAYERS[kind],
                },
              ])
            }
          >
            + {KIND_NAMES[kind]}
          </button>
        ))}
      </div>
    </>
  );
}
