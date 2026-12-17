// Live diagnostics and preview data of the editor: the shared parser (`@noetelia/content`, D-040)
// runs in the browser on the whole-article document. The server stays authoritative on save
// (UN-EDIT-04); this gives the same located errors while typing.
import {
  SourceTooLargeError,
  parse,
  parseDocument,
  type BlockNode,
  type DocumentError,
  type DocumentText,
  type ErrorLocation,
  type ParseError,
} from '@noetelia/content';

import type { ProblemItem } from '../lib/api.ts';
import { S } from '../lib/strings.ts';

export interface EditorProblem {
  /** Offsets in UTF-16 code units of the editor document. */
  readonly from: number;
  readonly to: number;
  readonly line: number;
  readonly message: string;
  readonly code: string;
  readonly rule?: string;
  readonly origin: 'client' | 'server';
}

export interface PreviewSection {
  readonly title: string;
  readonly level: number;
  readonly blocks: readonly BlockNode[];
}

export interface Analysis {
  readonly problems: readonly EditorProblem[];
  readonly truncated: boolean;
  /** Present only when the whole document parsed without a single problem. */
  readonly preview: { tldr: readonly BlockNode[]; sections: readonly PreviewSection[] } | null;
  /** Headings in document order, for the outline and for mapping section IDs. */
  readonly headings: readonly { title: string; level: number; line: number }[];
}

/** Converts a code-point offset (parser positions) to the UTF-16 offset CodeMirror uses. */
export function toUtf16(source: string, codePointOffset: number): number {
  // No `u` flag: the class must match the code unit of a surrogate pair, not only a lone one.
  if (!/[\ud800-\udbff]/.test(source)) return Math.min(codePointOffset, source.length);
  let index = 0;
  let count = 0;
  while (count < codePointOffset && index < source.length) {
    const code = source.charCodeAt(index);
    index += code >= 0xd800 && code <= 0xdbff ? 2 : 1;
    count += 1;
  }
  return index;
}

function fromLocation(
  source: string,
  location: ErrorLocation,
  base: { line: number; offset: number },
): { from: number; to: number; line: number } {
  const from = toUtf16(source, location.start.offset + base.offset);
  const to = Math.max(from, toUtf16(source, location.end.offset + base.offset));
  return { from, to, line: location.start.line + base.line };
}

function clientProblem(
  source: string,
  error: ParseError | DocumentError,
  base: { line: number; offset: number },
): EditorProblem {
  const range =
    error.location === undefined
      ? { from: 0, to: 0, line: 1 }
      : fromLocation(source, error.location, base);
  return {
    ...range,
    message: error.message,
    code: error.code,
    rule: error.rule,
    origin: 'client',
  };
}

const EMPTY: Analysis = { problems: [], truncated: false, preview: null, headings: [] };

function sectionText(text: DocumentText): { line: number; offset: number } {
  return { line: text.startLine - 1, offset: text.startOffset };
}

export function analyze(source: string): Analysis {
  if (source === '') return { ...EMPTY, preview: { tldr: [], sections: [] } };
  try {
    const result = parseDocument(source);
    if (!result.ok) {
      return {
        ...EMPTY,
        problems: result.errors.map((error) =>
          clientProblem(source, error, { line: 0, offset: 0 }),
        ),
      };
    }
    const { tldr, sections } = result.document;
    const problems: EditorProblem[] = [];
    let truncated = false;
    let tldrBlocks: readonly BlockNode[] = [];
    if (tldr !== null) {
      const parsed = parse(tldr.source, { profile: 'summary' });
      if (parsed.ok) tldrBlocks = parsed.ast.children;
      else {
        truncated ||= parsed.errors_truncated;
        problems.push(
          ...parsed.errors.map((e) => {
            const problem = clientProblem(source, e, sectionText(tldr));
            // The generic text ("not allowed here") does not say where it is allowed.
            return e.code === 'directive_context'
              ? { ...problem, message: S.editor.introProblem }
              : problem;
          }),
        );
      }
    }
    const previewSections: PreviewSection[] = [];
    for (const section of sections) {
      if (section.body.source === '') {
        previewSections.push({ title: section.title, level: section.level, blocks: [] });
        continue;
      }
      const parsed = parse(section.body.source, { profile: 'body' });
      if (parsed.ok) {
        previewSections.push({
          title: section.title,
          level: section.level,
          blocks: parsed.ast.children,
        });
      } else {
        truncated ||= parsed.errors_truncated;
        problems.push(
          ...parsed.errors.map((e) => clientProblem(source, e, sectionText(section.body))),
        );
      }
    }
    return {
      problems: problems.sort((a, b) => a.from - b.from),
      truncated,
      preview: problems.length === 0 ? { tldr: tldrBlocks, sections: previewSections } : null,
      headings: sections.map((s) => ({ title: s.title, level: s.level, line: s.line })),
    };
  } catch (error) {
    if (error instanceof SourceTooLargeError) {
      return {
        ...EMPTY,
        problems: [
          {
            from: 0,
            to: 0,
            line: 1,
            message: 'The article is longer than the 1 MiB limit.',
            code: 'too_large',
            origin: 'client',
          },
        ],
      };
    }
    throw error;
  }
}

/** Server validation items (UN-EDIT-03) as editor problems; items without a span keep the path. */
export function serverProblems(source: string, items: readonly ProblemItem[]): EditorProblem[] {
  return items.map((item) => {
    if (item.span === undefined) {
      return {
        from: 0,
        to: 0,
        line: 0,
        message: item.message,
        code: item.code,
        ...(item.rule === undefined ? {} : { rule: item.rule }),
        origin: 'server' as const,
      };
    }
    const from = toUtf16(source, item.span.start.offset);
    return {
      from,
      to: Math.max(from, toUtf16(source, item.span.end.offset)),
      line: item.span.start.line,
      message: item.message,
      code: item.code,
      ...(item.rule === undefined ? {} : { rule: item.rule }),
      origin: 'server' as const,
    };
  });
}
