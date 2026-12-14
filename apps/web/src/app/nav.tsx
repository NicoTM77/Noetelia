// Navigation of the single-page application: links, programmatic navigation, the location, and a
// blocker for unsaved work. History API only (the server answers the document for every client
// route, SECURITY.md §4.3.7); no dependency (a router library would add a shipped dependency whose
// licence D-007 does not allow, and the application needs ten routes).
//
// - `to` is a path pattern with `$name` placeholders (`/articles/$articleId`); `params` fill them.
// - Search parameters are plain query strings (`?folder=…&tag=…&tag=…`), so views are linkable.
// - Nothing here retries or redirects by itself; a `Link` is a real `<a href>` and still works
//   with a middle click, "open in new tab" and without script.
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';

import { markClientNavigation } from '../lib/hooks.ts';

export type SearchValues = Record<string, unknown>;

export interface NavTarget {
  readonly to: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly search?: SearchValues;
  readonly hash?: string;
  readonly replace?: boolean;
  /** The initial redirect from `/`: not a user navigation, so focus is not moved. */
  readonly quiet?: boolean;
}

export interface AppLocation {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

// --- search strings -----------------------------------------------------------------------------

const ARRAY_KEYS = new Set(['tag']);

/** `?a=1&tag=x&tag=y` to `{ a: '1', tag: ['x', 'y'] }` (`tag` is always a list). */
export function parseSearch(search: string): Record<string, unknown> {
  const params = new URLSearchParams(search);
  const out: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    out[key] = ARRAY_KEYS.has(key) ? all : all.length === 1 ? all[0] : all;
  }
  return out;
}

export function stringifySearch(search: SearchValues | undefined): string {
  if (search === undefined) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value as unknown[]) {
        if (typeof item === 'string') params.append(key, item);
      }
    } else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      params.append(key, String(value));
    }
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/** Fills `$name` placeholders (percent-encoded) and appends search and hash. */
export function buildHref(target: NavTarget): string {
  const path = target.to.replace(/\$([A-Za-z][A-Za-z0-9]*)/g, (_match, name: string) => {
    const value = target.params?.[name];
    if (value === undefined) throw new Error(`missing route parameter ${name} for ${target.to}`);
    return encodeURIComponent(value);
  });
  const hash = target.hash === undefined || target.hash === '' ? '' : `#${target.hash}`;
  return `${path}${stringifySearch(target.search)}${hash}`;
}

/** Matches `/articles/$articleId/edit` against a pathname; `null` when it does not match. */
export function matchPattern(pattern: string, pathname: string): Record<string, string> | null {
  const want = pattern.split('/').filter(Boolean);
  const have = pathname.split('/').filter(Boolean);
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (const [index, segment] of want.entries()) {
    const actual = have[index];
    if (actual === undefined) return null;
    if (segment.startsWith('$')) {
      try {
        params[segment.slice(1)] = decodeURIComponent(actual);
      } catch {
        return null;
      }
    } else if (segment !== actual) {
      return null;
    }
  }
  return params;
}

// --- the location store ----------------------------------------------------------------------------

const listeners = new Set<() => void>();

