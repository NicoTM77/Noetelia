// CodeMirror 6 source editor for Noetelia Markdown (D-019) as it must run under the enforced
// application CSP (docs/SECURITY.md §4.3): no unsafe-inline, no data: URLs.
//
// Style mechanism (verified in e2e/csp-editor.spec.ts): @codemirror/view mounts its style
// modules (base theme, our theme, highlight style, search and autocomplete) through style-mod,
// which for a *document* root appends one <style> element and for a *shadow* root adopts one
// constructable style sheet. The element needs a CSP nonce (EditorView.cspNonce); the adopted
// sheet needs nothing. Colours come from CSS custom properties defined in the one static style
// sheet, so a theme change swaps variable values and injects no style.
import {
  autocompletion,
  closeBrackets,
  completionKeymap,
  type CompletionContext,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';

import type { EffectiveTheme } from './theme.ts';

const DIRECTIVES = [
  { label: '::image', detail: 'leaf directive', info: 'Image by media id, with alt text' },
  { label: '::audio', detail: 'leaf directive', info: 'Audio by media id' },
  { label: '::video', detail: 'leaf directive', info: 'Video by media id or provider url' },
  { label: ':::callout', detail: 'container', info: 'Note, tip, warning or important' },
  { label: ':::details', detail: 'container', info: 'Collapsible details' },
  { label: ':claim', detail: 'text directive', info: 'Mark a claim span' },
  { label: ':cite', detail: 'text directive', info: 'Cite a source' },
] as const;

function directiveCompletions(context: CompletionContext) {
  const word = context.matchBefore(/:{1,3}[a-z]*/);
  if (word === null || (word.from === word.to && !context.explicit)) return null;
  return { from: word.from, options: DIRECTIVES.map((d) => ({ ...d, type: 'keyword' })) };
}

const theme = EditorView.theme({
  '&': {
    color: 'var(--editor-fg)',
    backgroundColor: 'var(--editor-bg)',
    height: '100%',
  },
  '.cm-content': { caretColor: 'var(--editor-caret)', fontFamily: 'ui-monospace, monospace' },
  '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--editor-caret)' },
  '.cm-activeLine': { backgroundColor: 'var(--editor-active-line)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--editor-selection)',
  },
  '.cm-selectionBackground': { background: 'var(--editor-selection)' },
  '.cm-gutters': {
    backgroundColor: 'var(--editor-gutter-bg)',
    color: 'var(--editor-gutter-fg)',
  },
  '.cm-searchMatch': { backgroundColor: 'var(--editor-match)', outline: 'none' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--editor-match-selected)' },
  '.cm-panels': { backgroundColor: 'var(--editor-panel-bg)', color: 'var(--editor-fg)' },
  '.cm-panels input, .cm-panels button': {
    color: 'var(--editor-fg)',
    backgroundColor: 'var(--editor-bg)',
    border: '1px solid var(--border)',
    backgroundImage: 'none',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--tooltip-bg)',
    color: 'var(--editor-fg)',
    border: '1px solid var(--border)',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--tooltip-selected-bg)',
    color: 'var(--tooltip-selected-fg)',
  },
});

const highlight = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--tok-heading)', fontWeight: 'bold' },
  { tag: tags.emphasis, color: 'var(--tok-emphasis)', fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.link, color: 'var(--tok-link)' },
  { tag: tags.url, color: 'var(--tok-link)' },
  { tag: tags.monospace, color: 'var(--tok-code)' },
]);

export interface EditorOptions {
  readonly parent: HTMLElement | ShadowRoot;
  /** Nonce of the response's style-src; undefined when the editor sits in a shadow root. */
  readonly nonce: string | undefined;
  readonly doc: string;
  readonly theme: EffectiveTheme;
  readonly onChange: (doc: string) => void;
}

export interface Editor {
  readonly view: EditorView;
  setTheme(theme: EffectiveTheme): void;
}

export function createEditor(options: EditorOptions): Editor {
  // The facet that decides which `&light` / `&dark` rules of the base theme apply.
  const darkFlag = new Compartment();
  const flag = (theme: EffectiveTheme) => darkFlag.of(EditorView.darkTheme.of(theme === 'dark'));
  const extensions = [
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
    keymap.of([...completionKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    theme,
    syntaxHighlighting(highlight),
    flag(options.theme),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) options.onChange(update.state.doc.toString());
    }),
    ...(options.nonce === undefined ? [] : [EditorView.cspNonce.of(options.nonce)]),
  ];
  const view = new EditorView({
    parent: options.parent,
    state: EditorState.create({ doc: options.doc, extensions }),
  });
  return {
    view,
    setTheme(next) {
      view.dispatch({
        effects: darkFlag.reconfigure(EditorView.darkTheme.of(next === 'dark')),
      });
    },
  };
}
