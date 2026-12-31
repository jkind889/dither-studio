import type { MotionLightSettings } from '../core/media/motionLight';
import { Section } from '../ui/Section';
import { SliderRow } from '../ui/SliderRow';

interface MotionLightPanelProps {
  settings: MotionLightSettings;
  onChange: (settings: MotionLightSettings) => void;
}

export function MotionLightPanel({ settings, onChange }: MotionLightPanelProps) {
  return (
    <Section title="Motion Light" status={settings.amount > 0 ? 'On' : 'Off'}>
      <SliderRow
        label="Light from Movement"
        display={settings.amount > 0 ? `${settings.amount}×` : 'Off'}
        value={settings.amount}
        min={0}
        max={20}
        step={1}
        onChange={(amount) => onChange({ ...settings, amount })}
      />
      {settings.amount > 0 ? (
        <>
          <SliderRow
            label="Trail"
            display={`${settings.trail.toFixed(2)}s`}
            value={settings.trail}
            min={0.05}
            max={1.5}
            step={0.05}
            onChange={(trail) => onChange({ ...settings, trail })}
          />
          <SliderRow
            label="Still Scene"
            display={`${Math.round(settings.background * 100)}%`}
            value={settings.background}
            min={0}
            max={1}
            step={0.05}
            onChange={(background) => onChange({ ...settings, background })}
          />
        </>
      ) : null}
      <p className="hint">Lights up whatever just got brighter. Needs a steady camera.</p>
    </Section>
  );
}
