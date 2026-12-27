/** Something the person can make, name and come back to, such as a palette or a pattern */
export interface BookItem {
  id: string;
  name: string;
}

/**
 * The person's own items beside the built-in ones. Choosing another item only selects it, so their
 * work is never overwritten.
 */
export interface Book<T extends BookItem> {
  current: T;
  /** Oldest first */
  custom: T[];
}

const CUSTOM_ID = /^custom-(\d+)$/;

export function isCustomId(id: unknown): id is string {
  return typeof id === 'string' && CUSTOM_ID.test(id);
}

function uniqueName(name: string, custom: BookItem[]): string {
  const taken = new Set(custom.map((item) => item.name));
  let unique = name;
  for (let n = 2; taken.has(unique); n++) unique = `${name} ${n}`;
  return unique;
}

/** Adds an item under a free id and name, and switches to it. */
export function appendItem<T extends BookItem>(book: Book<T>, item: T): Book<T> {
  const lastId = Math.max(0, ...book.custom.map((c) => Number(CUSTOM_ID.exec(c.id)?.[1])));
  const added = { ...item, id: `custom-${lastId + 1}`, name: uniqueName(item.name, book.custom) };
  return { current: added, custom: [...book.custom, added] };
}

/** Switches to a built-in or custom item. An unknown id changes nothing. */
export function selectItem<T extends BookItem>(
  book: Book<T>,
  builtin: readonly T[],
  id: string,
): Book<T> {
  const found = [...builtin, ...book.custom].find((item) => item.id === id);
  return found ? { ...book, current: found } : book;
}

function replaceCurrent<T extends BookItem>({ current, custom }: Book<T>, next: T): Book<T> {
  return { current: next, custom: custom.map((item) => (item === current ? next : item)) };
}

/** Changes the item in use. A built-in one is copied first, and stays as it was. */
export function editItem<T extends BookItem>(book: Book<T>, edit: (item: T) => T): Book<T> {
  const { current, custom } = book;
  const next = edit(current);
  return custom.includes(current)
    ? replaceCurrent(book, next)
    : appendItem(book, { ...next, name: `${current.name} (edited)` });
}

/** Renames the custom item in use. Built-in ones, and blank names, change nothing. */
export function renameCurrentItem<T extends BookItem>(book: Book<T>, name: string): Book<T> {
  const { current, custom } = book;
  const trimmed = name.trim();
  if (!custom.includes(current) || trimmed === '' || trimmed === current.name) return book;
  const others = custom.filter((item) => item !== current);
  return replaceCurrent(book, { ...current, name: uniqueName(trimmed, others) });
}

/** Deletes the custom item in use and switches to a neighbour. Built-in ones stay. */
export function removeCurrentItem<T extends BookItem>(book: Book<T>, fallback: T): Book<T> {
  const at = book.custom.indexOf(book.current);
  if (at < 0) return book;
  const custom = book.custom.filter((_, i) => i !== at);
  return { current: custom[Math.min(at, custom.length - 1)] ?? fallback, custom };
}

/** Reads a saved list. `read` returns null for a damaged entry, which is left out. */
export function parseItems<T extends BookItem>(
  text: string | null,
  read: (value: Record<string, unknown>) => T | null,
): T[] {
  let saved: unknown;
  try {
    saved = JSON.parse(text ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(saved)) return [];
  const byId = new Map<string, T>();
  for (const value of saved as unknown[]) {
    if (typeof value !== 'object' || value === null) continue;
    const item = read(value as Record<string, unknown>);
    if (item && !byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()];
}

/**
 * Takes over the items another tab saved. The item in use stays selected, and is kept even if the
 * other tab deleted it.
 */
export function adoptItems<T extends BookItem>(book: Book<T>, custom: T[]): Book<T> {
  if (!book.custom.includes(book.current)) return { ...book, custom };
  const current = custom.find((item) => item.id === book.current.id);
  return current
    ? { current, custom }
    : { current: book.current, custom: [...custom, book.current] };
}
