import { useRef, useState } from 'react';
import {
  canListFonts,
  listInstalledFonts,
  loadFontFile,
  loadInstalledFont,
  plainStyle,
  type InstalledFamily,
  type InstalledStyle,
} from './localFonts';
import { STENCIL_FONTS, type StencilFont } from './stencilMask';

interface FontPickerProps {
  font: StencilFont;
  onChange: (font: StencilFont) => void;
}

export function FontPicker({ font, onChange }: FontPickerProps) {
  const [families, setFamilies] = useState<InstalledFamily[] | null>(null);
  const [files, setFiles] = useState<StencilFont[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  /** Counts picks, so a slow font can't replace one picked after it */
  const pick = useRef(0);

  const family = families?.find((f) => `family:${f.name}` === font.id);

  const choose = (next: StencilFont) => {
    pick.current++;
    setMessage(null);
    onChange(next);
  };

  const chooseLoaded = async (name: string, load: () => Promise<StencilFont>) => {
    const mine = ++pick.current;
    setMessage(null);
    try {
      const next = await load();
      if (mine === pick.current) onChange(next);
    } catch {
      if (mine === pick.current) setMessage(`${name} could not be loaded.`);
    }
  };

  const chooseStyle = (style: InstalledStyle) =>
    chooseLoaded(style.fullName, async () => ({
      id: `family:${style.family}`,
      name: style.family,
      css: `"${await loadInstalledFont(style)}"`,
      weight: 400,
      style: style.postscriptName,
    }));

  const openFile = (file: File) =>
    chooseLoaded(file.name, async () => {
      const css = `"${await loadFontFile(file)}"`;
      const next = { id: `file:${css}`, name: file.name, css, weight: 400 };
      setFiles((all) => [...all, next]);
      return next;
    });

  const list = async () => {
    try {
      const found = await listInstalledFonts();
      setFamilies(found.length > 0 ? found : null);
      setMessage(
        found.length > 0
          ? null
          : 'No fonts were shared. Allow font access in the site settings, or open a font file.',
      );
    } catch {
      setMessage('The browser did not share its fonts. You can open a font file instead.');
    }
  };

  const select = (id: string) => {
    const ready = [...STENCIL_FONTS, ...files].find((f) => f.id === id);
    if (ready) return choose(ready);
    const picked = families?.find((f) => `family:${f.name}` === id);
    if (picked) void chooseStyle(plainStyle(picked));
  };

  return (
    <>
      <select value={font.id} aria-label="Font" onChange={(e) => select(e.target.value)}>
        <optgroup label="Studio">
          {STENCIL_FONTS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </optgroup>
        {files.length > 0 ? (
          <optgroup label="Font files">
            {files.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {families ? (
          <optgroup label="Installed">
            {families.map((f) => (
              <option key={f.name} value={`family:${f.name}`}>
                {f.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
      {family && family.styles.length > 1 ? (
        <select
          value={font.style}
          aria-label="Font style"
          onChange={(e) => {
            const style = family.styles.find((s) => s.postscriptName === e.target.value);
            if (style) void chooseStyle(style);
          }}
        >
          {family.styles.map((s) => (
            <option key={s.postscriptName} value={s.postscriptName}>
              {s.style}
            </option>
          ))}
        </select>
      ) : null}
      <div className="field-pair">
        {canListFonts() && !families ? (
          <button type="button" className="btn" onClick={() => void list()}>
            Installed Fonts
          </button>
        ) : null}
        <button type="button" className="btn" onClick={() => fileInput.current?.click()}>
          Open Font File
        </button>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept=".ttf,.otf,.woff,.woff2"
        aria-label="Font file"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void openFile(file);
        }}
      />
      {message ? (
        <p className="hint" role="status">
          {message}
        </p>
      ) : null}
    </>
  );
}
