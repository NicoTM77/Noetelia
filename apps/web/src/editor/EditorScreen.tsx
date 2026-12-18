// Editor with live preview (docs/design/knowledge-ui/README.md §4.3). This module is a lazy chunk:
// CodeMirror, the parser and the diff code are not part of the initial bundle (D-078).
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';

import { Link, useBlocker, useNavigate } from '../app/nav.tsx';
import { useQueryClient } from '@tanstack/react-query';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { Banner, ErrorBanner, Icon, Skeleton, useAnnounce } from '../components/ui.tsx';
import { isApiError, request, type ApiError, type ProblemItem } from '../lib/api.ts';
import { changedCount, diffLines, withContext } from '../lib/diff.ts';
import { useEffectiveTheme, usePageTitle } from '../lib/hooks.ts';
import {
  alignSectionIds,
  nestByLevel,
  type HeadingNode,
  type KnownHeading,
} from '../lib/headings.ts';
import { keys, useArticleDocument } from '../lib/queries.ts';
import { getSetting, setSetting, useSetting } from '../lib/settings.ts';
import { registerUnsavedWork } from '../lib/session.ts';
import { S } from '../lib/strings.ts';
import { sourceLabel } from '../lib/sources.ts';
import type { Article, MediaDescriptor, SourceSummary } from '../lib/types.ts';
import { ArticleNotAvailable } from '../screens/Article.tsx';

import { analyze, serverProblems, type Analysis, type EditorProblem } from './analysis.ts';
import { CitationDialog, type CitationSubmit } from './CitationDialog.tsx';
import {
  findCitations,
  formatAttributes,
  formatCitation,
  hasPrecedingText,
  inIntroduction,
  locatorSummary,
  type CitationDirective,
} from './citations.ts';
import { createEditor, documentNonce, type EditorHandle } from './cm.ts';
import { DiffView } from './DiffView.tsx';
import { CalloutDialog, ClaimDialog, MediaDetailsDialog } from './InsertDialogs.tsx';
import { escapeDirectiveLabel } from './InsertDialogs.tsx';
import { findInserts, insertAt, type EditableInsert } from './inserts.ts';
import { escapeLabel, LinkPicker, type PickerItem } from './Pickers.tsx';
import { placeOfEdit, revealInPreview } from './previewScroll.ts';
import { Preview, type PreviewData } from './Preview.tsx';
import { SaveDialog } from './SaveDialog.tsx';
import { UploadDialog } from './UploadDialog.tsx';

type Tab = 'write' | 'preview' | 'outline';
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'write', label: S.editor.write },
  { id: 'preview', label: S.editor.preview },
  { id: 'outline', label: S.editor.outline },
];

// --- the CodeMirror host -----------------------------------------------------------------------

