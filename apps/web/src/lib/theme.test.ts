// Light / Dark / System (README §7): saved locally, no flash, live OS changes only in System,
// safe fallback when storage is unavailable.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  THEME_STORAGE_KEY,
  createThemeController,
  parseStoredChoice,
  type ThemeEnvironment,
  type ThemeStorage,
} from './theme.ts';

class FakeMedia extends EventTarget {
  matches: boolean;
  readonly media = '(prefers-color-scheme: dark)';
  constructor(matches: boolean) {
    super();
    this.matches = matches;
  }
  set(matches: boolean): void {
    this.matches = matches;
    this.dispatchEvent(new Event('change'));
  }
}

function memoryStorage(initial?: string): ThemeStorage & { value: string | null } {
  const store = {
    value: initial ?? null,
    getItem: (key: string) => (key === THEME_STORAGE_KEY ? store.value : null),
    setItem: (key: string, value: string) => {
      if (key === THEME_STORAGE_KEY) store.value = value;
    },
    removeItem: (key: string) => {
      if (key === THEME_STORAGE_KEY) store.value = null;
    },
  };
  return store;
}

function setup(options: { storage?: () => ThemeStorage | null; dark?: boolean } = {}) {
  const root = document.createElement('html');
  const media = new FakeMedia(options.dark ?? false);
  const listeners = new Set<(event: StorageEvent) => void>();
  const env: ThemeEnvironment = {
    root,
    storage: options.storage ?? (() => memoryStorage()),
    matchMedia: () => media as unknown as MediaQueryList,
    addStorageListener: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    root,
    media,
    controller: createThemeController(env),
    fireStorage: (newValue: string | null, key: string | null = THEME_STORAGE_KEY) => {
      for (const listener of listeners) listener({ key, newValue } as StorageEvent);
    },
  };
}

describe('parseStoredChoice', () => {
  it.each([
    ['light', 'light'],
    ['dark', 'dark'],
    ['system', 'system'],
    ['blue', 'system'],
    ['', 'system'],
    [null, 'system'],
    [undefined, 'system'],
  ])('%j is %s', (stored, expected) => {
    expect(parseStoredChoice(stored)).toBe(expected);
  });
});

describe('theme controller', () => {
  it('starts in System without any attribute, so the style sheet follows the OS', () => {
    const { root, controller } = setup();
    expect(controller.getChoice()).toBe('system');
    expect(root.hasAttribute('data-theme')).toBe(false);
  });

  it('restores a saved Dark choice and writes it to the document', () => {
    const { root, controller } = setup({ storage: () => memoryStorage('dark') });
    expect(controller.getChoice()).toBe('dark');
    expect(controller.getEffective()).toBe('dark');
    expect(root.getAttribute('data-theme')).toBe('dark');
  });

  it('saves Light and Dark locally and removes the entry for System', () => {
    const storage = memoryStorage();
    const { root, controller } = setup({ storage: () => storage });
    expect(controller.setChoice('light')).toEqual({ persisted: true });
    expect(storage.value).toBe('light');
    expect(root.getAttribute('data-theme')).toBe('light');
    controller.setChoice('dark');
    expect(storage.value).toBe('dark');
    controller.setChoice('system');
    expect(storage.value).toBeNull();
    expect(root.hasAttribute('data-theme')).toBe(false);
  });

  it('follows the operating system live in System only', () => {
    const { controller, media } = setup({ dark: false });
    const changes = vi.fn();
    controller.subscribe(changes);
    media.set(true);
    expect(controller.getEffective()).toBe('dark');
    expect(changes).toHaveBeenCalledTimes(1);

    controller.setChoice('light');
    changes.mockClear();
    media.set(false);
    media.set(true);
    expect(controller.getEffective()).toBe('light');
    expect(changes).not.toHaveBeenCalled();

    controller.setChoice('system');
    expect(controller.getEffective()).toBe('dark');
  });

  it('keeps working when storage throws on read and write, and says so', () => {
    const blocked = (): ThemeStorage => {
      throw new DOMException('blocked', 'SecurityError');
    };
    const { root, controller } = setup({ storage: blocked });
    expect(controller.getChoice()).toBe('system');
    expect(controller.setChoice('dark')).toEqual({ persisted: false });
    // the choice still applies to this page view
    expect(controller.getChoice()).toBe('dark');
    expect(root.getAttribute('data-theme')).toBe('dark');
  });

  it('reports a full or read-only storage as not saved', () => {
    const storage: ThemeStorage = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('quota', 'QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    const { controller } = setup({ storage: () => storage });
    expect(controller.setChoice('light')).toEqual({ persisted: false });
    expect(controller.getChoice()).toBe('light');
  });

  it('reports a missing storage as not saved', () => {
    const { controller } = setup({ storage: () => null });
    expect(controller.setChoice('dark')).toEqual({ persisted: false });
  });

  it('follows a change made in another tab', () => {
    const { root, controller, fireStorage } = setup();
    const changes = vi.fn();
    controller.subscribe(changes);
    fireStorage('dark');
    expect(controller.getChoice()).toBe('dark');
    expect(root.getAttribute('data-theme')).toBe('dark');
    fireStorage('nonsense');
    expect(controller.getChoice()).toBe('system');
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(changes).toHaveBeenCalled();
  });

  it('ignores storage events of other keys', () => {
    const { controller, fireStorage } = setup();
    fireStorage('dark', 'something.else');
    expect(controller.getChoice()).toBe('system');
  });

  it('stops listening after dispose', () => {
    const { controller, media } = setup();
    const changes = vi.fn();
    controller.subscribe(changes);
    controller.dispose();
    media.set(true);
    expect(changes).not.toHaveBeenCalled();
  });
});

// The blocking bootstrap is what prevents a flash: it runs before the first paint, from a
// same-origin file (the policy has no inline scripts).
describe('theme-init.js (no flash)', () => {
  const source = readFileSync(resolve(process.cwd(), 'public/theme-init.js'), 'utf8');

  function run(storage: () => Storage): HTMLElement {
    const root = document.createElement('html');
    const fakeWindow = {
      get localStorage(): Storage {
        return storage();
      },
    };
    runInNewContext(source, { window: fakeWindow, document: { documentElement: root } });
    return root;
  }
  const withValue = (value: string | null) => (): Storage =>
    ({ getItem: () => value }) as unknown as Storage;

  beforeEach(() => {
    document.documentElement.removeAttribute('data-theme');
  });

  it.each(['light', 'dark'])('applies a saved %s choice', (value) => {
    expect(run(withValue(value)).getAttribute('data-theme')).toBe(value);
  });

  it.each(['system', 'blue', '', null])('leaves %j to the OS (no attribute)', (value) => {
    expect(run(withValue(value)).hasAttribute('data-theme')).toBe(false);
  });

  it('does not throw and sets nothing when storage is blocked', () => {
    const root = run(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(root.hasAttribute('data-theme')).toBe(false);
  });

  it('is plain code: no inline-script dependency, no network, no eval', () => {
    expect(source).not.toMatch(/\b(fetch|XMLHttpRequest|eval|Function|import)\b\s*\(/);
  });
});
