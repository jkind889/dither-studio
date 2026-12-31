import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { adoptItems, type Book, type BookItem } from '../core/book';

/** Which app this is. Saved items are shared between apps, but each remembers its own selection. */
export const AppIdContext = createContext('dither-studio');

/** How one kind of book is stored. Keep it outside the component, so it never changes. */
export interface SavedBookConfig<T extends BookItem> {
  itemsKey: string;
  /** Kept apart from the items, so two tabs can each show their own selection */
  selectedKey: string;
  initial: Book<T>;
  select: (book: Book<T>, id: string) => Book<T>;
  serialize: (custom: T[]) => string;
  parse: (text: string | null) => T[];
}

export interface SavedBook<T extends BookItem> {
  book: Book<T>;
  setBook: Dispatch<SetStateAction<Book<T>>>;
  /** False when the browser refuses storage, for example in some private windows */
  isSaved: boolean;
}

function loadBook<T extends BookItem>(config: SavedBookConfig<T>, selectedKey: string): Book<T> {
  try {
    const custom = config.parse(localStorage.getItem(config.itemsKey));
    const selected = localStorage.getItem(selectedKey) ?? '';
    return config.select({ ...config.initial, custom }, selected);
  } catch {
    return config.initial;
  }
}

/**
 * A book that is still there on the next visit, in this browser on this device. `onAdopt` is
 * called after another tab changed the items.
 */
export function useSavedBook<T extends BookItem>(
  config: SavedBookConfig<T>,
  onAdopt?: () => void,
): SavedBook<T> {
  const selectedKey = `${useContext(AppIdContext)}:${config.selectedKey}`;
  const [book, setBook] = useState(() => loadBook(config, selectedKey));
  const [isSaved, setIsSaved] = useState(true);
  const { custom, current } = book;
  const onAdoptRef = useRef(onAdopt);
  onAdoptRef.current = onAdopt;

  useEffect(() => {
    try {
      localStorage.setItem(config.itemsKey, config.serialize(custom));
      localStorage.setItem(selectedKey, current.id);
      setIsSaved(true);
    } catch {
      setIsSaved(false);
    }
  }, [config, selectedKey, custom, current.id]);

  // Without this, a tab opened earlier would overwrite items made in a newer one.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== config.itemsKey || e.newValue === null) return;
      const saved = config.parse(e.newValue);
      setBook((mine) => adoptItems(mine, saved));
      onAdoptRef.current?.();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [config]);

  return { book, setBook, isSaved };
}
