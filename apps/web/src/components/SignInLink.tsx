// The sign-in link of every "your session ended" message: the server-rendered page opens in a new
// tab so that the text of this page stays where it is (src/lib/session.ts).
import { forwardRef } from 'react';

import { signInHref } from '../lib/session.ts';
import { S } from '../lib/strings.ts';

export const SignInLink = forwardRef<HTMLAnchorElement, { primary?: boolean }>(function SignInLink(
  { primary = false },
  ref,
) {
  return (
    <a
      ref={ref}
      className={primary ? 'btn btn--sm btn--primary' : 'btn btn--sm'}
      href={signInHref(window.location, { alongside: true })}
      target="_blank"
      rel="noopener"
    >
      {S.session.signIn}
      <span className="visually-hidden"> {S.session.newTab}</span>
    </a>
  );
});
