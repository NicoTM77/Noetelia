import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { S } from './strings.ts';
import {
  browserThemeEnvironment,
  createThemeController,
  type ThemeChoice,
  type ThemeController,
} from './theme.ts';

// --- theme -------------------------------------------------------------------------------------

let controller: ThemeController | undefined;

export function getThemeController(): ThemeController {
  controller ??= createThemeController(browserThemeEnvironment());
  return controller;
}

/** Test seam: replace (or reset with `undefined`) the process-wide controller. */
export function setThemeControllerForTest(next: ThemeController | undefined): void {
  controller?.dispose();
  controller = next;
}

export function useThemeChoice(): ThemeChoice {
  const theme = getThemeController();
  return useSyncExternalStore(
    (listener) => theme.subscribe(listener),
    () => theme.getChoice(),
    () => 'system' as const,
  );
}

export function useEffectiveTheme(): 'light' | 'dark' {
  const theme = getThemeController();
  return useSyncExternalStore(
    (listener) => theme.subscribe(listener),
    () => theme.getEffective(),
    () => 'light' as const,
  );
}

// --- media queries -----------------------------------------------------------------------------

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const media = window.matchMedia(query);
      media.addEventListener('change', listener);
      return () => {
        media.removeEventListener('change', listener);
      };
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** The two-column layouts and the inline panes start at 64 rem (README §3.4). */
export function useIsDesktop(): boolean {
  return useMediaQuery('(min-width: 64rem)');
}

// --- page title and focus ----------------------------------------------------------------------

let clientNavigated = false;

/** Called by the application when the user navigates inside the app (not on the first load). */
export function markClientNavigation(): void {
  clientNavigated = true;
}

/** Test seam: forget that the app navigated. */
export function resetNavigationForTest(navigated: boolean): void {
  clientNavigated = navigated;
}

/**
 * Sets `document.title` and, after a client-side navigation, moves focus to the page `<h1>` so
 * routing never leaves focus on a removed element (README §3.3, WCAG 2.4.3). The first page load
 * keeps the browser's own focus. Pass `undefined` while the title is still unknown.
 */
export function usePageTitle(
  title: string | undefined,
  announce?: (message: string) => void,
): void {
  const [initial] = useState(() => !clientNavigated);
  const focused = useRef(false);
  useEffect(() => {
    if (title === undefined) return;
    document.title = S.title(title);
    if (initial || focused.current) return;
    const frame = requestAnimationFrame(() => {
      if (focused.current) return;
      focused.current = true;
      announce?.(S.routeAnnouncement(title));
      document.querySelector<HTMLElement>('main h1')?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [title, announce, initial]);
}

// --- keyboard ----------------------------------------------------------------------------------

export function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return (
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
    target.closest('.cm-editor') !== null
  );
}

// --- state that follows a prop -------------------------------------------------------------------

/**
 * Runs `reset` (state setters of the calling component) while rendering when `value` changes, the
 * pattern React documents for "adjusting state when a prop changes". It avoids an effect that sets
 * state and the extra committed render that comes with it.
 */
export function useResetOnChange<T>(value: T, reset: (next: T) => void): void {
  const [previous, setPrevious] = useState(value);
  if (!Object.is(previous, value)) {
    setPrevious(value);
    reset(value);
  }
}