function CodeMirrorHost({
  initial,
  handleRef,
  onChange,
  onSave,
  onInsertLink,
  onToggleTab,
  onCursor,
  onEdit,
}: {
  initial: string;
  handleRef: { current: EditorHandle | null };
  onChange: (text: string) => void;
  onSave: () => void;
  onInsertLink: () => void;
  onToggleTab: () => void;
  onCursor: (head: number) => void;
  onEdit: (at: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const dark = useEffectiveTheme() === 'dark';
  const tabIndents = useSetting('tabIndents');
  const callbacks = useRef({ onChange, onSave, onInsertLink, onToggleTab, onCursor, onEdit });
  useEffect(() => {
    callbacks.current = { onChange, onSave, onInsertLink, onToggleTab, onCursor, onEdit };
  });
  const first = useRef({ dark, tabIndents, initial });

  useEffect(() => {
    const parent = host.current;
    if (parent === null) return;
    const editor = createEditor({
      parent,
      nonce: documentNonce(),
      doc: first.current.initial,
      dark: first.current.dark,
      tabIndents: first.current.tabIndents,
      describedBy: 'source-help',
      onChange: (text) => {
        callbacks.current.onChange(text);
      },
      onSave: () => {
        callbacks.current.onSave();
      },
      onInsertLink: () => {
        callbacks.current.onInsertLink();
      },
      onToggleTabIndents: () => {
        callbacks.current.onToggleTab();
      },
      onCursor: (head) => {
        callbacks.current.onCursor(head);
      },
      onEdit: (at) => {
        callbacks.current.onEdit(at);
      },
    });
    handleRef.current = editor;
    return () => {
      handleRef.current = null;
      editor.destroy();
    };
  }, [handleRef]);

  useEffect(() => {
    handleRef.current?.setDark(dark);
  }, [dark, handleRef]);
  useEffect(() => {
    handleRef.current?.setTabIndents(tabIndents);
  }, [tabIndents, handleRef]);

  return <div className="cm-host" ref={host} />;
}

// --- screen ------------------------------------------------------------------------------------

export function EditorScreen({ articleId }: { articleId: string }) {
  const query = useArticleDocument(articleId);
  const announce = useAnnounce();
  usePageTitle(
    query.data === undefined ? undefined : S.editor.pageTitle(query.data.data.title),
    announce,
  );

  if (query.isPending) {
    return (
      <div className="page">
        <Skeleton rows={4} label={S.loading} />
      </div>
    );
  }
  if (query.isError) {
    if (isApiError(query.error) && query.error.code === 'not_found') return <ArticleNotAvailable />;
    return (
      <div className="page">
        <ErrorBanner error={query.error} what="the editor" onRetry={() => void query.refetch()} />
      </div>
    );
  }
  const loaded = query.data;
  return (
    <EditorSession
      key={`${loaded.data.id}:${loaded.revision ?? loaded.data.revision}`}
      article={loaded.data}
      revision={loaded.revision ?? loaded.data.revision}
      reload={async () => {
        const fresh = await query.refetch();
        return fresh.data;
      }}
    />
  );
}

type OutlineHeading = Analysis['headings'][number];

/** One level of the editor's outline; each heading's own sub-headings nest below it. */
function OutlineItems({
  nodes,
  onGo,
}: {
  nodes: readonly HeadingNode<OutlineHeading>[];
  onGo: (heading: OutlineHeading) => void;
}) {
  return nodes.map(({ item, children }) => (
    <li key={`${String(item.line)}-${item.title}`}>
      <button
        className="pane-link"
        type="button"
        data-depth={item.level}
        onClick={() => {
          onGo(item);
        }}
      >
        <span>{item.title}</span>
      </button>
      {children.length > 0 && (
        <ul>
          <OutlineItems nodes={children} onGo={onGo} />
        </ul>
      )}
    </li>
  ));
}

function knownHeadings(article: Article): KnownHeading[] {
  const document = article.document;
  if (document === undefined) return [];
  const titles = analyze(document.source).headings;
  return document.headings.map((heading, index) => ({
    sectionId: heading.section_id,
    level: heading.level,
    title: titles[index]?.title ?? '',
  }));
}

/** What an insert is called in the list of inserts: its text, shortened. */
function insertTitle(item: EditableInsert): string {
  const clip = (text: string): string => (text.length > 60 ? `${text.slice(0, 57)}…` : text);
  switch (item.type) {
    case 'claim':
      return clip(item.statement);
    case 'callout':
      return item.collapsibleTitle === null
        ? S.callout[item.kind]
        : `${S.callout[item.kind]}: ${clip(item.collapsibleTitle)}`;
    case 'media':
      return clip(item.text === '' ? (S.editor.insertNames['media'] ?? '') : item.text);
    case 'link':
      return clip(item.label);
    case 'citation':
      return '';
  }
}

function insertDetail(item: EditableInsert): string {
  const where = S.editor.citationLine(item.line);
  switch (item.type) {
    case 'claim':
      return `${S.editor.insertNames['claim'] ?? ''} · ${where}`;
    case 'callout':
      return `${S.editor.insertNames['callout'] ?? ''}${item.collapsibleTitle === null ? '' : ' · collapsible'} · ${where}`;
    case 'media':
      return `${item.directive}${item.decorative ? ' · decorative' : ''} · ${where}`;
    case 'link':
      return `${item.target.kind} · ${where}`;
    case 'citation':
      return where;
  }
}

interface SessionProps {
  readonly article: Article;
  readonly revision: string;
  readonly reload: () => Promise<{ data: Article; revision: string | undefined } | undefined>;
}

function EditorSession({ article, revision: initialRevision, reload }: SessionProps) {
  const announce = useAnnounce();
  const navigate = useNavigate();
  const client = useQueryClient();
  const articleId = article.id;
  const handle = useRef<EditorHandle | null>(null);
  // A new article has no text. It opens with its title as the first heading, so that the first
  // paragraph is a section's text: a citation, claim, callout or image is allowed there, while the
  // text before the first heading is only the plain-text summary. Nothing is saved until the
  // author changes something (the seed is the unsaved-changes baseline).
  const savedSource = article.document?.source ?? '';
  const seeded = savedSource.trim() === '';
  const initialSource = seeded ? `# ${article.title}\n\n` : savedSource;

  const [baseline, setBaseline] = useState(initialSource);
  const [source, setSource] = useState(initialSource);
  const [revision, setRevision] = useState(initialRevision);
  const [known, setKnown] = useState<KnownHeading[]>(() => knownHeadings(article));
  const [saved, setSaved] = useState<number | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>('write');
  const [analysis, setAnalysis] = useState<Analysis>(() => analyze(initialSource));
  const analyzedSource = useRef(initialSource);
  const [lastGood, setLastGood] = useState<PreviewData | null>(analysis.preview);
  const [server, setServer] = useState<EditorProblem[]>([]);
  const [conflict, setConflict] = useState<{ error: ApiError; current: Article | null } | null>(
    null,
  );
  const [compareOpen, setCompareOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [citeOpen, setCiteOpen] = useState(false);
  const [canCitePreceding, setCanCitePreceding] = useState(false);
  const [calloutOpen, setCalloutOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  // The offset of the cursor, and the insert (callout, claim, image, link) being edited in place:
  // the dialog that inserted it is opened on it. `original` is its text when the dialog opened,
  // so a change made meanwhile is noticed instead of overwritten.
  const [cursor, setCursor] = useState(0);
  const [reopen, setReopen] = useState<{ insert: EditableInsert; original: string } | null>(null);
  // The citation being edited; absent while a new one is inserted.
  const [editing, setEditing] = useState<CitationDirective | undefined>();
  // What the author added in this session and the saved article does not list yet: files that were
  // uploaded and sources that were created. The preview needs them before the first save.
  const [addedMedia, setAddedMedia] = useState<readonly MediaDescriptor[]>([]);
  const [addedSources, setAddedSources] = useState<readonly SourceSummary[]>([]);
  const tabIndents = useSetting('tabIndents');
  const dirty = source !== baseline;
  const leaving = useRef(false);
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  // The cursor starts after the seeded heading (no focus is taken from the page heading).
  useEffect(() => {
    const view = handle.current?.view;
    if (seeded && view !== undefined)
      view.dispatch({ selection: { anchor: view.state.doc.length } });
  }, [seeded]);
  // A lost session must not navigate away while the text is unsaved (src/lib/session.ts).
  useEffect(() => registerUnsavedWork(() => dirtyRef.current), []);
  const selectionRef = useRef('');
  const [selectionText, setSelectionText] = useState('');

  // Live diagnostics and preview, off the typing path.
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = analyze(source);
      analyzedSource.current = source;
      setAnalysis(next);
      if (next.preview !== null) setLastGood(next.preview);
    }, 150);
    return () => {
      clearTimeout(timer);
    };
  }, [source]);

  // The preview follows an edit (not a move of the cursor): where the last change ended waits here
  // until the preview shows that text, and is then brought into view (src/editor/previewScroll.ts).
  const previewRegion = useRef<HTMLDivElement>(null);
  const pendingEdit = useRef<number | null>(null);
  useEffect(() => {
    const region = previewRegion.current;
    const offset = pendingEdit.current;
    const preview = analysis.preview;
    // A hidden preview (the Write tab on a narrow screen) has no size: the edit stays pending and
    // is revealed when the tab opens. Text with problems keeps the last good preview: it waits.
    if (region === null || offset === null || preview === null || region.clientHeight === 0) return;
    pendingEdit.current = null;
    revealInPreview(
      region,
      placeOfEdit(analyzedSource.current, offset, analysis.headings),
      preview.sections.length,
      (section) =>
        (section === null ? preview.tldr : (preview.sections[section]?.blocks ?? [])).length,
    );
  }, [analysis, tab]);

  const problems = useMemo<EditorProblem[]>(
    () => [...analysis.problems, ...server],
    [analysis, server],
  );
  useEffect(() => {
    handle.current?.setProblems(problems.filter((p) => p.to > p.from));
  }, [problems]);

  const blocker = useBlocker({
    shouldBlockFn: () => dirtyRef.current && !leaving.current,
    enableBeforeUnload: () => dirtyRef.current,
  });

  const onChange = useCallback((text: string) => {
    setSource(text);
    setServer([]);
  }, []);

  const rememberSelection = (): string => {
    const view = handle.current?.view;
    if (view === undefined) return '';
    const { from, to } = view.state.selection.main;
    selectionRef.current = from === to ? '' : view.state.sliceDoc(from, to);
    // The dialogs show the selection, so it is state as well as a ref (a ref is not read in render).
    setSelectionText(selectionRef.current);
    return selectionRef.current;
  };

  const openSave = (): void => {
    // A clean editor has nothing to save (the button is disabled too): this guards the keyboard.
    if (!dirty) {
      announce(S.editor.nothingToSave);
      return;
    }
    if (analysis.problems.length > 0) {
      announce(`Fix ${S.editor.problems(analysis.problems.length)} before saving.`);
      document.getElementById('problems-heading')?.focus();
      return;
    }
    setSaveOpen(true);
  };
  const openLink = (): void => {
    rememberSelection();
    setLinkOpen(true);
  };
  const toggleTab = (): void => {
    const next = !getSetting('tabIndents');
    setSetting('tabIndents', next);
    announce(next ? S.editor.tabIndentOn : S.editor.tabIndentOff);
  };

  // Ctrl/Cmd+S outside the editor field (inside it CodeMirror handles the key).
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented) return; // the editor field already handled it
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        openSave();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  });

  const sectionIds = useMemo(
    () => alignSectionIds(known, analysis.headings),
    [known, analysis.headings],
  );

  const insert = (text: string): void => {
    handle.current?.insertAtCursor(text);
  };

  const pick = (item: PickerItem): void => {
    insert(item.insert(selectionRef.current));
    setLinkOpen(false);
  };

  // The bundle the preview renders against: what the saved article lists, plus what was added in
  // this session. A file that was just uploaded or a source that was just created is not listed by
  // the saved article until it is saved, and without it the preview would show it as unavailable.
  const included = useMemo(
    () => ({
      ...article.included,
      media: [
        ...article.included.media,
        ...addedMedia.filter((m) => !article.included.media.some((known) => known.id === m.id)),
      ],
      sources: [
        ...article.included.sources,
        ...addedSources.filter((s) => !article.included.sources.some((known) => known.id === s.id)),
      ],
    }),
    [article.included, addedMedia, addedSources],
  );
  const knownSources = useMemo(
    () => new Map(included.sources.map((s) => [s.id, s] as const)),
    [included.sources],
  );
  const deferredSource = useDeferredValue(source);
  const citations = useMemo(() => findCitations(deferredSource), [deferredSource]);
  const inserts = useMemo(() => findInserts(deferredSource), [deferredSource]);
  const otherInserts = useMemo(() => inserts.filter((i) => i.type !== 'citation'), [inserts]);
  const atCursor = useMemo(() => insertAt(deferredSource, cursor), [deferredSource, cursor]);

  // Directives (citation, claim, callout, image) are not allowed in the summary before the first
  // heading (`directive_context`). Instead of inserting something that cannot be saved, offer to
  // put the text under a heading and then carry on with the chosen action.
  const [introGuard, setIntroGuard] = useState<(() => void) | null>(null);
  const guardIntro = (proceed: () => void): void => {
    const view = handle.current?.view;
    if (
      view !== undefined &&
      inIntroduction(view.state.doc.toString(), view.state.selection.main.from)
    ) {
      setIntroGuard(() => proceed);
      return;
    }
    proceed();
  };
  const addHeadingAndContinue = (): void => {
    const view = handle.current?.view;
    const proceed = introGuard;
    setIntroGuard(null);
    if (view === undefined) return;
    const { from, to } = view.state.selection.main;
    const heading = `# ${article.title}\n\n`;
    view.dispatch({
      changes: { from: 0, insert: heading },
      selection: { anchor: from + heading.length, head: to + heading.length },
    });
    view.focus();
    // The selection text was remembered before the guard; it is unchanged by the heading.
    proceed?.();
  };

  const openCitation = (): void => {
    rememberSelection();
    const view = handle.current?.view;
    setCanCitePreceding(
      view !== undefined &&
        hasPrecedingText(view.state.doc.toString(), view.state.selection.main.from),
    );
    setEditing(undefined);
    setCiteOpen(true);
  };
  const openEditCitation = (target: CitationDirective): void => {
    setEditing(target);
    setCiteOpen(true);
  };

  /** Opens the dialog that inserted this insert, filled with what it says now. */
  const editInsert = (target: EditableInsert): void => {
    const view = handle.current?.view;
    if (view === undefined) return;
    if (target.type === 'citation') {
      rememberSelection();
      setEditing(target.citation);
      setCiteOpen(true);
      return;
    }
    if (target.type === 'claim' && !target.editable) {
      announce(S.editor.claimNested);
      setTab('write');
      handle.current?.focusAt(target.from, target.to);
      return;
    }
    setReopen({ insert: target, original: view.state.sliceDoc(target.from, target.to) });
  };

  /** Replaces the text of the insert that is being edited, if it is still where it was. */
  const rewrite = (from: number, to: number, original: string, text: string): boolean => {
    const view = handle.current?.view;
    if (view === undefined) return false;
    if (view.state.sliceDoc(from, to) !== original) {
      announce(S.editor.insertMoved);
      return false;
    }
    view.dispatch({ changes: { from, to, insert: text } });
    announce(S.editor.insertUpdated, { toast: true });
    return true;
  };
  const closeReopen = (): void => {
    setReopen(null);
    handle.current?.view.focus();
  };
  const reopened = reopen?.insert;

  const closeCitation = (): void => {
    setCiteOpen(false);
    setEditing(undefined);
    handle.current?.view.focus();
  };
  const submitCitation = ({ values, label: supportedText, sources }: CitationSubmit): void => {
    const view = handle.current?.view;
    if (view === undefined) return;
    setAddedSources((current) => [
      ...current,
      ...sources.filter((s) => !current.some((known) => known.id === s.id)),
    ]);
    if (editing !== undefined) {
      // The text may have changed while the dialog was open: find the citation again by its id.
      const now = findCitations(view.state.doc.toString()).find((c) => c.id === editing.id);
      if (now === undefined) {
        announce(S.editor.citationMoved);
      } else {
        view.dispatch({
          changes: { from: now.attrsFrom, to: now.attrsTo, insert: formatAttributes(values) },
        });
        announce(S.editor.citationUpdated, { toast: true });
      }
    } else {
      // The text the citation supports: what was selected, as the author left it in the dialog.
      insert(formatCitation(values, supportedText === null ? null : escapeLabel(supportedText)));
      announce(S.editor.citationInserted, { toast: true });
    }
    closeCitation();
  };

  const hideInsertMenu = (): void => {
    const menu = document.getElementById('insert-menu');
    if (menu !== null && typeof menu.hidePopover === 'function') menu.hidePopover();
  };

  const status = !dirty
    ? saved !== undefined
      ? S.editor.saved(saved)
      : S.editor.unchanged
    : S.editor.unsaved;

  // --- save results ---
  const onSaved = (updated: Article, token: string | undefined): void => {
    const newSource = source;
    setBaseline(newSource);
    setRevision(token ?? updated.revision);
    setSaved(updated.save?.revision_number ?? null);
    setServer([]);
    setConflict(null);
    const headings = updated.save?.headings;
    const titles = analyze(newSource).headings;
    if (headings !== undefined) {
      setKnown(
        headings.map((heading, index) => ({
          sectionId: heading.section_id,
          level: heading.level,
          title: titles[index]?.title ?? '',
        })),
      );
    }
    announce(S.editor.saved(updated.save?.revision_number ?? null), { toast: true });
    void client.invalidateQueries({ queryKey: keys.article(articleId), exact: true });
    void client.invalidateQueries({ queryKey: ['articles'] });
    void client.invalidateQueries({ queryKey: keys.revisions('article', articleId) });
    void client.invalidateQueries({ queryKey: ['changes'] });
    void client.invalidateQueries({ queryKey: ['sources'] });
    // Where a source is cited (Sources, Cited in) follows the saved text: a citation removed or
    // added here changes it.
    void client.invalidateQueries({ queryKey: ['source'] });
  };

  const onStale = (error: ApiError): void => {
    setConflict({ error, current: null });
    // One read to name the current revision; the write itself is never retried.
    void request<Article>(`/articles/${articleId}`, { query: { include: ['document'] } }).then(
      ({ data }) => {
        setConflict((existing) => (existing === null ? existing : { ...existing, current: data }));
      },
      () => undefined,
    );
  };

  const onServerProblems = (items: readonly ProblemItem[]): void => {
    const mapped = serverProblems(source, items);
    setServer(mapped);
    announce(`The server found ${S.editor.problems(mapped.length)}.`);
    document.getElementById('problems-heading')?.focus();
  };

  const copyText = (): void => {
    void navigator.clipboard.writeText(source).then(
      () => {
        announce(S.editor.conflictCopied);
      },
      () => {
        handle.current?.view.dispatch({ selection: { anchor: 0, head: source.length } });
        handle.current?.view.focus();
      },
    );
  };

  const discardAndReload = async (): Promise<void> => {
    const fresh = await reload();
    if (fresh === undefined) return;
    leaving.current = true;
    // The session is keyed by revision: loading the current version remounts it with new text.
    void client.invalidateQueries({ queryKey: keys.articleDocument(articleId) });
    setConflict(null);
    setReloadOpen(false);
    leaving.current = false;
  };

  const goTo = (problem: EditorProblem): void => {
    if (problem.line === 0) return;
    setTab('write');
    requestAnimationFrame(() => {
      handle.current?.focusAt(problem.from, problem.to);
    });
  };

  // The outline nests by heading level, as the reader's does; it follows every edit.
  const outline = useMemo(() => nestByLevel(analysis.headings), [analysis.headings]);
  const goToHeading = (heading: OutlineHeading): void => {
    setTab('write');
    requestAnimationFrame(() => {
      const view = handle.current?.view;
      if (view === undefined) return;
      handle.current?.focusAt(
        view.state.doc.line(Math.min(heading.line, view.state.doc.lines)).from,
      );
    });
  };

  const tabKey = (event: KeyboardEvent<HTMLElement>): void => {
    const index = TABS.findIndex((t) => t.id === tab);
    const last = TABS.length - 1;
    const moves: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = TABS[next];
    if (target !== undefined) {
      setTab(target.id);
      document.getElementById(`tab-${target.id}`)?.focus();
    }
  };

  const serverSource = conflict?.current?.document?.source;
  const diffToServer = useMemo(
    () => (serverSource === undefined ? [] : withContext(diffLines(serverSource, source), 3)),
    [serverSource, source],
  );

  return (
    <div className="page">
      <div className="page__head">
        <div className="page__titles">
          <p className="eyebrow">{S.editor.editingLabel}</p>
          <h1 tabIndex={-1} lang={article.language}>
            {article.title}
          </h1>
        </div>
        <div className="page__actions">
          {/* A link, not a button: leaving with unsaved text is stopped by the navigation guard. */}
          <Link
            className="btn"
            to="/articles/$articleId"
            params={{ articleId }}
            data-testid="view-article"
          >
            <Icon name="eye" />
            {S.editor.viewArticle}
            <span className="visually-hidden">: {article.title}</span>
          </Link>
        </div>
      </div>
      <div className="editor-bar" role="group" aria-label={S.editor.actions}>
        <p className="status" role="status" data-testid="editor-status" data-dirty={dirty}>
          <Icon name={dirty ? 'info' : 'check'} />
          <span>{status}</span>
        </p>
        <button
          className="btn"
          type="button"
          popoverTarget="insert-menu"
          onClick={() => {
            rememberSelection();
          }}
        >
          <Icon name="plus" />
          {S.editor.insert}
          <Icon name="chevron" />
        </button>
        <button
          className="btn"
          type="button"
          onClick={() => {
            guardIntro(() => {
              setUploadOpen(true);
            });
          }}
        >
          <Icon name="upload" />
          {S.editor.uploadMedia}
        </button>
        <button
          className="btn"
          type="button"
          onClick={() => {
            if (dirty) setDiscardOpen(true);
            else void navigate({ to: '/articles/$articleId', params: { articleId } });
          }}
        >
          {S.editor.discard}
        </button>
        <button
          className="btn btn--primary"
          type="button"
          aria-keyshortcuts="Control+S Meta+S"
          disabled={!dirty}
          onClick={openSave}
        >
          {S.editor.save}
        </button>
        <div id="insert-menu" popover="auto" className="card menu">
          <button
            className="menu__item"
            type="button"
            onClick={() => {
              hideInsertMenu();
              openLink();
            }}
          >
            <span className="menu__label">{S.editor.insertLink}</span>
            <span className="menu__hint">{S.editor.insertLinkHint}</span>
          </button>
          <button
            className="menu__item"
            type="button"
            data-testid="insert-citation"
            onClick={() => {
              hideInsertMenu();
              guardIntro(openCitation);
            }}
          >
            <span className="menu__label">{S.editor.insertCitation}</span>
            <span className="menu__hint">{S.editor.insertCitationHint}</span>
          </button>
          <button
            className="menu__item"
            type="button"
            onClick={() => {
              hideInsertMenu();
              rememberSelection();
              guardIntro(() => {
                setClaimOpen(true);
              });
            }}
          >
            <span className="menu__label">{S.editor.insertClaim}</span>
            <span className="menu__hint">{S.editor.insertClaimHint}</span>
          </button>
          <button
            className="menu__item"
            type="button"
            onClick={() => {
              hideInsertMenu();
              guardIntro(() => {
                setUploadOpen(true);
              });
            }}
          >
            <span className="menu__label">{S.editor.insertMedia}</span>
            <span className="menu__hint">{S.editor.insertMediaHint}</span>
          </button>
          <button
            className="menu__item"
            type="button"
            onClick={() => {
              hideInsertMenu();
              rememberSelection();
              guardIntro(() => {
                setCalloutOpen(true);
              });
            }}
          >
            <span className="menu__label">{S.editor.insertCallout}</span>
            <span className="menu__hint">{S.editor.insertCalloutHint}</span>
          </button>
          {/* A section summary is a section write of its own, made in reading mode beside each
              heading; a link, so that unsaved text is guarded by the navigation blocker. */}
          <Link
            className="menu__item"
            to="/articles/$articleId"
            params={{ articleId }}
            data-testid="insert-summary"
          >
            <span className="menu__label">{S.editor.insertSummary}</span>
            <span className="menu__hint">{S.editor.insertSummaryHint}</span>
          </Link>
        </div>
      </div>

      {conflict !== null && (
        <Banner
          tone="warning"
          role="alert"
          id="conflict-banner"
          title={S.editor.conflictTitle}
          actions={
            <>
              <button
                className="btn btn--sm"
                type="button"
                onClick={() => {
                  setCompareOpen(true);
                }}
              >
                {S.editor.conflictCompare(conflict.current?.latest_revision?.number ?? null)}
              </button>
              <button className="btn btn--sm" type="button" onClick={copyText}>
                {S.editor.conflictCopy}
              </button>
              <button
                className="btn btn--sm"
                type="button"
                onClick={() => {
                  setReloadOpen(true);
                }}
              >
                {S.editor.conflictDiscard}
              </button>
            </>
          }
        >
          <p>{S.editor.conflictBody}</p>
        </Banner>
      )}

      <div role="tablist" aria-label={S.editor.tabs} className="tabs" id="editor-tabs">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            id={`tab-${t.id}`}
            aria-controls={`panel-${t.id}`}
            aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1}
            type="button"
            onClick={() => {
              setTab(t.id);
            }}
            onKeyDown={tabKey}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="editor-grid" id="editor-grid" data-outline="open">
        <div
          role="tabpanel"
          id="panel-outline"
          aria-labelledby="tab-outline"
          className="editor-outline pane--editor"
          hidden={tab !== 'outline'}
        >
          <aside id="editor-outline" aria-label={S.editor.outline} className="card">
            <h2 className="visually-hidden">{S.editor.outline}</h2>
            {analysis.headings.length === 0 ? (
              <p className="meta">{S.article.noOutline}</p>
            ) : (
              <ul className="tree tree--outline" data-testid="editor-outline-tree">
                <OutlineItems nodes={outline} onGo={goToHeading} />
              </ul>
            )}
            <p className="meta">{S.editor.outlineNote}</p>
          </aside>
        </div>

        <div role="tabpanel" id="panel-write" aria-labelledby="tab-write" hidden={tab !== 'write'}>
          <h2 className="visually-hidden">{S.editor.sourceHeading}</h2>
          <CodeMirrorHost
            initial={initialSource}
            handleRef={handle}
            onChange={onChange}
            onSave={openSave}
            onInsertLink={openLink}
            onToggleTab={toggleTab}
            onCursor={setCursor}
            onEdit={(at) => {
              pendingEdit.current = at;
            }}
          />
          {seeded && source === initialSource ? (
            <p className="hint" data-testid="intro-seed-hint">
              {S.editor.introSeedHint}
            </p>
          ) : null}
          {atCursor !== undefined && (
            <p className="insert-hint" data-testid="insert-hint">
              <span>{S.editor.cursorIn(S.editor.insertNames[atCursor.type] ?? atCursor.type)}</span>
              <button
                className="btn btn--sm"
                type="button"
                data-testid="insert-hint-edit"
                onClick={() => {
                  rememberSelection();
                  editInsert(atCursor);
                }}
              >
                {S.editor.editThat(S.editor.insertNames[atCursor.type] ?? atCursor.type)}
              </button>
            </p>
          )}
          <div className="editor-help">
            <p className="meta" id="source-help">
              {tabIndents ? S.editor.helpIndent : S.editor.help}
            </p>
            <button
              className="btn btn--sm btn--toggle"
              type="button"
              aria-pressed={tabIndents}
              data-testid="tab-toggle"
              aria-keyshortcuts="Control+Shift+M"
              onClick={toggleTab}
            >
              {S.editor.tabButton}
            </button>
          </div>
          <section
            className="problems"
            aria-labelledby="problems-heading"
            data-state={problems.length === 0 ? 'ok' : 'error'}
          >
            <h3 id="problems-heading" tabIndex={-1} role="status">
              {/* No problems is a calm, positive state: never the alert icon or error colour. */}
              <Icon name={problems.length === 0 ? 'check' : 'alert'} />
              {problems.length === 0
                ? S.editor.noProblems
                : S.editor.problems(problems.length) + (analysis.truncated ? '+' : '')}
            </h3>
            {problems.length > 0 && (
              <ul>
                {problems.map((problem, index) => (
                  <li key={`${problem.origin}-${String(index)}-${problem.code}`}>
                    <button
                      type="button"
                      onClick={() => {
                        goTo(problem);
                      }}
                    >
                      <code>
                        {problem.line === 0
                          ? problem.origin === 'server'
                            ? S.editor.serverProblem
                            : '—'
                          : S.editor.line(problem.line)}
                      </code>
                      <span>
                        <strong>{problem.message}</strong>
                        {problem.rule !== undefined && (
                          <span className="meta"> {problem.rule}</span>
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <details className="citations" id="citations-panel" data-testid="citations-panel">
            <summary id="citations-summary">{S.editor.citationsTitle(citations.length)}</summary>
            <p className="meta">{S.editor.citationsHelp}</p>
            {citations.length === 0 ? (
              <p className="meta">{S.editor.citationsEmpty}</p>
            ) : (
              <ul>
                {citations.map((citation) => {
                  const first = citation.sources[0];
                  const named = first === undefined ? undefined : knownSources.get(first.sourceId);
                  const where = first === undefined ? '' : locatorSummary(first.locator);
                  return (
                    <li key={citation.id}>
                      <div>
                        <strong>
                          {named === undefined
                            ? S.citation.unknownSource
                            : citation.sources.length > 1
                              ? `${sourceLabel(named)} +${String(citation.sources.length - 1)}`
                              : sourceLabel(named)}
                        </strong>
                        <span className="meta">
                          {[
                            S.editor.citationLine(citation.line),
                            citation.kind,
                            where,
                            citation.label === null ? '' : `“${citation.label}”`,
                          ]
                            .filter((part) => part !== '')
                            .join(' · ')}
                        </span>
                      </div>
                      <button
                        className="btn btn--sm"
                        type="button"
                        onClick={() => {
                          openEditCitation(citation);
                        }}
                      >
                        {S.editor.editThisCitation}
                        <span className="visually-hidden">
                          {' '}
                          {S.editor.citationLine(citation.line)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </details>
          <details className="citations" id="inserts-panel" data-testid="inserts-panel">
            <summary id="inserts-summary">{S.editor.insertsTitle(otherInserts.length)}</summary>
            <p className="meta">{S.editor.insertsHelp}</p>
            {otherInserts.length === 0 ? (
              <p className="meta">{S.editor.insertsEmpty}</p>
            ) : (
              <ul>
                {otherInserts.map((item) => (
                  <li key={`${item.type}-${String(item.from)}`}>
                    <div>
                      <strong>{insertTitle(item)}</strong>
                      <span className="meta">{insertDetail(item)}</span>
                    </div>
                    <button
                      className="btn btn--sm"
                      type="button"
                      onClick={() => {
                        rememberSelection();
                        editInsert(item);
                      }}
                    >
                      {S.editor.editThisCitation}
                      <span className="visually-hidden">
                        {' '}
                        {S.editor.insertNames[item.type]}, {S.editor.citationLine(item.line)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </div>

        <div
          role="tabpanel"
          id="panel-preview"
          aria-labelledby="tab-preview"
          className="editor-preview"
          hidden={tab !== 'preview'}
          ref={previewRegion}
        >
          <h2 className="visually-hidden">{S.editor.previewHeading}</h2>
          {lastGood !== null ? (
            <>
              {analysis.problems.length > 0 && (
                <p className="meta">
                  {S.editor.previewHint} The preview shows the last version without problems.
                </p>
              )}
              <Preview data={lastGood} included={included} language={article.language} />
            </>
          ) : (
            <p className="meta">{S.editor.noProblems}</p>
          )}
        </div>
      </div>

      <SaveDialog
        open={saveOpen}
        onClose={() => {
          setSaveOpen(false);
        }}
        payload={{ articleId, revision, source, sectionIds, baseline }}
        callbacks={{ onSaved, onStale, onProblems: onServerProblems }}
      />
      <UploadDialog
        open={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
        }}
        onInsert={(directive, media) => {
          // The preview shows the image at once: the file is live on the server already, and the
          // saved article lists it only after the save.
          setAddedMedia((current) =>
            current.some((m) => m.id === media.id) ? current : [...current, media],
          );
          insert(`\n${directive}\n`);
        }}
      />
      <LinkPicker
        open={linkOpen}
        onClose={() => {
          setLinkOpen(false);
          handle.current?.view.focus();
        }}
        onPick={pick}
      />
      <LinkPicker
        editing
        open={reopened?.type === 'link'}
        onClose={closeReopen}
        onPick={(item) => {
          // Only the destination changes: the words of the link stay as the author wrote them.
          const link = reopen?.insert;
          const target = /noetelia:(?:article|section)\/[0-9a-f-]{36}/u.exec(item.insert('x'))?.[0];
          if (reopen === null || link?.type !== 'link' || target === undefined) return;
          rewrite(
            link.from,
            link.to,
            reopen.original,
            reopen.original.replace(/\(noetelia:[^)]*\)$/u, `(${target})`),
          );
          closeReopen();
        }}
      />
      <Modal
        open={introGuard !== null}
        onClose={() => {
          setIntroGuard(null);
          handle.current?.view.focus();
        }}
        title={S.editor.introTitle}
        testId="dlg-intro"
        footer={
          <>
            <button
              className="btn"
              type="button"
              onClick={() => {
                setIntroGuard(null);
                handle.current?.view.focus();
              }}
            >
              {S.editor.introKeepWriting}
            </button>
            <button
              className="btn btn--primary"
              type="button"
              data-testid="intro-add-heading"
              onClick={addHeadingAndContinue}
            >
              {S.editor.introAdd}
            </button>
          </>
        }
      >
        <ModalBody>
          <p>{S.editor.introBody}</p>
          <p className="hint">{S.editor.introHow(article.title)}</p>
        </ModalBody>
      </Modal>
      <CitationDialog
        open={citeOpen}
        onClose={closeCitation}
        citation={editing}
        known={knownSources}
        selectionText={selectionText}
        canCitePrecedingText={canCitePreceding}
        onSubmit={submitCitation}
      />
      <CalloutDialog
        open={calloutOpen}
        onClose={() => {
          setCalloutOpen(false);
          handle.current?.view.focus();
        }}
        selection={selectionText}
        onInsert={(markup) => {
          setCalloutOpen(false);
          insert(markup);
        }}
      />
      <CalloutDialog
        key={reopened?.type === 'callout' ? String(reopened.from) : 'none'}
        open={reopened?.type === 'callout'}
        onClose={closeReopen}
        selection=""
        existing={
          reopened?.type === 'callout'
            ? {
                kind: reopened.kind,
                text: reopened.text,
                collapsibleTitle: reopened.collapsibleTitle,
                label: reopened.label,
                fence: reopened.fence,
              }
            : undefined
        }
        onInsert={(block) => {
          if (reopen?.insert.type !== 'callout') return;
          rewrite(reopen.insert.from, reopen.insert.to, reopen.original, block);
          closeReopen();
        }}
      />
      <ClaimDialog
        open={claimOpen}
        onClose={() => {
          setClaimOpen(false);
          handle.current?.view.focus();
        }}
        selection={selectionText}
        onInsert={(markup) => {
          setClaimOpen(false);
          insert(markup);
        }}
      />
      <ClaimDialog
        key={reopened?.type === 'claim' ? String(reopened.from) : 'none'}
        open={reopened?.type === 'claim'}
        onClose={closeReopen}
        selection=""
        existing={reopened?.type === 'claim' ? reopened.statement : undefined}
        onInsert={() => undefined}
        onSave={(statement) => {
          if (reopen?.insert.type !== 'claim') return;
          const claim = reopen.insert;
          // Only the label between the brackets changes: the claim keeps its ID and its citations.
          const rest = reopen.original.slice(claim.labelTo - claim.from);
          rewrite(
            claim.from,
            claim.to,
            reopen.original,
            `${reopen.original.slice(0, claim.labelFrom - claim.from)}${escapeDirectiveLabel(statement)}${rest}`,
          );
          closeReopen();
        }}
      />
      <MediaDetailsDialog
        open={reopened?.type === 'media'}
        onClose={closeReopen}
        insert={reopened?.type === 'media' ? reopened : undefined}
        onSave={(attributes) => {
          if (reopen?.insert.type !== 'media') return;
          const media = reopen.insert;
          const head = reopen.original.slice(0, media.attrsFrom - media.from);
          const tail = reopen.original.slice(media.attrsTo - media.from);
          rewrite(media.from, media.to, reopen.original, `${head}${attributes}${tail}`);
          closeReopen();
        }}
      />

      <Modal
        open={compareOpen}
        onClose={() => {
          setCompareOpen(false);
        }}
        title={S.editor.conflictCompareTitle}
        showClose
      >
        <ModalBody>
          <p>{S.editor.newerVersionLoaded}</p>
          {conflict?.current === null || conflict === null ? (
            <p className="meta">{S.loading}</p>
          ) : (
            <>
              <p className="meta">{S.history.diffHelp}</p>
              {changedCount(diffToServer) === 0 ? (
                <p>{S.history.noDifference}</p>
              ) : (
                <DiffView lines={diffToServer} label={S.history.changesLabel} />
              )}
            </>
          )}
        </ModalBody>
      </Modal>

      <Modal
        open={reloadOpen}
        onClose={() => {
          setReloadOpen(false);
        }}
        role="alertdialog"
        title={S.editor.conflictDiscard}
        footer={
          <>
            <button
              className="btn"
              type="button"
              data-autofocus
              onClick={() => {
                setReloadOpen(false);
              }}
            >
              {S.editor.keepEditing}
            </button>
            <button
              className="btn btn--danger"
              type="button"
              onClick={() => void discardAndReload()}
            >
              {S.editor.conflictDiscard}
            </button>
          </>
        }
      >
        <ModalBody>
          <p>Your unsaved text will be replaced by the current version.</p>
        </ModalBody>
      </Modal>

      <Modal
        open={discardOpen}
        onClose={() => {
          setDiscardOpen(false);
        }}
        role="alertdialog"
        title={S.editor.discard}
        footer={
          <>
            <button
              className="btn"
              type="button"
              data-autofocus
              onClick={() => {
                setDiscardOpen(false);
              }}
            >
              {S.editor.keepEditing}
            </button>
            <button
              className="btn btn--danger"
              type="button"
              onClick={() => {
                leaving.current = true;
                setDiscardOpen(false);
                void navigate({ to: '/articles/$articleId', params: { articleId } });
              }}
            >
              {S.editor.discard}
            </button>
          </>
        }
      >
        <ModalBody>
          <p>Your changes since the last save will be lost.</p>
        </ModalBody>
      </Modal>

      <Modal
        open={blocker.status === 'blocked'}
        onClose={() => {
          if (blocker.status === 'blocked') blocker.reset();
        }}
        role="alertdialog"
        title={S.editor.leaveTitle}
        footer={
          <>
            <button
              className="btn"
              type="button"
              data-autofocus
              onClick={() => {
                if (blocker.status === 'blocked') blocker.reset();
              }}
            >
              {S.editor.keepEditing}
            </button>
            <button
              className="btn btn--danger"
              type="button"
              onClick={() => {
                if (blocker.status === 'blocked') blocker.proceed();
              }}
            >
              {S.editor.leave}
            </button>
          </>
        }
      >
        <ModalBody>
          <p>{S.editor.leaveBody}</p>
        </ModalBody>
      </Modal>
    </div>
  );
}
