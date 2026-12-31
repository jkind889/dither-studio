import { Section } from './Section';
import { SliderRow } from './SliderRow';
import type { DitherSettings } from './useDitherSettings';

interface GlowPanelProps {
  settings: DitherSettings;
  /** Shown while something glows */
  hint?: string;
}

export function GlowPanel({ settings: { glow, setGlow }, hint }: GlowPanelProps) {
  return (
    <Section title="Glow" status={glow > 0 ? 'On' : 'Off'}>
      <SliderRow
        label="Light from Lightest Ink"
        display={`${Math.round(glow * 100)}%`}
        value={glow}
        min={0}
        max={1}
        step={0.05}
        onChange={setGlow}
      />
      {hint && glow > 0 ? <p className="hint">{hint}</p> : null}
    </Section>
  );
}
