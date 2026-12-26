import { useState } from 'react';

interface ColorFieldProps {
  value: string;
  /** Names the color for screen readers, e.g. "Ink 2" */
  label: string;
  onChange: (hex: string) => void;
}

/** Full `#rrggbb` form of a 3- or 6-digit hex color, or null if the text is not one. */
function normalizeHex(text: string): string | null {
  const digits = text.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(digits)) return `#${digits}`;
  if (/^[0-9a-f]{3}$/.test(digits)) return `#${digits.replace(/./g, '$&$&')}`;
  return null;
}

/** Color swatch that opens the system picker, next to an editable hex value. */
export function ColorField({ value, label, onChange }: ColorFieldProps) {
  /** Text being typed. It only becomes the color once it is a complete one. */
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <span className="color-field">
      <input
        type="color"
        value={value}
        aria-label={label}
        title={label}
        onChange={(e) => onChange(e.target.value)}
      />
      <input
        type="text"
        className="hex-input"
        value={draft ?? value}
        aria-label={`${label} hex value`}
        aria-invalid={draft !== null && normalizeHex(draft) === null}
        maxLength={7}
        spellCheck={false}
        autoComplete="off"
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          // Three digits may be the start of six, so the short form waits for blur.
          const hex = normalizeHex(text);
          if (hex && text.trim().replace(/^#/, '').length === 6) onChange(hex);
        }}
        onBlur={() => {
          const hex = draft === null ? null : normalizeHex(draft);
          if (hex && hex !== value) onChange(hex);
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </span>
  );
}
