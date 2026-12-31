import type { ReactNode } from 'react';
import { ALGORITHMS, getAlgorithmMeta, supportsInkMixing } from '../core/algorithms';
import { HALFTONE_SHAPES, type HalftoneSpotShape } from '../core/algorithms/halftoneShapes';
import type { AlgorithmId } from '../core/types';
import { PatternEditor } from './PatternEditor';
import { Section } from './Section';
import type { DitherSettings } from './useDitherSettings';

const SERPENTINE_ALGORITHMS = new Set<AlgorithmId>([
  'atkinson',
  'floyd-steinberg',
  'stucki',
  'jarvis-judice-ninke',
]);

const LUMINANCE_ONLY_ALGORITHMS = new Set<AlgorithmId>(['halftone', 'voronoi-stipple']);

interface EnginePanelProps {
  settings: DitherSettings;
  /** Another engine to compare with. It shares every other setting. */
  second?: { algorithm: AlgorithmId; onChange: (algorithm: AlgorithmId) => void } | null;
  /** Extra actions for the engine in use */
  children?: ReactNode;
}

export function EnginePanel({ settings, second, children }: EnginePanelProps) {
  const {
    algorithm,
    setAlgorithm,
    strength,
    setStrength,
    patterns,
    halftoneShape,
    setHalftoneShape,
    halftoneCellSize,
    setHalftoneCellSize,
    halftoneAngle,
    setHalftoneAngle,
    useOklab,
    setUseOklab,
    mixInks,
    setMixInks,
    serpentine,
    setSerpentine,
  } = settings;
  return (
    <Section title="Algorithm" status={getAlgorithmMeta(algorithm).family}>
      <div className="control-row">
        <label className="control-label" htmlFor="algo-a">
          <span>{second ? 'Left (A)' : 'Engine'}</span>
        </label>
        <select
          id="algo-a"
          value={algorithm}
          onChange={(e) => setAlgorithm(e.target.value as AlgorithmId)}
        >
          {ALGORITHMS.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <p className="hint">{getAlgorithmMeta(algorithm).summary}</p>
      </div>

      {second ? (
        <div className="control-row">
          <label className="control-label" htmlFor="algo-b">
            <span>Right (B)</span>
          </label>
          <select
            id="algo-b"
            value={second.algorithm}
            onChange={(e) =>
              second.onChange(e.target.value as AlgorithmId)
            }
          >
            {ALGORITHMS.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="control-row">
        <div className="control-label">
          <span>Dither Strength</span>
          <span className="control-value">{strength.toFixed(2)}</span>
        </div>
        <input
          type="range"
          min={0.1}
          max={1.8}
          step={0.05}
          value={strength}
          onChange={(e) => setStrength(Number(e.target.value))}
        />
      </div>

      {algorithm === 'pattern' || (second && second.algorithm === 'pattern') ? (
        <PatternEditor patterns={patterns} />
      ) : null}

      {(algorithm === 'halftone' ||
        (second && second.algorithm === 'halftone')) && (
        <>
          <div className="control-row">
            <label className="control-label" htmlFor="halftone-shape">
              <span>Spot Shape</span>
            </label>
            <select
              id="halftone-shape"
              value={halftoneShape}
              onChange={(e) =>
                setHalftoneShape(e.target.value as HalftoneSpotShape)
              }
            >
              {HALFTONE_SHAPES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="control-row">
            <div className="control-label">
              <span>Halftone Cell Size</span>
              <span className="control-value">{halftoneCellSize}px</span>
            </div>
            <input
              type="range"
              min={2}
              max={18}
              step={1}
              value={halftoneCellSize}
              onChange={(e) =>
                setHalftoneCellSize(Number(e.target.value))
              }
            />
          </div>
          <div className="control-row">
            <div className="control-label">
              <span>Screen Angle</span>
              <span className="control-value">{halftoneAngle}°</span>
            </div>
            <input
              type="range"
              min={0}
              max={90}
              step={1}
              value={halftoneAngle}
              onChange={(e) => setHalftoneAngle(Number(e.target.value))}
            />
          </div>
        </>
      )}

      {children}

      {(!LUMINANCE_ONLY_ALGORITHMS.has(algorithm) ||
        (second && !LUMINANCE_ONLY_ALGORITHMS.has(second.algorithm))) && (
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={useOklab}
            onChange={(e) => setUseOklab(e.target.checked)}
          />
          <span>Perceptual OKLab matching</span>
        </label>
      )}

      {(supportsInkMixing(algorithm) ||
        (second && supportsInkMixing(second.algorithm))) && (
        <>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={mixInks}
              onChange={(e) => setMixInks(e.target.checked)}
            />
            <span>Mix inks</span>
          </label>
          <p className="hint">
            Plans a blend of inks for every color, for truer hues (Knoll dithering).
          </p>
        </>
      )}

      {(SERPENTINE_ALGORITHMS.has(algorithm) ||
        (second && SERPENTINE_ALGORITHMS.has(second.algorithm))) && (
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={serpentine}
            onChange={(e) => setSerpentine(e.target.checked)}
          />
          <span>Serpentine scan (error diffusion)</span>
        </label>
      )}
    </Section>
  );
}
