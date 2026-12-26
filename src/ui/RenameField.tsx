import { useRef } from 'react';

interface RenameFieldProps {
  name: string;
  label: string;
  /** Called once with the new text, or with null when the person pressed Escape */
  onDone: (name: string | null) => void;
}

/** Text field that takes focus right away. Enter or clicking elsewhere keeps the new name. */
export function RenameField({ name, label, onDone }: RenameFieldProps) {
  const cancelled = useRef(false);
  return (
    <input
      type="text"
      defaultValue={name}
      aria-label={label}
      maxLength={48}
      spellCheck={false}
      autoComplete="off"
      autoFocus
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') cancelled.current = true;
        // Enter also confirms text from an input method, which must not end the renaming.
        if (e.key === 'Escape' || (e.key === 'Enter' && !e.nativeEvent.isComposing)) {
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => onDone(cancelled.current ? null : e.target.value)}
    />
  );
}
