import { addPalette } from '../core/palettes';
import { GradientEditor } from './GradientEditor';
import { Section } from './Section';
import type { DitherSettings } from './useDitherSettings';

interface GradientPanelProps {
  settings: DitherSettings;
  /** Something else uses the gradient, so its colors show even while the map is off */
  isNeeded?: boolean;
  /** Offers to swap colors with the palette */
  usesInks?: boolean;
  onTurnOff?: () => void;
}

export function GradientPanel({
  settings,
  isNeeded = false,
  usesInks = true,
  onTurnOff,
}: GradientPanelProps) {
  const { gradientStops, setGradientStops, gradientEnabled, setGradientEnabled, palette } = settings;
  return (
    <Section title="Gradient Map" status={`${gradientStops.length} stops`}>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={gradientEnabled}
          onChange={(e) => {
            setGradientEnabled(e.target.checked);
            if (!e.target.checked) onTurnOff?.();
          }}
        />
        <span>Recolor tones before dithering</span>
      </label>
      {gradientEnabled || isNeeded ? (
        <GradientEditor
          stops={gradientStops}
          onChange={setGradientStops}
          inks={usesInks ? palette.hexes : undefined}
          onUseAsPalette={
            usesInks
              ? (hexes) => palette.switchTo((book) => addPalette(book, 'From gradient', hexes))
              : undefined
          }
        />
      ) : null}
    </Section>
  );
}
