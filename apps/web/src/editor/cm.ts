// CodeMirror 6 source editor for Noetelia Markdown (D-019) as it must run under the enforced
// application CSP (docs/SECURITY.md §4.3.4, candidate A): the editor lives in the light DOM and
// receives the response nonce through `EditorView.cspNonce`; every colour is a CSS custom property
// of the one static style sheet (`--nt-editor-*`, `--nt-syn-*`), so a theme change swaps variable
// values and injects no style. The only theme-dependent code is the `darkTheme` facet, which a
// Compartment reconfigures.
//
// Rule M-1 (design README §7.4): text inside a search match is `editor.fg`, whatever syntax colour
// it would have, because the match backgrounds are only guaranteed 4.5:1 against `editor.fg`.
import {
  autocompletion,
  closeBrackets,
  completionKeymap,
  type Completion,
  type CompletionContext,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from '@codemirror/search';
import {
  Compartment,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  highlightActiveLine,
  keymap,
  lineNumbers,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';

import { S } from '../lib/strings.ts';

const DIRECTIVES: readonly Completion[] = [
  { label: '::image', detail: 'leaf directive', info: 'Image by media id, with alt text' },
  { label: '::audio', detail: 'leaf directive', info: 'Audio by media id' },
  { label: '::video', detail: 'leaf directive', info: 'Video by media id or provider url' },
  { label: '::cite', detail: 'leaf directive', info: 'Cite a source for the block above' },
  { label: ':::callout', detail: 'container', info: 'Note, tip, warning or important' },
  { label: ':::details', detail: 'container', info: 'Collapsible details' },
  { label: ':claim', detail: 'text directive', info: 'Mark a claim span' },
  { label: ':cite', detail: 'text directive', info: 'Cite a source' },
].map((completion) => ({ ...completion, type: 'keyword' }));

function directiveCompletions(context: CompletionContext) {
  const word = context.matchBefore(/:{1,3}[a-z]*/);
  if (word === null || (word.from === word.to && !context.explicit)) return null;
  return { from: word.from, options: [...DIRECTIVES] };
}

// --- theme from tokens -------------------------------------------------------------------------

const theme = EditorView.theme({
  '&': {
    color: 'var(--nt-editor-fg)',
    backgroundColor: 'var(--nt-editor-bg)',
    fontSize: 'var(--nt-text-sm)',
  },
  '&.cm-focused': { outline: '2px solid var(--nt-border-focus)', outlineOffset: '2px' },
  '.cm-scroller': { fontFamily: 'var(--nt-font-mono)', lineHeight: '1.65' },
  '.cm-content': { caretColor: 'var(--nt-editor-cursor)', padding: '0.5rem 0' },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--nt-editor-cursor)',
    borderLeftWidth: '2px',
  },
  '.cm-activeLine': { backgroundColor: 'var(--nt-editor-line-active)' },
  '.cm-selectionBackground': { background: 'var(--nt-editor-selection)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--nt-editor-selection)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--nt-editor-gutter-bg)',
    color: 'var(--nt-editor-gutter-fg)',
    border: 'none',
  },
  '.cm-activeLineGutter': { backgroundColor: 'var(--nt-editor-line-active)' },
  '.cm-searchMatch': { backgroundColor: 'var(--nt-editor-match-bg)', outline: 'none' },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--nt-editor-match-active-bg)',
    outline: '1px solid var(--nt-editor-fg)',
  },
  // Rule M-1: matched text, and any syntax span nested inside a match, is editor.fg.
  '.cm-searchMatch, .cm-searchMatch *': { color: 'var(--nt-editor-fg)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--nt-editor-selection)' },
  '.cm-problem': {
    textDecoration: 'underline wavy var(--nt-editor-lint-underline)',
    textUnderlineOffset: '0.25em',
  },
  '.cm-panels': {
    backgroundColor: 'var(--nt-bg-raised)',
    color: 'var(--nt-text-primary)',
    borderColor: 'var(--nt-border-subtle)',
  },
  '.cm-panels input, .cm-panels button, .cm-panels select': {
    color: 'var(--nt-text-primary)',
    backgroundColor: 'var(--nt-bg-surface)',
    border: '1px solid var(--nt-border-control)',
    backgroundImage: 'none',
    borderRadius: 'var(--nt-radius-sm)',
  },
  '.cm-panels label': { color: 'var(--nt-text-primary)' },
  '.cm-panel.cm-search [name=close]': { color: 'var(--nt-text-primary)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--nt-bg-raised)',
    color: 'var(--nt-text-primary)',
    border: '1px solid var(--nt-border-control)',
  },
  '.cm-tooltip-autocomplete > ul > li': { color: 'var(--nt-text-primary)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--nt-bg-selected)',
    color: 'var(--nt-text-primary)',
  },
  '.cm-completionDetail': { color: 'var(--nt-text-secondary)' },
  '.cm-completionInfo': { color: 'var(--nt-text-primary)' },
  '.cm-nt-heading': { color: 'var(--nt-syn-heading)', fontWeight: '700' },
  '.cm-nt-directive': { color: 'var(--nt-syn-directive)', fontWeight: '700' },
  '.cm-nt-attr': { color: 'var(--nt-syn-directive-attr)' },
  '.cm-nt-math': { color: 'var(--nt-syn-math)' },
  '.cm-nt-marker': { color: 'var(--nt-syn-marker)', fontWeight: '700' },
});

