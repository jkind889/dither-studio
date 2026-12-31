import { useEffect, useRef, useState } from 'react';
import { renameCurrentItem } from '../core/book';
import {
  addLook,
  BUILTIN_LOOKS,
  DEFAULT_LOOK_BOOK,
  inksByLightness,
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
  selectedKey: 'look-in-use',
  initial: DEFAULT_LOOK_BOOK,
  select: selectLook,
  serialize: JSON.stringify,
  parse: parseCustomLooks,
};

interface LooksPanelProps {
  /** What the studio is set to now */
  settings: LookSettings;
  onApply: (settings: LookSettings, name: string) => void;
  /** Starts with the look that was picked last, instead of plain settings */
  appliesOnStart?: boolean;
}

/** Space left around a tile that was scrolled to. Keep in step with the `.look-tiles` padding. */
const TILE_MARGIN = 8;

interface LookTileProps {
  look: Look;
  isInUse: boolean;
  onPick: () => void;
}

function LookTile({ look, isInUse, onPick }: LookTileProps) {
  const inks = inksByLightness(look.settings);
  return (
    <button
      type="button"
      className={`look-tile ${isInUse ? 'active' : ''}`}
      aria-pressed={isInUse}
      title={look.name}
      onClick={onPick}
    >
      <span className="look-inks" aria-hidden="true">
        {inks.map((hex, i) => (
          <span
            key={`${hex}-${i}`}
            style={{
              background: hex,
              boxShadow:
                i === inks.length - 1 && look.settings.glow > 0 ? `0 0 8px ${hex}` : undefined,
            }}
          />
        ))}
      </span>
      <span className="look-name">{look.name}</span>
    </button>
  );
}

export function LooksPanel({ settings, onApply, appliesOnStart = false }: LooksPanelProps) {
  const { book, setBook, isSaved } = useSavedBook(CONFIG);
  const [isRenaming, setIsRenaming] = useState(false);
  /** The studio as it was before a look replaced it */
  const [before, setBefore] = useState<LookSettings | null>(null);
  const { current, custom } = book;
  const looks = [...custom, ...BUILTIN_LOOKS];
  // A look is only in use for as long as nothing it set has been changed.
  const isInUse = isSameLook(current.settings, settings);
  const isOwn = isInUse && custom.includes(current);
  const shownId = isInUse ? current.id : null;

  const startRef = useRef(appliesOnStart ? () => onApply(current.settings, current.name) : null);
  useEffect(() => {
    startRef.current?.();
    startRef.current = null;
  }, []);

  // Brings the look in use into the part of the list that shows, without moving the sidebar.
  const tilesRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const list = tilesRef.current;
    const tile = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !tile) return;
    const top = tile.offsetTop;
    const bottom = top + tile.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - TILE_MARGIN;
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight + TILE_MARGIN;
    }
  }, [shownId]);

  const pick = (look: Look) => {
    if (look.id === shownId) return;
    setBefore(settings);
    setIsRenaming(false);
    setBook((b) => selectLook(b, look.id));
    onApply(look.settings, look.name);
  };

  return (
    <section className="section">
      <div className="section-header">
        <span>Look</span>
        <span>{isInUse ? 'In use' : 'Custom'}</span>
      </div>
      <div className="look-tiles" role="group" aria-label="Looks" ref={tilesRef}>
        {looks.map((look) => (
          <LookTile
            key={look.id}
            look={look}
            isInUse={isInUse && look.id === current.id}
            onPick={() => pick(look)}
          />
        ))}
      </div>
      {isOwn ? (
        <div className="palette-row look-own">
          {isRenaming ? (
            <RenameField
              name={current.name}
              label="Look name"
              onDone={(name) => {
                setIsRenaming(false);
                if (name !== null) setBook((b) => renameCurrentItem(b, name));
              }}
            />
          ) : (
            <>
              <span>{current.name}</span>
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
          )}
        </div>
      ) : null}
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
      {!isSaved ? <p className="hint">This browser is not saving your looks.</p> : null}
    </section>
  );
}
