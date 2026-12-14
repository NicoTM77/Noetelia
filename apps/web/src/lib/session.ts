// A lost session (`401 unauthenticated`) and unsaved work (docs/design/knowledge-ui/README.md §5:
// "Your session ended. Sign in again." with a sign-in link; unsaved text is kept in memory).
//
// With nothing to lose the application goes to the server-rendered sign-in page at once. While
// something would be lost (editor text that is not saved, an upload dialog with uploaded files that
// are not inserted) it does not navigate: it records that the session ended, the shell shows the
// message with a sign-in link that opens in a new tab, and the page, with its text, stays. The user
// signs in there and chooses "I signed in" here, which fetches a fresh CSRF token; the next save or
// retry then works. Navigation happens only when the user acts.
import { useSyncExternalStore } from 'react';

type Check = () => boolean;

const unsavedChecks = new Set<Check>();
const listeners = new Set<() => void>();
let ended = false;

/** The screen holds work that a navigation would lose; returns the cleanup. */
export function registerUnsavedWork(check: Check): () => void {
  unsavedChecks.add(check);
  return () => {
    unsavedChecks.delete(check);
  };
}

export function hasUnsavedWork(): boolean {
  for (const check of unsavedChecks) if (check()) return true;
  return false;
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function markSessionEnded(): void {
  if (ended) return;
  ended = true;
  emit();
}

export function clearSessionEnded(): void {
  if (!ended) return;
  ended = false;
  emit();
}

export function isSessionEnded(): boolean {
  return ended;
}

export function useSessionEnded(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => ended,
    () => false,
  );
}

/** The sign-in page of the server (D-083). */
export const SIGN_IN_PATH = '/login';

/**
 * What the API client does on every 401. Without unsaved work: leave for the sign-in page. With
 * unsaved work: keep the page and show the notice.
 */
export function handleUnauthenticated(
  leave: () => void = () => {
    window.location.assign(SIGN_IN_PATH);
  },
): void {
  if (hasUnsavedWork()) markSessionEnded();
  else leave();
}