const highlight = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--nt-syn-heading)', fontWeight: '700' },
  { tag: tags.link, color: 'var(--nt-syn-link)' },
  { tag: tags.url, color: 'var(--nt-syn-url)' },
  { tag: tags.monospace, color: 'var(--nt-syn-code)' },
  { tag: tags.quote, color: 'var(--nt-syn-quote)', fontStyle: 'italic' },
  { tag: [tags.processingInstruction, tags.contentSeparator], color: 'var(--nt-syn-marker)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700' },
]);

// --- directive and math highlighting (the Markdown mode does not know the dialect) --------------

const MARKER = Decoration.mark({ class: 'cm-nt-marker' });
const DIRECTIVE = Decoration.mark({ class: 'cm-nt-directive' });
const ATTRS = Decoration.mark({ class: 'cm-nt-attr' });
const MATH = Decoration.mark({ class: 'cm-nt-math' });
const BLOCK_DIRECTIVE = /^( {0,3})(:{2,})([a-z][a-z0-9_-]*)/;
const TEXT_DIRECTIVE = /(?<![:\w\\]):([a-z][a-z0-9_-]*)(?=[[{])/g;
const ATTRIBUTES = /\{[^{}\n]*\}/g;
const INLINE_MATH = /(?<![\\$])\$(?![\s$])[^$\n]+?(?<!\s)\$(?![\d$])/g;

function dialectDecorations(view: EditorView): DecorationSet {
  const found: { from: number; to: number; value: Decoration }[] = [];
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      const text = line.text;
      const block = BLOCK_DIRECTIVE.exec(text);
      if (block !== null) {
        const colonsFrom = line.from + (block[1]?.length ?? 0);
        const colonsTo = colonsFrom + (block[2]?.length ?? 0);
        found.push({ from: colonsFrom, to: colonsTo, value: MARKER });
        found.push({ from: colonsTo, to: colonsTo + (block[3]?.length ?? 0), value: DIRECTIVE });
      }
      for (const match of text.matchAll(TEXT_DIRECTIVE)) {
        const start = line.from + match.index;
        found.push({ from: start, to: start + match[0].length, value: DIRECTIVE });
      }
      for (const match of text.matchAll(ATTRIBUTES)) {
        const start = line.from + match.index;
        found.push({ from: start, to: start + match[0].length, value: ATTRS });
      }
      for (const match of text.matchAll(INLINE_MATH)) {
        const start = line.from + match.index;
        found.push({ from: start, to: start + match[0].length, value: MATH });
      }
      pos = line.to + 1;
    }
  }
  found.sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  for (const range of found) builder.add(range.from, range.to, range.value);
  return builder.finish();
}

const dialect = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = dialectDecorations(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = dialectDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// --- problems (parser and server) as underlines ------------------------------------------------

export interface ProblemRange {
  readonly from: number;
  readonly to: number;
}

const setProblems = StateEffect.define<readonly ProblemRange[]>();
const PROBLEM = Decoration.mark({ class: 'cm-problem' });

const problemField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setProblems)) continue;
      const length = transaction.state.doc.length;
      const ranges = effect.value
        .map(({ from, to }) => {
          const start = Math.min(from, length);
          const end = Math.min(Math.max(to, start + 1), length);
          return { from: start, to: end };
        })
        .filter((range) => range.to > range.from)
        .sort((a, b) => a.from - b.from);
      next = Decoration.set(ranges.map((range) => PROBLEM.range(range.from, range.to)));
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// --- public API --------------------------------------------------------------------------------

export interface EditorOptions {
  readonly parent: HTMLElement;
  /** Nonce of the response's `style-src`; undefined when no policy applies (development). */
  readonly nonce: string | undefined;
  readonly doc: string;
  readonly dark: boolean;
  readonly tabIndents: boolean;
  readonly describedBy: string;
  readonly onChange: (doc: string) => void;
  /** Ctrl/Cmd+S. */
  readonly onSave: () => void;
  /** Ctrl/Cmd+K. */
  readonly onInsertLink: () => void;
  /** Control+Shift+M (the Control key on every platform, also on a Mac; see TAB_TOGGLE_KEY). */
  readonly onToggleTabIndents: () => void;
  /** The cursor moved or the text changed: the offset of the cursor head. */
  readonly onCursor?: ((head: number) => void) | undefined;
  /**
   * The text changed (typing, an insert, an edit of an insert, undo): the offset in the new text
   * where the last change ended. Not called for a change of the selection alone.
   */
  readonly onEdit?: ((at: number) => void) | undefined;
}

