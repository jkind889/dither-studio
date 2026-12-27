import { LOOP_FRAME_COUNT, LOOP_MOTIONS, supportsMotion, type LoopMotion } from '../core/loop';
import type { AlgorithmId } from '../core/types';
import type { LoopRenderState } from './useLoopRender';

interface MotionPanelProps {
  motion: LoopMotion | null;
  onMotionChange: (motion: LoopMotion | null) => void;
  algorithm: AlgorithmId;
  /** Length of one turn */
  seconds: number;
  onSecondsChange: (seconds: number) => void;
  render: LoopRenderState;
  /** Whether GIF encoding is under way */
  isExporting: boolean;
  onExport: () => void;
  /** Shown because a GIF is saved without transparency */
  hasTransparentInk: boolean;
}

export function MotionPanel({
  motion,
  onMotionChange,
  algorithm,
  seconds,
  onSecondsChange,
  render,
  isExporting,
  onExport,
  hasTransparentInk,
}: MotionPanelProps) {
  const { loop, progress, error } = render;
  const isPossible = motion !== null && supportsMotion(motion, algorithm);

  return (
    <>
      <select
        value={motion ?? 'off'}
        aria-label="Motion"
        onChange={(e) => {
          onMotionChange(LOOP_MOTIONS.find((m) => m.id === e.target.value)?.id ?? null);
        }}
      >
        <option value="off">Still</option>
        {LOOP_MOTIONS.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>

      {motion ? (
        <p className="hint">
          {isPossible
            ? LOOP_MOTIONS.find((m) => m.id === motion)!.summary
            : 'This engine has no repeating pattern to slide. Try Halftone, Bayer or Painted Pattern.'}
        </p>
      ) : null}

      {isPossible ? (
        <>
          <div className="control-row">
            <div className="control-label">
              <span>Loop Length</span>
              <span className="control-value">{seconds.toFixed(1)}s</span>
            </div>
            <input
              type="range"
              min={1}
              max={6}
              step={0.5}
              value={seconds}
              aria-label="Loop length in seconds"
              onChange={(e) => onSecondsChange(Number(e.target.value))}
            />
          </div>
          <div className="control-label">
            <span>Pixels Changing per Frame</span>
            <span className="control-value">
              {loop ? `${(loop.shimmer * 100).toFixed(1)}%` : `${progress}/${LOOP_FRAME_COUNT}`}
            </span>
          </div>
          <button
            type="button"
            className="btn"
            disabled={!loop || isExporting}
            onClick={onExport}
          >
            {isExporting ? 'Saving GIF' : 'Export Loop GIF'}
          </button>
          {hasTransparentInk ? (
            <p className="hint">The GIF shows white wherever this picture is transparent.</p>
          ) : null}
        </>
      ) : null}
      {error ? (
        <p className="hint" style={{ color: 'var(--accent)' }}>
          Could not render the loop: {error}
        </p>
      ) : null}
    </>
  );
}
