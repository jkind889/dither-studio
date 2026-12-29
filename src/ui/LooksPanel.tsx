import { useState } from 'react';
import { renameCurrentItem } from '../core/book';
import {
  addLook,
  BUILTIN_LOOKS,
  DEFAULT_LOOK_BOOK,
  isSameLook,
  parseCustomLooks,
  removeCurrentLook,
  selectLook,
  type Look,
  type LookSettings,
} from '../core/looks';
import { RenameField } from './RenameField';
import { useSavedBook, type SavedBookConfig } from './useSavedBook';

const CONFIG: SavedBookConfig<Look> = {
  itemsKey: 'dither-studio:looks',
  selectedKey: 'dither-studio:look-in-use',
  initial: DEFAULT_LOOK_BOOK,
  select: selectLook,
  serialize: JSON.stringify,
  parse: parseCustomLooks,
};

interface LooksPanelProps {
  /** What the studio is set to now */
  settings: LookSettings;
  onApply: (settings: LookSettings, name: string) => void;
  /** Stills are shown without glow */
  isStill: boolean;
}

export function LooksPanel({ settings, onApply, isStill }: LooksPanelProps) {
  const { book, setBook, isSaved } = useSavedBook(CONFIG);
  const [isRenaming, setIsRenaming] = useState(false);
  /** The studio as it was before a look replaced it */
  const [before, setBefore] = useState<LookSettings | null>(null);
  const { current, custom } = book;
  const looks = [...BUILTIN_LOOKS, ...custom];
  // A look is only in use for as long as nothing it set has been changed.
  const isInUse = isSameLook(current.settings, settings);
  const isOwn = isInUse && custom.includes(current);

  return (
    <section className="section">
      <div className="section-header">
        <span>Look</span>
        <span>{isInUse ? 'In use' : 'Custom'}</span>
      </div>
      <div className="palette-row">
        {isRenaming && isOwn ? (
          <RenameField
            name={current.name}
            label="Look name"
            onDone={(name) => {
              setIsRenaming(false);
              if (name !== null) setBook((b) => renameCurrentItem(b, name));
            }}
          />
        ) : (
          <select
            value={isInUse ? current.id : ''}
            aria-label="Look"
            onChange={(e) => {
              const look = looks.find((l) => l.id === e.target.value);
              if (!look) return;
              setBefore(settings);
              setIsRenaming(false);
              setBook((b) => selectLook(b, look.id));
              onApply(look.settings, look.name);
            }}
          >
            {isInUse ? null : <option value="">Your settings</option>}
            {custom.length > 0 ? (
              <optgroup label="Yours">
                {custom.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label="Presets">
              {BUILTIN_LOOKS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </optgroup>
          </select>
        )}
        {isOwn && !isRenaming ? (
          <>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Rename look ${current.name}`}
              title="Rename this look"
              onClick={() => setIsRenaming(true)}
            >
              ✎
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Delete look ${current.name}`}
              title="Delete this look. Your settings stay as they are."
              onClick={() => setBook(removeCurrentLook)}
            >
              ×
            </button>
          </>
        ) : null}
      </div>
      <div className="btn-row">
        <button
          type="button"
          className="btn"
          disabled={isInUse}
          title={isInUse ? 'This look is already saved' : 'Keep these settings as a look of your own'}
          onClick={() => {
            setBook((b) => addLook(b, settings));
            setIsRenaming(true);
          }}
        >
          Save look
        </button>
        <button
          type="button"
          className="btn"
          disabled={!before}
          title="Go back to the settings from before the last look you picked"
          onClick={() => {
            if (!before) return;
            const look = looks.find((l) => isSameLook(l.settings, before));
            if (look) setBook((b) => selectLook(b, look.id));
            onApply(before, 'Before look');
            setBefore(null);
          }}
        >
          Undo look
        </button>
      </div>
      {isStill && isInUse && settings.glow > 0 ? (
        <p className="hint">This look glows on videos. Stills are shown without it.</p>
      ) : null}
      {!isSaved ? <p className="hint">This browser is not saving your looks.</p> : null}
    </section>
  );
}
