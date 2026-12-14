// Shown while the session has ended and the page holds work that a navigation would lose
// (src/lib/session.ts). The text stays where it is; "Sign in" opens the server's sign-in page in a
// new tab, "I signed in" fetches a fresh CSRF token here. Nothing navigates by itself.
import { useEffect, useRef, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import { SignInLink } from '../components/SignInLink.tsx';
import { Banner, useAnnounce } from '../components/ui.tsx';
import { keys, refreshSession } from '../lib/queries.ts';
import { clearSessionEnded, useSessionEnded } from '../lib/session.ts';
import { S } from '../lib/strings.ts';

export function SessionNotice() {
  const ended = useSessionEnded();
  const announce = useAnnounce();
  const client = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [stillOut, setStillOut] = useState(false);
  const signInLink = useRef<HTMLAnchorElement>(null);

  /** `manual`: the user chose "I signed in", so a failure is reported; otherwise it is silent. */
  const confirm = async (manual: boolean): Promise<void> => {
    setChecking(true);
    if (manual) setStillOut(false);
    try {
      const state = await refreshSession();
      client.setQueryData(keys.session, state);
      clearSessionEnded();
      setStillOut(false);
      announce(S.session.back);
    } catch {
      // Still signed out (401) or the connection failed: the notice stays and so does the text.
      if (manual) {
        setStillOut(true);
        announce(S.session.stillOut);
        signInLink.current?.focus();
      }
    } finally {
      setChecking(false);
    }
  };

  // Coming back to this tab after signing in in the other one confirms by itself.
  useEffect(() => {
    if (!ended) return;
    const onReturn = (): void => {
      if (document.visibilityState === 'visible') void confirm(false);
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
    // `confirm` only closes over stable values and setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended]);

  if (!ended) return null;

  return (
    <div className="shell-notice" data-testid="session-ended">
      <Banner
        tone="danger"
        role="alert"
        title={S.session.title}
        actions={
          <>
            <SignInLink ref={signInLink} primary />
            <button
              className="btn btn--sm"
              type="button"
              disabled={checking}
              onClick={() => {
                void confirm(true);
              }}
            >
              {S.session.signedIn}
            </button>
          </>
        }
      >
        <p>{S.session.body}</p>
        {stillOut && <p>{S.session.stillOut}</p>}
      </Banner>
    </div>
  );
}
