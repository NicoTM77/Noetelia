// Theme preference: Light / Dark / System (docs/UX_REQUIREMENTS.md; card v0.2-11).
// "System" is the absence of `data-theme` (the CSS media query decides), so live operating-system
// changes need no script for the page itself; scripts subscribe only to reconfigure widgets that
// need an explicit light/dark flag (the CodeMirror theme facet).

export type ThemePreference = 'light' | 'dark' | 'system';
export type EffectiveTheme = 'light' | 'dark';

const KEY = 'noetelia.theme';
const root = document.documentElement;
const dark = window.matchMedia('(prefers-color-scheme: dark)');

let memory: ThemePreference | null = null;
const listeners = new Set<(theme: EffectiveTheme) => void>();

export function readPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // storage unavailable: use the in-memory choice of this page view
    if (memory !== null) return memory;
  }
  return 'system';
}

export function effectiveTheme(): EffectiveTheme {
  const preference = readPreference();
  if (preference !== 'system') return preference;
  return dark.matches ? 'dark' : 'light';
}

/** Reconciles the document with the stored preference (the bootstrap script already did, normally). */
export function applyStoredPreference(): void {
  const preference = readPreference();
  if (preference === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', preference);
}

export function setPreference(preference: ThemePreference): void {
  memory = preference;
  try {
    if (preference === 'system') window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, preference);
  } catch {
    // keep the in-memory choice; nothing else to do
  }
  if (preference === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', preference);
  notify();
}

function notify(): void {
  const theme = effectiveTheme();
  for (const listener of listeners) listener(theme);
}

/** The operating system's change only matters while the preference is System. */
dark.addEventListener('change', () => {
  if (readPreference() === 'system') notify();
});

export function onThemeChange(listener: (theme: EffectiveTheme) => void): void {
  listeners.add(listener);
}
