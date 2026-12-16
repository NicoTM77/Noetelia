// Light / Dark / System (docs/design/knowledge-ui/README.md §7; docs/SECURITY.md §4.3.5, D-084).
//
// - System is the absence of `data-theme` on <html>: the style sheet follows the operating system
//   through `prefers-color-scheme`, live and without script.
// - Light and Dark are stored under `noetelia.theme` in localStorage. They are applied before the
//   first paint by the blocking `/theme-init.js`; this module only keeps the attribute, the stored
//   value and the other tabs in step afterwards.
// - Storage may be missing or may throw (privacy mode, policy, quota). Nothing here throws: the
//   choice then lasts for the page view only and `setChoice` reports `persisted: false`.

export type ThemeChoice = 'system' | 'light' | 'dark';
export type EffectiveTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'noetelia.theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Anything that behaves like the three Storage methods used here. */
export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ThemeEnvironment {
  readonly root: HTMLElement;
  /** Returns the storage or throws, as `window.localStorage` does when it is blocked. */
  readonly storage: () => ThemeStorage | null;
  readonly matchMedia: (query: string) => MediaQueryList;
  readonly addStorageListener: (listener: (event: StorageEvent) => void) => () => void;
}

export interface SetChoiceResult {
  /** False when the browser refused to store the choice (it still applies to this page view). */
  readonly persisted: boolean;
}

export interface ThemeController {
  getChoice(): ThemeChoice;
  getEffective(): EffectiveTheme;
  setChoice(choice: ThemeChoice): SetChoiceResult;
  /** Called after any change of the choice or, in System only, of the effective theme. */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/** Only `light` and `dark` are valid stored values; anything else is System. */
export function parseStoredChoice(value: string | null | undefined): ThemeChoice {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function browserThemeEnvironment(): ThemeEnvironment {
  return {
    root: document.documentElement,
    storage: () => window.localStorage,
    matchMedia: (query) => window.matchMedia(query),
    addStorageListener: (listener) => {
      window.addEventListener('storage', listener);
      return () => {
        window.removeEventListener('storage', listener);
      };
    },
  };
}

function readStored(env: ThemeEnvironment): ThemeChoice {
  try {
    return parseStoredChoice(env.storage()?.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function createThemeController(env: ThemeEnvironment): ThemeController {
  const media = env.matchMedia(DARK_QUERY);
  const listeners = new Set<() => void>();
  let choice: ThemeChoice = readStored(env);
  let effective: EffectiveTheme = compute();

  function compute(): EffectiveTheme {
    if (choice !== 'system') return choice;
    return media.matches ? 'dark' : 'light';
  }

  function apply(): void {
    if (choice === 'system') env.root.removeAttribute('data-theme');
    else env.root.setAttribute('data-theme', choice);
  }

  function refresh(): void {
    const next = compute();
    if (next === effective) return;
    effective = next;
    for (const listener of listeners) listener();
  }

  apply();

  // Only System reacts to the operating system: an explicit choice keeps `compute()` unchanged.
  const onMedia = (): void => {
    refresh();
  };
  media.addEventListener('change', onMedia);

  const removeStorageListener = env.addStorageListener((event) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    const next = event.key === null ? 'system' : parseStoredChoice(event.newValue);
    if (next === choice) return;
    choice = next;
    apply();
    effective = compute();
    for (const listener of listeners) listener();
  });

  return {
    getChoice: () => choice,
    getEffective: () => effective,
    setChoice(next) {
      choice = next;
      apply();
      effective = compute();
      let persisted = true;
      try {
        const storage = env.storage();
        if (storage === null) persisted = false;
        else if (next === 'system') storage.removeItem(THEME_STORAGE_KEY);
        else storage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        persisted = false;
      }
      for (const listener of listeners) listener();
      return { persisted };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      media.removeEventListener('change', onMedia);
      removeStorageListener();
      listeners.clear();
    },
  };
}