function currentHref(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

/** The address the page showed before the last navigation event (for Back/forward blocking). */
let previousHref = typeof window === 'undefined' ? '/' : currentHref();

function publish(): void {
  previousHref = currentHref();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function parseLocation(href: string): AppLocation {
  const url = new URL(href, 'http://localhost');
  return { pathname: url.pathname, search: url.search, hash: url.hash.slice(1) };
}

/** The current location; re-renders on every navigation and on back/forward. */
export function useLocation(): AppLocation {
  const href = useSyncExternalStore(subscribe, currentHref, () => '/');
  return useMemo(() => parseLocation(href), [href]);
}

// --- blockers (unsaved work) -------------------------------------------------------------------------

interface BlockerEntry {
  readonly shouldBlock: () => boolean;
  readonly onBlocked: (proceed: () => void) => void;
}
const blockers = new Set<BlockerEntry>();
let bypass = false;

function activeBlocker(): BlockerEntry | undefined {
  if (bypass) return undefined;
  return [...blockers].find((entry) => entry.shouldBlock());
}

function commit(href: string, replace: boolean, quiet = false): void {
  if (replace) window.history.replaceState(null, '', href);
  else window.history.pushState(null, '', href);
  if (!quiet) markClientNavigation();
  publish();
}

/** Navigates, unless a blocker holds the navigation back until the user decides. */
export function navigateTo(target: NavTarget): Promise<void> {
  const href = buildHref(target);
  const replace = target.replace === true;
  if (href === currentHref()) return Promise.resolve();
  const blocker = activeBlocker();
  if (blocker !== undefined) {
    blocker.onBlocked(() => {
      commit(href, replace);
    });
    return Promise.resolve();
  }
  commit(href, replace, target.quiet === true);
  return Promise.resolve();
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    const arrived = currentHref();
    const previous = parseLocation(previousHref);
    const now = parseLocation(arrived);
    const blocker = activeBlocker();
    // A fragment link on the same page is not a navigation away.
    if (
      blocker === undefined ||
      (previous.pathname === now.pathname && previous.search === now.search)
    ) {
      if (previous.pathname !== now.pathname) markClientNavigation();
      publish();
      return;
    }
    // Back/forward cannot be cancelled: put the page the user was on back, then ask.
    window.history.pushState(null, '', previousHref);
    blocker.onBlocked(() => {
      commit(arrived, false);
    });
  });
}

export interface BlockerOptions {
  /** True while leaving the page would lose work. */
  readonly shouldBlockFn: () => boolean;
  /** Also ask the browser before the tab is closed or reloaded. */
  readonly enableBeforeUnload?: () => boolean;
}

export type Blocker =
  { status: 'idle' } | { status: 'blocked'; proceed: () => void; reset: () => void };

export function useBlocker(options: BlockerOptions): Blocker {
  const [pending, setPending] = useState<{ proceed: () => void } | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  useEffect(() => {
    const entry: BlockerEntry = {
      shouldBlock: () => latest.current.shouldBlockFn(),
      onBlocked: (proceed) => {
        setPending({ proceed });
      },
    };
    previousHref = currentHref();
    blockers.add(entry);
    const beforeUnload = (event: BeforeUnloadEvent): void => {
      if (latest.current.enableBeforeUnload?.() === true) event.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      blockers.delete(entry);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);
  if (pending === null) return { status: 'idle' };
  return {
    status: 'blocked',
    proceed: () => {
      setPending(null);
      bypass = true;
      try {
        pending.proceed();
      } finally {
        bypass = false;
      }
    },
    reset: () => {
      setPending(null);
    },
  };
}

// --- components and hooks ---------------------------------------------------------------------------------

export function useNavigate(): (target: NavTarget) => Promise<void> {
  return navigateTo;
}

export interface LinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>, NavTarget {
  readonly children?: ReactNode;
}

export function Link({ to, params, search, hash, replace, onClick, children, ...rest }: LinkProps) {
  const target: NavTarget = {
    to,
    ...(params === undefined ? {} : { params }),
    ...(search === undefined ? {} : { search }),
    ...(hash === undefined ? {} : { hash }),
    ...(replace === undefined ? {} : { replace }),
  };
  const href = buildHref(target);
  const handle = (event: MouseEvent<HTMLAnchorElement>): void => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (rest.target !== undefined && rest.target !== '_self')
    ) {
      return;
    }
    event.preventDefault();
    void navigateTo(target);
  };
  return (
    <a {...rest} href={href} onClick={handle}>
      {children}
    </a>
  );
}

// --- the matched route ------------------------------------------------------------------------------------

const OutletContext = createContext<ReactNode>(null);

/** Provides the matched route's element to the `Outlet` of the shell. */
export function OutletProvider({ element, children }: { element: ReactNode; children: ReactNode }) {
  return <OutletContext.Provider value={element}>{children}</OutletContext.Provider>;
}

export function Outlet(): ReactNode {
  return useContext(OutletContext);
}
