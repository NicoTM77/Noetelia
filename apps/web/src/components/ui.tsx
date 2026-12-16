// Small shared building blocks of the design (docs/design/knowledge-ui/README.md §4, §5, §8).
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { ApiError, NETWORK_ERROR } from '../lib/api.ts';
import { signInHref } from '../lib/session.ts';
import { S } from '../lib/strings.ts';

// --- icons -------------------------------------------------------------------------------------

export type IconName =
  | 'search'
  | 'menu'
  | 'folder'
  | 'tag'
  | 'trash'
  | 'history'
  | 'edit'
  | 'plus'
  | 'x'
  | 'alert'
  | 'check'
  | 'info'
  | 'panel'
  | 'upload'
  | 'restore'
  | 'chevron'
  | 'eye'
  | 'book'
  | 'list'
  | 'external';

const ICONS: Record<IconName, string> = {
  search: 'M16 16l4.5 4.5',
  menu: 'M4 7h16M4 12h16M4 17h16',
  folder: 'M3.5 7.5a2 2 0 0 1 2-2H9l2 2.5h7.5a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z',
  tag: 'M3.5 12.2V5.5a2 2 0 0 1 2-2h6.7l8.3 8.3a2 2 0 0 1 0 2.8l-6.7 6.7a2 2 0 0 1-2.8 0z',
  trash: 'M4 7h16M9 7V4.5h6V7m-8 0 .8 12.5h8.4L17 7M10 11v5m4-5v5',
  history: 'M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5M12 8v4.5l3 2',
  edit: 'm4 20 1-4.5L16.5 4a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L8.5 19zM14.5 6l3.5 3.5',
  plus: 'M12 5v14M5 12h14',
  x: 'm6 6 12 12M18 6 6 18',
  alert: 'M12 4 2.8 19.5h18.4zM12 10v4.5M12 17v.2',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  info: 'M12 11v5M12 8v.2',
  panel: 'M9.5 4.5v15',
  upload: 'M12 16V5m0 0-4 4m4-4 4 4M5 15v3.5h14V15',
  restore: 'M5 12a7 7 0 1 1 2.2 5.1M5 6v5.5h5.5',
  chevron: 'm8 10 4 4 4-4',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z',
  book: 'M5 4.5h10.5a2 2 0 0 1 2 2V19H7a2 2 0 0 1-2-2zM5 17a2 2 0 0 1 2-2h10.5M9 8h5',
  list: 'M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01',
  external:
    'M14 4.5h5.5V10M19.5 4.5 11 13M18 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H10',
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {name === 'search' && <circle cx="11" cy="11" r="6.5" />}
      {name === 'tag' && <circle cx="8.5" cy="8.5" r="1.2" />}
      {name === 'info' && <circle cx="12" cy="12" r="8.5" />}
      {name === 'panel' && <rect x="3.5" y="4.5" width="17" height="15" rx="2" />}
      {name === 'eye' && <circle cx="12" cy="12" r="2.8" />}
      <path d={ICONS[name]} />
    </svg>
  );
}

// --- announcements (WCAG 4.1.3) ----------------------------------------------------------------

interface AnnounceApi {
  /** Polite, visually hidden status message; also shown as a toast when `toast` is true. */
  announce: (message: string, options?: { toast?: boolean }) => void;
}

const AnnounceContext = createContext<AnnounceApi>({
  announce: () => undefined,
});

export function useAnnounce(): AnnounceApi['announce'] {
  return useContext(AnnounceContext).announce;
}

export function AnnounceProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flip = useRef(false);

  const announce = useCallback((text: string, options?: { toast?: boolean }) => {
    // A trailing non-breaking space on every second message makes a repeated text announce again.
    flip.current = !flip.current;
    setMessage(flip.current ? text : `${text}\u00a0`);
    if (options?.toast === true) {
      setToast(text);
      clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => {
        setToast(null);
      }, 5000);
    }
  }, []);
  useEffect(
    () => () => {
      clearTimeout(toastTimer.current);
    },
    [],
  );
  const value = useMemo(() => ({ announce }), [announce]);

  return (
    <AnnounceContext.Provider value={value}>
      {children}
      <div id="announcer" className="visually-hidden" role="status" aria-live="polite">
        {message}
      </div>
      <div className="toast-region">
        {toast !== null && (
          <p className="toast" data-testid="toast">
            {toast}
          </p>
        )}
      </div>
    </AnnounceContext.Provider>
  );
}

// --- banners and states ------------------------------------------------------------------------

export type BannerTone = 'danger' | 'warning' | 'success' | 'info';

