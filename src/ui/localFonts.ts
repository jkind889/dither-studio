/** Fonts installed on this computer, through the Local Font Access API (Chrome and Edge) */

export interface InstalledStyle {
  /** Unique per font on the computer */
  postscriptName: string;
  fullName: string;
  family: string;
  style: string;
}

export interface InstalledFamily {
  name: string;
  styles: InstalledStyle[];
}

declare global {
  interface Window {
    queryLocalFonts?: () => Promise<InstalledStyle[]>;
  }
}

export const canListFonts = () => typeof window.queryLocalFonts === 'function';

/** Sorts fonts into families, each with its styles in the order they came. */
export function groupFamilies(fonts: InstalledStyle[]): InstalledFamily[] {
  const families = new Map<string, InstalledStyle[]>();
  for (const font of fonts) {
    const styles = families.get(font.family);
    if (styles) styles.push(font);
    else families.set(font.family, [font]);
  }
  return [...families]
    .map(([name, styles]) => ({ name, styles }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The style to start a family with */
export function plainStyle({ styles }: InstalledFamily): InstalledStyle {
  const named = (pattern: RegExp) => styles.find((s) => pattern.test(s.style));
  return named(/^(regular|roman|book|normal|plain)$/i) ?? named(/^medium$/i) ?? styles[0]!;
}

/** Asks for permission the first time, so it has to follow a click. */
export async function listInstalledFonts(): Promise<InstalledFamily[]> {
  const fonts = (await window.queryLocalFonts?.()) ?? [];
  return groupFamilies(fonts);
}

async function load(face: FontFace): Promise<void> {
  await face.load();
  document.fonts.add(face);
}

/** Family names already loaded under, by PostScript name */
const loaded = new Map<string, string>();

/**
 * Makes one exact style usable on a canvas and returns the family name to use. CSS weights alone
 * can't tell apart styles like Condensed Bold and Bold.
 */
export async function loadInstalledFont(style: InstalledStyle): Promise<string> {
  const known = loaded.get(style.postscriptName);
  if (known) return known;
  const name = `installed-${loaded.size}-${style.postscriptName.replace(/[^\w-]/g, '')}`;
  const sources = [style.postscriptName, style.fullName].map((n) => `local(${JSON.stringify(n)})`);
  await load(new FontFace(name, sources.join(', ')));
  loaded.set(style.postscriptName, name);
  return name;
}

let files = 0;

/** Same for a font file, for browsers that can't list installed fonts */
export async function loadFontFile(file: File): Promise<string> {
  const name = `font-file-${files++}`;
  await load(new FontFace(name, await file.arrayBuffer()));
  return name;
}
