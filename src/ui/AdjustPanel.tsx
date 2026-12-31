import { MAX_RADIUS, MIN_RADIUS } from '../core/enhance';
import { Section } from './Section';
import { SliderRow } from './SliderRow';
import type { DitherSettings } from './useDitherSettings';

interface AdjustPanelProps {
  settings: DitherSettings;
  /** Size of the dithered picture, 0 while there is none */
  width: number;
  height: number;
  /** Exported pixels per dot on a page of a fixed size, which can also have finer dots */
  dot?: { cell: number; ppi: number | null } | null;
}

const MM_PER_INCH = 25.4;
const SCALES = [1, 2, 3, 4, 5, 6];
const FINE_SCALES = [0.5, ...SCALES];

/** Corrections to the picture before it is dithered */
export function AdjustPanel({ settings, width, height, dot }: AdjustPanelProps) {
  const {
    preprocess,
    setPreprocess,
    sharpenAmount,
    setSharpenAmount,
    sharpenRadius,
    setSharpenRadius,
    sCurve,
    setSCurve,
  } = settings;
  const scales = dot ? FINE_SCALES : SCALES;
  const scale = dot ? preprocess.pixelScale : Math.max(1, preprocess.pixelScale);
  const dotSize = !dot
    ? ''
    : dot.ppi
      ? ` · ${((dot.cell / dot.ppi) * MM_PER_INCH).toFixed(1)} mm`
      : ` · ${dot.cell} px`;
  const scaleLabel = `${scale === 0.5 ? '½' : scale}×${dotSize}`;
  return (
    <Section title="Pre-Process" status={width > 0 ? `${width}×${height}` : 'No picture'}>
      <div className="control-row">
        <div className="control-label">
          <span>Pixel Scale</span>
          <span className="control-value">
            {scaleLabel}
          </span>
        </div>
        <input
          type="range"
          aria-label="Pixel Scale"
          aria-valuetext={scaleLabel}
          min={0}
          max={scales.length - 1}
          step={1}
          value={Math.max(0, scales.indexOf(scale))}
          onChange={(e) =>
            setPreprocess((p) => ({
              ...p,
              pixelScale: scales[Number(e.target.value)] ?? p.pixelScale,
            }))
          }
        />
      </div>

      <div className="control-row">
        <div className="control-label">
          <span>Contrast</span>
          <span className="control-value">{preprocess.contrast}</span>
        </div>
        <input
          type="range"
          min={-80}
          max={100}
          step={2}
          value={preprocess.contrast}
          onChange={(e) =>
            setPreprocess((p) => ({
              ...p,
              contrast: Number(e.target.value),
            }))
          }
        />
      </div>

      <div className="control-row">
        <div className="control-label">
          <span>Brightness</span>
          <span className="control-value">{preprocess.brightness}</span>
        </div>
        <input
          type="range"
          min={-80}
          max={80}
          step={2}
          value={preprocess.brightness}
          onChange={(e) =>
            setPreprocess((p) => ({
              ...p,
              brightness: Number(e.target.value),
            }))
          }
        />
      </div>

      <div className="control-row">
        <div className="control-label">
          <span>Gamma</span>
          <span className="control-value">{preprocess.gamma.toFixed(2)}</span>
        </div>
        <input
          type="range"
          min={0.4}
          max={2.4}
          step={0.05}
          value={preprocess.gamma}
          onChange={(e) =>
            setPreprocess((p) => ({ ...p, gamma: Number(e.target.value) }))
          }
        />
      </div>

      <div className="control-row">
        <div className="control-label">
          <span>Edge Sharpen</span>
          <span className="control-value">{sharpenAmount.toFixed(2)}</span>
        </div>
        <input
          type="range"
          min={0}
          max={1.5}
          step={0.05}
          value={sharpenAmount}
          onChange={(e) => setSharpenAmount(Number(e.target.value))}
        />
      </div>

      {sharpenAmount > 0 ? (
        <SliderRow
          label="Sharpen Size"
          display={`${sharpenRadius}px`}
          value={sharpenRadius}
          min={MIN_RADIUS}
          max={MAX_RADIUS}
          step={1}
          onChange={setSharpenRadius}
        />
      ) : null}

      <div className="control-row">
        <div className="control-label">
          <span>S-Curve Tone</span>
          <span className="control-value">{sCurve.toFixed(2)}</span>
        </div>
        <input
          type="range"
          min={-1}
          max={1}
          step={0.05}
          value={sCurve}
          onChange={(e) => setSCurve(Number(e.target.value))}
        />
      </div>

      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={preprocess.grayscale}
          onChange={(e) =>
            setPreprocess((p) => ({ ...p, grayscale: e.target.checked }))
          }
        />
        <span>Pre-convert to monochrome</span>
      </label>
    </Section>
  );
}
