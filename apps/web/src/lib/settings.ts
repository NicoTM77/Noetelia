// Device-local keyboard preferences (docs/design/knowledge-ui/README.md §6, §4.3). They live in
// localStorage like the theme, never on the server, and fall back to their defaults when storage
// is unavailable. Nothing here throws.
import { useSyncExternalStore } from 'react';

export type BooleanSetting = 'singleKeyShortcuts' | 'tabIndents';

const KEYS: Record<BooleanSetting, string> = {
  singleKeyShortcuts: 'noetelia.shortcuts',
  tabIndents: 'noetelia.tab-indents',
};
const DEFAULTS: Record<BooleanSetting, boolean> = { singleKeyShortcuts: true, tabIndents: false };

const memory = new Map<BooleanSetting, boolean>();
const listeners = new Set<() => void>();

function read(name: BooleanSetting): boolean {
  const remembered = memory.get(name);
  if (remembered !== undefined) return remembered;
  try {
    const raw = window.localStorage.getItem(KEYS[name]);
    if (raw === 'on') return true;
    if (raw === 'off') return false;
  } catch {
    // blocked storage: the default applies
  }
  return DEFAULTS[name];
}

export function getSetting(name: BooleanSetting): boolean {
  return read(name);
}

export function setSetting(name: BooleanSetting, value: boolean): void {
  memory.set(name, value);
  try {
    window.localStorage.setItem(KEYS[name], value ? 'on' : 'off');
  } catch {
    // The choice applies until the page closes.
  }
  for (const listener of listeners) listener();
}

/** Test helper: forget the remembered values. */
export function resetSettingsForTest(): void {
  memory.clear();
  readingWidthMemory = undefined;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSetting(name: BooleanSetting): boolean {
  return useSyncExternalStore(
    subscribe,
    () => read(name),
    () => DEFAULTS[name],
  );
}

// --- reading width -------------------------------------------------------------------------------

/**
 * The widest the article column of the reader may grow on a desktop screen. A maximum, not a
 * width: the column is narrower whenever a side panel is open or the window is small. `none`
 * lifts only this cap; the page gutters and the safe zone between the logo and the search box
 * stay (`.reading-layout` in app.css).
 */
export const READING_WIDTHS = ['narrow', 'standard', 'wide', 'wider', 'none'] as const;
export type ReadingWidth = (typeof READING_WIDTHS)[number];

export const DEFAULT_READING_WIDTH: ReadingWidth = 'standard';
const READING_WIDTH_KEY = 'noetelia.reading-width';
let readingWidthMemory: ReadingWidth | undefined;

export function isReadingWidth(value: unknown): value is ReadingWidth {
  return typeof value === 'string' && (READING_WIDTHS as readonly string[]).includes(value);
}

export function getReadingWidth(): ReadingWidth {
  if (readingWidthMemory !== undefined) return readingWidthMemory;
  try {
    const raw = window.localStorage.getItem(READING_WIDTH_KEY);
    if (isReadingWidth(raw)) return raw;
  } catch {
    // blocked storage: the default applies
  }
  return DEFAULT_READING_WIDTH;
}

export function setReadingWidth(value: ReadingWidth): void {
  readingWidthMemory = value;
  try {
    window.localStorage.setItem(READING_WIDTH_KEY, value);
  } catch {
    // The choice applies until the page closes.
  }
  for (const listener of listeners) listener();
}

export function useReadingWidth(): ReadingWidth {
  return useSyncExternalStore(subscribe, getReadingWidth, () => DEFAULT_READING_WIDTH);
}