/**
 * The key that turns "Tab indents text" on and off. It is the Control key on every platform:
 * CodeMirror's `Mod` is Command on a Mac, where Command+Shift+M is Chrome's profile menu and was
 * never what the help text says. The help text, the shortcut list and `aria-keyshortcuts` all
 * name this binding (strings.ts), and the toolbar button next to the editor does the same without
 * a shortcut.
 */
export const TAB_TOGGLE_KEY = 'Ctrl-Shift-m';

export interface EditorHandle {
  readonly view: EditorView;
  setDoc(text: string): void;
  setDark(dark: boolean): void;
  setTabIndents(enabled: boolean): void;
  setProblems(ranges: readonly ProblemRange[]): void;
  focusAt(from: number, to?: number): void;
  insertAtCursor(text: string): void;
  openSearch(): void;
  destroy(): void;
}

export function createEditor(options: EditorOptions): EditorHandle {
  const darkFlag = new Compartment();
  const tabKeys = new Compartment();
  const tabExtension = (enabled: boolean): Extension => keymap.of(enabled ? [indentWithTab] : []);
  const extensions: Extension[] = [
    lineNumbers(),
    history(),
    drawSelection(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    closeBrackets(),
    markdown(),
    EditorView.lineWrapping,
    search({ top: true }),
    autocompletion({ override: [directiveCompletions] }),
    keymap.of([
      {
        key: 'Mod-s',
        preventDefault: true,
        run: () => {
          options.onSave();
          return true;
        },
      },
      {
        key: 'Mod-k',
        preventDefault: true,
        run: () => {
          options.onInsertLink();
          return true;
        },
      },
      {
        key: TAB_TOGGLE_KEY,
        preventDefault: true,
        stopPropagation: true,
        run: () => {
          options.onToggleTabIndents();
          return true;
        },
      },
    ]),
    tabKeys.of(tabExtension(options.tabIndents)),
    keymap.of([...completionKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    theme,
    syntaxHighlighting(highlight),
    dialect,
    problemField,
    darkFlag.of(EditorView.darkTheme.of(options.dark)),
    EditorView.contentAttributes.of({
      'aria-label': S.editor.sourceLabel,
      'aria-describedby': options.describedBy,
      'data-testid': 'source-editor',
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        options.onChange(update.state.doc.toString());
        let at = 0;
        update.changes.iterChangedRanges((_fromA, _toA, _fromB, toB) => {
          at = toB;
        });
        options.onEdit?.(at);
      }
      if (update.docChanged || update.selectionSet) {
        options.onCursor?.(update.state.selection.main.head);
      }
    }),
    ...(options.nonce === undefined || options.nonce === ''
      ? []
      : [EditorView.cspNonce.of(options.nonce)]),
  ];
  const view = new EditorView({
    parent: options.parent,
    state: EditorState.create({ doc: options.doc, extensions }),
  });

  return {
    view,
    setDoc(text) {
      if (view.state.doc.toString() === text) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
    setDark(dark) {
      view.dispatch({ effects: darkFlag.reconfigure(EditorView.darkTheme.of(dark)) });
    },
    setTabIndents(enabled) {
      view.dispatch({ effects: tabKeys.reconfigure(tabExtension(enabled)) });
    },
    setProblems(ranges) {
      view.dispatch({ effects: setProblems.of(ranges) });
    },
    focusAt(from, to) {
      const length = view.state.doc.length;
      const anchor = Math.min(from, length);
      view.dispatch({
        selection: { anchor, head: Math.min(to ?? anchor, length) },
        scrollIntoView: true,
      });
      view.focus();
    },
    insertAtCursor(text) {
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        scrollIntoView: true,
      });
      view.focus();
    },
    openSearch() {
      view.focus();
      openSearchPanel(view);
    },
    destroy() {
      view.destroy();
    },
  };
}

/** The CSP nonce of this response, from `<meta property="csp-nonce">` (SECURITY.md §4.3.4). */
export function documentNonce(): string | undefined {
  const meta = document.querySelector<HTMLMetaElement & { nonce?: string }>(
    'meta[property="csp-nonce"]',
  );
  const nonce = meta?.nonce;
  return nonce === undefined || nonce === '' ? undefined : nonce;
}
