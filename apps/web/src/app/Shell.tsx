// Application frame: skip link, opaque top bar with primary navigation and Search, the phone
// Menu sheet, the shortcut list and the route outlet (docs/design/knowledge-ui/README.md §3).
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { Link, Outlet, parseSearch, useLocation, useNavigate } from './nav.tsx';
import { SessionNotice } from './SessionNotice.tsx';

import { Appearance } from '../components/Appearance.tsx';
import { Modal, ModalBody } from '../components/Modal.tsx';
import { Icon } from '../components/ui.tsx';
import { isTextTarget } from '../lib/hooks.ts';
import { getSetting } from '../lib/settings.ts';
import { S } from '../lib/strings.ts';

interface ShellApi {
  readonly openShortcuts: () => void;
}

const ShellContext = createContext<ShellApi>({ openShortcuts: () => undefined });

export function useShell(): ShellApi {
  return useContext(ShellContext);
}

type Area = 'library' | 'sources' | 'trash' | 'settings';

function areaOf(pathname: string): Area | null {
  if (pathname.startsWith('/trash')) return 'trash';
  if (pathname.startsWith('/sources')) return 'sources';
  if (pathname.startsWith('/settings')) return 'settings';
  if (
    pathname === '/' ||
    pathname.startsWith('/library') ||
    pathname.startsWith('/articles') ||
    pathname.startsWith('/changes') ||
    pathname.startsWith('/sections')
  ) {
    return 'library';
  }
  return null;
}

function NavItem({
  area,
  current,
  pathname,
  icon,
  children,
  onNavigate,
}: {
  area: Area;
  current: Area | null;
  pathname: string;
  icon?: 'folder' | 'trash' | 'book';
  children: ReactNode;
  onNavigate?: () => void;
}) {
  const to = `/${area}`;
  const ariaCurrent = current !== area ? undefined : pathname === to ? 'page' : 'true';
  return (
    <Link
      to={to}
      className="nav-link"
      aria-current={ariaCurrent}
      onClick={onNavigate}
      data-nav={area}
    >
      {icon !== undefined && <Icon name={icon} />}
      {children}
    </Link>
  );
}

export function Shell() {
  const location = useLocation();
  const pathname = location.pathname;
  const query = pathname === '/search' ? parseSearch(location.search)['q'] : undefined;
  const searchQuery = typeof query === 'string' ? query : undefined;
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const topField = useRef<HTMLInputElement>(null);
  const current = areaOf(pathname);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTextTarget(event.target) || !getSetting('singleKeyShortcuts')) return;
      if (event.key === '/') {
        event.preventDefault();
        const field = topField.current;
        if (field !== null && field.offsetParent !== null) {
          field.focus();
        } else {
          void navigate({ to: '/search', search: { q: undefined } }).then(() => {
            requestAnimationFrame(() => document.getElementById('q-page')?.focus());
          });
        }
      } else if (event.key === '?') {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [navigate]);

  return (
    <ShellContext.Provider
      value={{
        openShortcuts: () => {
          setShortcutsOpen(true);
        },
      }}
    >
      <a className="skip-link" href="#main">
        {S.skipToContent}
      </a>
      <header className="topbar">
        <div className="topbar__inner">
          <button
            className="btn btn--quiet menu-btn"
            type="button"
            aria-haspopup="dialog"
            onClick={() => {
              setMenuOpen(true);
            }}
          >
            <Icon name="menu" />
            {S.nav.menu}
          </button>
          <Link className="brand" to="/library">
            <span className="brand__mark" aria-hidden="true" />
            {S.appName}
          </Link>
          <nav className="primary-nav" aria-label={S.nav.primary}>
            <ul>
              <li>
                <NavItem area="library" current={current} pathname={pathname} icon="folder">
                  {S.nav.library}
                </NavItem>
              </li>
              <li>
                <NavItem area="sources" current={current} pathname={pathname} icon="book">
                  {S.nav.sources}
                </NavItem>
              </li>
              <li>
                <NavItem area="trash" current={current} pathname={pathname} icon="trash">
                  {S.nav.trash}
                </NavItem>
              </li>
              <li>
                <NavItem area="settings" current={current} pathname={pathname}>
                  {S.nav.settings}
                </NavItem>
              </li>
            </ul>
          </nav>
          <span className="topbar__spacer" />
          <form
            className="search-form"
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              const q = new FormData(event.currentTarget).get('q');
              void navigate({
                to: '/search',
                search: { q: typeof q === 'string' ? q.trim() : '' },
              });
            }}
          >
            <label htmlFor="q-top">{S.nav.search}</label>
            <span className="search-form__field">
              <Icon name="search" />
              <input
                key={searchQuery ?? ''}
                ref={topField}
                id="q-top"
                name="q"
                type="search"
                placeholder={S.nav.searchPlaceholder}
                autoComplete="off"
                aria-keyshortcuts="/"
                defaultValue={searchQuery ?? ''}
              />
              <kbd aria-hidden="true">/</kbd>
            </span>
          </form>
          <Link className="btn btn--quiet search-btn" to="/search" search={{ q: undefined }}>
            <Icon name="search" />
            <span className="btn__label">{S.nav.search}</span>
          </Link>
        </div>
      </header>

      <SessionNotice />

      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>

      <Modal
        open={menuOpen}
        onClose={() => {
          setMenuOpen(false);
        }}
        title={S.nav.menuTitle}
        variant="sheet"
        showClose
      >
        <ModalBody>
          <nav aria-label={`${S.nav.primary} (menu)`}>
            <ul className="tree">
              {(['library', 'sources', 'trash', 'settings'] as const).map((area) => (
                <li key={area}>
                  <NavItem
                    area={area}
                    current={current}
                    pathname={pathname}
                    onNavigate={() => {
                      setMenuOpen(false);
                    }}
                  >
                    <span>{S.nav[area]}</span>
                  </NavItem>
                </li>
              ))}
            </ul>
          </nav>
          <Appearance showHints={false} />
        </ModalBody>
      </Modal>

      <Modal
        open={shortcutsOpen}
        onClose={() => {
          setShortcutsOpen(false);
        }}
        title={S.settings.shortcutsTitle}
        showClose
      >
        <ModalBody>
          <dl className="shortcuts">
            {S.settings.shortcuts.map(([keys, text]) => (
              <div key={keys} className="shortcuts__row">
                <dt>
                  {keys.split(' ').map((key) => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </ModalBody>
      </Modal>
    </ShellContext.Provider>
  );
}