export function Banner({
  tone,
  title,
  children,
  actions,
  role,
  icon,
  id,
}: {
  tone: BannerTone;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** `alert` for a failure that just happened, `status` for success, none for static notices. */
  role?: 'alert' | 'status';
  icon?: IconName;
  id?: string;
}) {
  const glyph: IconName =
    icon ?? (tone === 'success' ? 'check' : tone === 'info' ? 'info' : 'alert');
  return (
    <div className={`banner banner--${tone}`} role={role} id={id}>
      <Icon name={glyph} />
      <div className="banner__body">
        <p className="banner__title">{title}</p>
        {children}
        {actions !== undefined && <div className="banner__actions">{actions}</div>}
      </div>
    </div>
  );
}

export interface ErrorView {
  readonly title: string;
  readonly body?: string;
  readonly retryable: boolean;
  readonly requestId?: string;
  readonly code: string;
}

/** Maps a failure to copy by `code` and `retryable` only, never by `title` or `detail` (UN-X-03). */
export function describeError(error: unknown, what: string): ErrorView {
  if (!(error instanceof ApiError)) {
    return {
      title: S.errors.loadFailed(what),
      body: S.errors.generic,
      retryable: true,
      code: 'unknown',
    };
  }
  const base = {
    code: error.code,
    ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
  };
  switch (error.code) {
    case NETWORK_ERROR:
    case 'unavailable':
      return {
        ...base,
        title: S.errors.loadFailed(what),
        body: `${S.errors.unavailable} ${S.errors.unavailableHint}`,
        retryable: true,
      };
    case 'rate_limited':
      return {
        ...base,
        title: S.errors.loadFailed(what),
        body:
          error.retryAfterSeconds === undefined
            ? S.tryAgain
            : S.errors.retryIn(error.retryAfterSeconds),
        retryable: true,
      };
    case 'insufficient_scope':
    case 'principal_not_permitted':
    case 'field_not_permitted':
      return { ...base, title: S.errors.permission, retryable: false };
    case 'unauthenticated':
      return { ...base, title: S.errors.unauthenticated, retryable: false };
    case 'csrf_failed':
    case 'precondition_required':
      return { ...base, title: S.errors.clientDefect, retryable: false };
    case 'not_found':
      return { ...base, title: S.errors.notAvailable, retryable: false };
    default:
      return {
        ...base,
        title: S.errors.loadFailed(what),
        body: error.status >= 500 || error.status === 0 ? S.errors.generic : undefined,
        retryable: error.retryable,
      } as ErrorView;
  }
}

export function ErrorBanner({
  error,
  what,
  onRetry,
}: {
  error: unknown;
  what: string;
  onRetry?: (() => void) | undefined;
}) {
  const view = describeError(error, what);
  const signIn = view.code === 'unauthenticated';
  return (
    <Banner
      tone="danger"
      role="alert"
      title={view.title}
      actions={
        <>
          {signIn && (
            <a className="btn btn--sm" href={signInHref()}>
              {S.errors.signIn}
            </a>
          )}
          {view.retryable && onRetry !== undefined && (
            <button className="btn btn--sm" type="button" onClick={onRetry}>
              {S.tryAgain}
            </button>
          )}
          {view.requestId !== undefined && (
            <details>
              <summary>{S.details}</summary>
              <p>{`${S.requestId(view.requestId)}, error ${view.code}`}</p>
            </details>
          )}
        </>
      }
    >
      {view.body !== undefined && <p>{view.body}</p>}
    </Banner>
  );
}

export function Empty({
  title,
  children,
  headingLevel = 2,
}: {
  title: string;
  children?: ReactNode;
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <div className="empty">
      <Heading>{title}</Heading>
      {children}
    </div>
  );
}

/** Placeholder rows that appear only after 150 ms and keep the layout (README §4). */
export function Skeleton({ rows = 3, label }: { rows?: number; label: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setVisible(true);
    }, 150);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return (
    <div aria-busy="true">
      <p className="visually-hidden" role="status">
        {label}
      </p>
      {visible &&
        Array.from({ length: rows }, (_, index) => (
          <div className="skeleton" aria-hidden="true" key={index}>
            <span />
            <span />
            <span />
          </div>
        ))}
    </div>
  );
}

// --- disclosure of a field error ---------------------------------------------------------------

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  children: (props: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': true | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint === undefined ? '' : hintId, error === undefined ? '' : errorId]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        'aria-describedby': describedBy === '' ? undefined : describedBy,
        'aria-invalid': error === undefined ? undefined : true,
      })}
      {hint !== undefined && (
        <p className="hint" id={hintId}>
          {hint}
        </p>
      )}
      {error !== undefined && (
        <p className="error" id={errorId}>
          <Icon name="alert" />
          {error}
        </p>
      )}
    </div>
  );
}
