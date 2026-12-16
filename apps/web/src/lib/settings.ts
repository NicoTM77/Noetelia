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
