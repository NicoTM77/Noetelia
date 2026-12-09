// Behaviour of the parser beyond the conformance fixtures: CommonMark baseline, dialect rules and
// the options of the public API (noetelia-markdown-1.md §1-§7).

import { describe, expect, it } from 'vitest';

import { DEFAULT_MAX_SOURCE_LENGTH, DIALECT_VERSION, SourceTooLargeError, parse } from './index.ts';
import type { BlockNode, ParseOptions, ParseResult, ValidationContext } from './index.ts';
import { checkAstRules } from './ast-rules.ts';

const ID = {
  claim: '0190a8c4-5e2b-7c3d-8a1f-c1a000000001',
  cite: '0190a8c4-5e2b-7c3d-8a1f-c17000000001',
  cite2: '0190a8c4-5e2b-7c3d-8a1f-c17000000002',
  source: '0190a8c4-5e2b-7c3d-8a1f-50c000000001',
  media: '0190a8c4-5e2b-7c3d-8a1f-ed1000000001',
  section: '0190a8c4-5e2b-7c3d-8a1f-5ec000000001',
  article: '0190a8c4-5e2b-7c3d-8a1f-a47000000001',
};
const SRC = `src="noetelia:source/${ID.source}"`;
const CITE = `:cite{id=${ID.cite} kind=paraphrase ${SRC}}`;

function blocks(source: string, options?: ParseOptions): BlockNode[] {
  const result = parse(source, options);
  if (!result.ok) throw new Error(`unexpected errors: ${JSON.stringify(result.errors)}`);
  return result.ast.children;
}

function failure(source: string, options?: ParseOptions): Extract<ParseResult, { ok: false }> {
  const result = parse(source, options);
  if (result.ok) throw new Error(`expected errors, got ${JSON.stringify(result.ast)}`);
  return result;
}

function codes(source: string, options?: ParseOptions): string[] {
  return failure(source, options).errors.map((e) => e.code);
}

function paragraph(source: string): unknown[] {
  const [first] = blocks(source);
  if (first?.type !== 'paragraph') throw new Error('not a paragraph');
  return first.children;
}

describe('inline grammar', () => {
  it('parses emphasis and strong per CommonMark delimiter rules', () => {
    expect(paragraph('*a **b** c*')).toEqual([
      {
        type: 'emphasis',
        children: [
          { type: 'text', value: 'a ' },
          { type: 'strong', children: [{ type: 'text', value: 'b' }] },
          { type: 'text', value: ' c' },
        ],
      },
    ]);
    expect(paragraph('snake_case_word')).toEqual([{ type: 'text', value: 'snake_case_word' }]);
    expect(paragraph('2 * 3 * 4')).toEqual([{ type: 'text', value: '2 * 3 * 4' }]);
  });

  it('has no strikethrough, task lists or footnotes', () => {
    expect(paragraph('~~x~~ [^1]')).toEqual([{ type: 'text', value: '~~x~~ [^1]' }]);
  });

  it('keeps unknown entities literal and decodes the five named ones and numeric ones', () => {
    expect(paragraph('&amp;&lt;&gt;&quot;&apos;&#65;&#x42;&copy;&nbsp;')).toEqual([
      { type: 'text', value: `&<>"'AB&copy;&nbsp;` },
    ]);
  });

  it('never lets a decoded reference or an escape become markup', () => {
    expect(paragraph('&#42;a&#42; \\*b\\* &lt;b&gt;')).toEqual([
      { type: 'text', value: '*a* *b* <b>' },
    ]);
  });

  it('takes code spans before everything else', () => {
    expect(paragraph('`<b>` `$x$` `:cite{}` ``a`b``')).toEqual([
      { type: 'code', value: '<b>' },
      { type: 'text', value: ' ' },
      { type: 'code', value: '$x$' },
      { type: 'text', value: ' ' },
      { type: 'code', value: ':cite{}' },
      { type: 'text', value: ' ' },
      { type: 'code', value: 'a`b' },
    ]);
  });

  it('follows the inline math rules of §4.4', () => {
    expect(paragraph('$a+b$ and $5 and 10 literally')).toEqual([
      { type: 'math_inline', tex: 'a+b' },
      { type: 'text', value: ' and $5 and 10 literally' },
    ]);
    expect(paragraph('$$x$$ stays')).toEqual([{ type: 'text', value: '$$x$$ stays' }]);
    expect(paragraph('$a\nb$')).toEqual([
      { type: 'text', value: '$a' },
      { type: 'softbreak' },
      { type: 'text', value: 'b$' },
    ]);
  });

  it('breaks lines as soft or hard breaks', () => {
    expect(paragraph('a  \nb\\\nc\nd')).toEqual([
      { type: 'text', value: 'a' },
      { type: 'hardbreak' },
      { type: 'text', value: 'b' },
      { type: 'hardbreak' },
      { type: 'text', value: 'c' },
      { type: 'softbreak' },
      { type: 'text', value: 'd' },
    ]);
  });

  it('does not recognise reference links or bare URLs', () => {
    expect(paragraph('[a][b] [c] https://example.org')).toEqual([
      { type: 'text', value: '[a][b] [c] https://example.org' },
    ]);
  });

  it('does not nest links', () => {
    expect(paragraph('[a [b](https://x.org) c](https://y.org)')).toEqual([
      { type: 'text', value: '[a ' },
      { type: 'link', url: 'https://x.org', children: [{ type: 'text', value: 'b' }] },
      { type: 'text', value: ' c](https://y.org)' },
    ]);
  });

  it('turns mail autolinks into mailto links', () => {
    expect(paragraph('<me@example.org>')).toEqual([
      {
        type: 'link',
        url: 'mailto:me@example.org',
        children: [{ type: 'text', value: 'me@example.org' }],
      },
    ]);
  });

  it('treats a lone less-than sign and non-directive colons as text', () => {
    expect(paragraph('1 < 2 <3 12:30 a:b :) C++::f x::y')).toEqual([
      { type: 'text', value: '1 < 2 <3 12:30 a:b :) C++::f x::y' },
    ]);
  });
});

describe('block grammar', () => {
  it('numbers ordered lists and splits lists at a change of marker', () => {
    const list = blocks('3. a\n4. b\n\n- c\n+ d');
    expect(list.map((b) => b.type)).toEqual(['list', 'list', 'list']);
    expect(list[0]).toMatchObject({ ordered: true, start: 3, tight: true });
    expect(list[1]).toMatchObject({ ordered: false, start: null });
  });

  it('determines tight and loose lists as CommonMark does', () => {
    expect(blocks('- a\n- b')[0]).toMatchObject({ tight: true });
    expect(blocks('- a\n\n- b')[0]).toMatchObject({ tight: false });
    expect(blocks('- a\n  - b\n\n- c')[0]).toMatchObject({ tight: false });
  });

  it('continues quotes lazily and ends them at a blank line', () => {
    expect(blocks('> a\nb')).toEqual([
      {
        type: 'blockquote',
        children: [
          {
            type: 'paragraph',
            children: [
              { type: 'text', value: 'a' },
              { type: 'softbreak' },
              { type: 'text', value: 'b' },
            ],
          },
        ],
      },
    ]);
    expect(blocks('> a\n\nb').map((b) => b.type)).toEqual(['blockquote', 'paragraph']);
  });

  it('lower-cases the language tag and removes fence indentation', () => {
    expect(blocks('  ```C++\n  a\n    b\n  ```')).toEqual([
      { type: 'code_block', lang: 'c++', value: 'a\n  b' },
    ]);
    expect(blocks('````\n```\n````')).toEqual([{ type: 'code_block', lang: null, value: '```' }]);
  });

  it('does not interrupt a paragraph with a table, but with a fence, math or a directive', () => {
    expect(blocks('a\n| b |\n|---|').map((b) => b.type)).toEqual(['paragraph']);
    expect(blocks('a\n```\nb\n```').map((b) => b.type)).toEqual(['paragraph', 'code_block']);
    expect(blocks('a\n$$\nb\n$$').map((b) => b.type)).toEqual(['paragraph', 'math_block']);
    expect(blocks(`a\n::image{media=${ID.media} decorative}`).map((b) => b.type)).toEqual([
      'paragraph',
      'image',
    ]);
  });

  it('keeps empty table cells empty and unescapes \\|', () => {
    const [table] = blocks('| a | b |\n|:-:|--:|\n| x \\| y | |');
    expect(table).toMatchObject({
      type: 'table',
      align: ['center', 'right'],
      children: [
        { header: true },
        {
          header: false,
          children: [
            { type: 'table_cell', children: [{ type: 'text', value: 'x | y' }] },
            { type: 'table_cell', children: [] },
          ],
        },
      ],
    });
  });

  it('ends a table at a blank line or another block construct', () => {
    expect(blocks('| a |\n|---|\n| b |\n\ntext').map((b) => b.type)).toEqual([
      'table',
      'paragraph',
    ]);
    expect(blocks('| a |\n|---|\n- x').map((b) => b.type)).toEqual(['table', 'list']);
  });

  it('treats #hashtag and a thematic break below a paragraph as such', () => {
    expect(paragraph('#hashtag')).toEqual([{ type: 'text', value: '#hashtag' }]);
    expect(blocks('Text\n***').map((b) => b.type)).toEqual(['paragraph', 'thematic_break']);
  });

  it('treats blank and whitespace-only sources as the empty document', () => {
    for (const source of ['', '\n', '  \n\t\n']) expect(blocks(source)).toEqual([]);
  });
});

describe('disabled constructs', () => {
  it('rejects ATX headings with the span of the line', () => {
    const [e] = failure('  ## Title  ').errors;
    expect(e).toMatchObject({
      code: 'heading_not_allowed',
      location: {
        start: { line: 1, column: 3, offset: 2 },
        end: { line: 1, column: 11, offset: 10 },
      },
    });
  });

  it('rejects every indented code line and reference definitions', () => {
    expect(codes('    a\n    b')).toEqual([
      'indented_code_not_allowed',
      'indented_code_not_allowed',
    ]);
    expect(codes('[a]: https://example.org "t"\n[b]: <x>\n\ntext')).toEqual([
      'reference_definition_not_allowed',
      'reference_definition_not_allowed',
    ]);
  });

  it('rejects raw HTML in every position but literal text', () => {
    expect(codes('<div>x</div>')).toEqual(['raw_html', 'raw_html']);
    expect(codes('a <!-- c --> <?x ?> <![CDATA[y]]>')).toEqual([
      'raw_html',
      'raw_html',
      'raw_html',
    ]);
    expect(codes('[a](https://example.org/a<b)')).toEqual(['invalid_url']);
    expect(codes('<javascript:alert(1)>')).toEqual(['url_scheme_not_allowed']);
  });

  it('reports a link title and an image once, without examining their contents', () => {
    expect(codes('[a](https://example.org "t")')).toEqual(['link_title_not_allowed']);
    expect(codes('![<b>](javascript:x)')).toEqual(['markdown_image_not_allowed']);
  });
});

describe('links (§4.5)', () => {
  const only = (source: string): unknown => {
    const children = paragraph(source);
    return children[0];
  };

  it('stores only the scheme lower-cased and keeps the rest as written', () => {
    expect(only('[a](HTTPS://Example.ORG/Path?Q=A%2fB#F)')).toMatchObject({
      url: 'https://Example.ORG/Path?Q=A%2fB#F',
    });
  });

  it('accepts ports, query-only paths and decoded references', () => {
    expect(only('[a](http://example.org:8080?x=1&amp;y=2)')).toMatchObject({
      url: 'http://example.org:8080?x=1&y=2',
    });
  });

  it('judges the reasons of invalid_url in the documented order', () => {
    const reason = (url: string): unknown => {
      const [e] = failure(`[a](<${url}>)`).errors;
      return e?.details?.['reason'];
    };
    expect(reason('https://us@é.org')).toBe('non_ascii');
    expect(reason('https://u:p@example.org')).toBe('userinfo');
    expect(reason('https://example.org:123456/')).toBe('malformed');
    expect(reason('https:example.org')).toBe('malformed');
    expect(reason('mailto:a@b')).toBe('malformed');
    expect(reason('//example.org')).toBe('relative');
    expect(reason('?q=1')).toBe('relative');
  });

  it('rejects other schemes case-insensitively', () => {
    const [e] = failure('[a](JavaScript:alert(1))').errors;
    expect(e).toMatchObject({ code: 'url_scheme_not_allowed', details: { scheme: 'javascript' } });
  });

  it('builds internal links from IDs only', () => {
    expect(only(`[a](noetelia:section/${ID.section})`)).toEqual({
      type: 'internal_link',
      target: { kind: 'section', id: ID.section },
      children: [{ type: 'text', value: 'a' }],
    });
    expect(codes(`[a](noetelia:article/${ID.article}/more)`)).toEqual(['invalid_internal_link']);
    expect(codes('[a](noetelia:article)')).toEqual(['invalid_internal_link']);
  });
});

describe('directives and provenance', () => {
  it('anchors bare citations on the run since the previous citation and shares blank runs', () => {
    const children = paragraph(`One.${CITE} Two.:cite{id=${ID.cite2} kind=paraphrase ${SRC}}`);
    expect(children).toMatchObject([
      { type: 'text' },
      { type: 'citation', anchor: { start: 0, end: 1 } },
      { type: 'text', value: ' Two.' },
      { type: 'citation', anchor: { start: 2, end: 3 } },
    ]);
  });

  it('does not merge text across the start of a wrapped span', () => {
    expect(paragraph(`a :cite[b]{id=${ID.cite} kind=paraphrase ${SRC}} c`)).toMatchObject([
      { type: 'text', value: 'a ' },
      { type: 'text', value: 'b' },
      { type: 'citation', anchor: { start: 1, end: 2 } },
      { type: 'text', value: ' c' },
    ]);
  });

  it('attaches a citation to the claim that encloses it, not to one that it wraps', () => {
    const inside = paragraph(`:claim[x${CITE}]{id=${ID.claim}}`);
    expect(inside).toMatchObject([
      {
        type: 'claim_span',
        children: [{}, { type: 'citation', target: { type: 'claim', id: ID.claim } }],
      },
    ]);
    const wrapping = paragraph(
      `:cite[:claim[x]{id=${ID.claim}}]{id=${ID.cite} kind=paraphrase ${SRC}}`,
    );
    expect(wrapping).toMatchObject([
      { type: 'claim_span' },
      { type: 'citation', target: { type: 'section' }, anchor: { start: 0, end: 1 } },
    ]);
  });

  it('requires nothing but the registry: unknown names, forms and attributes', () => {
    expect(codes('::unknown')).toEqual(['unknown_directive']);
    expect(codes(`:image{media=${ID.media} alt="x"}`)).toEqual(['directive_context']);
    expect(codes(':::image\nx\n:::')).toEqual(['directive_context']);
    expect(codes(`::image{media=${ID.media} alt="x" unknown}`)).toEqual(['unknown_attribute']);
  });

  it('decodes the quoted-value escapes and no character references', () => {
    const all = blocks(
      `x\n\n::cite{id=${ID.cite} kind=quote ${SRC} passage="a \\"b\\" \\\\ &amp;\\nc"}`,
    );
    expect(all[1]).toMatchObject({ type: 'citation_block', passage: 'a "b" \\ &amp;\nc' });
  });

  it('closes containers by colon count only and nests longer fences around shorter ones', () => {
    const [outer] = blocks(`::::claim{id=${ID.claim}}\n:::callout{kind=tip}\nx\n:::\n::::`);
    expect(outer).toMatchObject({
      type: 'claim_block',
      children: [{ type: 'callout', kind: 'tip', title: [], children: [{ type: 'paragraph' }] }],
    });
  });

  it('keeps directive syntax inside a code fence literal even in a container', () => {
    const [callout] = blocks(':::callout{kind=note}\n```\n:::\n```\n:::');
    expect(callout).toMatchObject({
      type: 'callout',
      children: [{ type: 'code_block', value: ':::' }],
    });
  });

  it('reports one error per defect', () => {
    expect(codes(':::callout{kind=note}\n')).toEqual(['unterminated_container']);
    expect(codes(':::callout{kind=bogus}\nx\n:::')).toEqual(['invalid_attribute_value']);
    expect(codes('x\n:::')).toEqual(['malformed_directive']);
  });

  it('applies the summary profile to the first paragraph only', () => {
    const result = parse('One *line*.\n\n- no', { profile: 'summary' });
    expect(result.ok).toBe(false);
    expect(codes(`Cited.${CITE}`, { profile: 'summary' })).toEqual(['directive_context']);
    expect(blocks('', { profile: 'summary' })).toEqual([]);
    expect(codes('> q', { profile: 'summary' })).toEqual(['profile_violation']);
  });

  it('does not spend the first-paragraph slot on a table, setext heading or definition', () => {
    const summary: ParseOptions = { profile: 'summary' };
    expect(codes('| a |\n|---|\n\nText', summary)).toEqual(['profile_violation']);
    expect(codes('H\n===\n\nText', summary)).toEqual(['heading_not_allowed']);
    expect(codes('H\n---\n\nText', summary)).toEqual(['heading_not_allowed']);
    expect(codes('[r]: https://a.org\n\nText', summary)).toEqual([
      'reference_definition_not_allowed',
    ]);
    // the real first paragraph is still accepted, and only the first one
    expect(blocks('Text', summary)).toMatchObject([{ type: 'paragraph' }]);
    expect(codes('[r]: https://a.org\nText\n\nMore', summary)).toEqual([
      'reference_definition_not_allowed',
      'profile_violation',
    ]);
    expect(codes('| a |\n|---|\n\nText\n\nMore', summary)).toEqual([
      'profile_violation',
      'profile_violation',
    ]);
  });

  it('judges a non-first block by its final type, as in first position', () => {
    const summary: ParseOptions = { profile: 'summary' };
    const found = (source: string): { code: string; construct?: unknown; at: number[] }[] => {
      const result = parse(source, summary);
      if (result.ok) return [];
      return result.errors.map((e) => ({
        code: e.code,
        construct: e.details?.['construct'],
        at: [e.location.start.offset, e.location.end.offset],
      }));
    };
    expect(found('Text\n\n| a |\n|---|')).toEqual([
      { code: 'profile_violation', construct: 'table', at: [6, 11] },
    ]);
    expect(found('Text\n\nMore\n\n| a |\n|---|')).toEqual([
      { code: 'profile_violation', construct: 'paragraph', at: [6, 10] },
      { code: 'profile_violation', construct: 'table', at: [12, 17] },
    ]);
    expect(found('Text\n\nH\n===')).toEqual([
      { code: 'heading_not_allowed', construct: undefined, at: [6, 11] },
    ]);
    expect(found('Text\n\nH\n---')).toEqual([
      { code: 'heading_not_allowed', construct: undefined, at: [6, 11] },
    ]);
    expect(found('Text\n\n[r]: https://a.org')).toEqual([
      { code: 'reference_definition_not_allowed', construct: undefined, at: [6, 24] },
    ]);
    // definitions in front of a real non-first paragraph: both defects, once each
    expect(found('Text\n\n[r]: https://a.org\nMore')).toEqual([
      { code: 'reference_definition_not_allowed', construct: undefined, at: [6, 24] },
      { code: 'profile_violation', construct: 'paragraph', at: [25, 29] },
    ]);
    // a plain non-first paragraph and an emptied one keep their single error
    expect(found('Text\n\nMore')).toEqual([
      { code: 'profile_violation', construct: 'paragraph', at: [6, 10] },
    ]);
    expect(found('Text\n\n[](https://a.org)')).toEqual([
      { code: 'profile_violation', construct: 'paragraph', at: [6, 23] },
    ]);
    // the same blocks in first position and in the body profile give the same codes
    expect(found('| a |\n|---|')).toEqual([
      { code: 'profile_violation', construct: 'table', at: [0, 5] },
    ]);
    expect(
      codes('Text\n\n| a |\n|---|\n\nH\n===\n\n[r]: https://a.org', { profile: 'body' }),
    ).toEqual(['heading_not_allowed', 'reference_definition_not_allowed']);
  });
});

describe('links never contain links (§4.5, §6)', () => {
  const nested = (source: string): boolean => {
    const result = parse(source, { profile: 'body' });
    return !result.ok || checkAstRules(result.ast).length === 0;
  };

  it('keeps the outer brackets literal when an autolink is inside link text', () => {
    expect(paragraph('[a <https://x.org> b](https://y.org)')).toEqual([
      { type: 'text', value: '[a ' },
      { type: 'link', url: 'https://x.org', children: [{ type: 'text', value: 'https://x.org' }] },
      { type: 'text', value: ' b](https://y.org)' },
    ]);
    expect(paragraph('[<me@x.org>](https://y.org)')).toMatchObject([
      { type: 'text', value: '[' },
      { type: 'link', url: 'mailto:me@x.org' },
      { type: 'text', value: '](https://y.org)' },
    ]);
    expect(paragraph(`[a <noetelia:article/${ID.article}>](https://y.org)`)).toMatchObject([
      { type: 'text', value: '[a ' },
      { type: 'internal_link', target: { kind: 'article', id: ID.article } },
      { type: 'text', value: '](https://y.org)' },
    ]);
  });

  it('does so through emphasis and for every enclosing opener', () => {
    for (const source of [
      '[a *<https://x.org>* b](https://y.org)',
      '[[a <https://x.org> b](https://z.org)](https://y.org)',
      '[a [b <https://x.org>](https://z.org) c](https://y.org)',
      '[a <https://x.org> b](https://y.org) and [c](https://z.org)',
    ]) {
      expect(nested(source), source).toBe(true);
    }
    // a link after the autolink is still a link
    expect(paragraph('[a <https://x.org>] [b](https://y.org)')).toMatchObject([
      { type: 'text', value: '[a ' },
      { type: 'link', url: 'https://x.org' },
      { type: 'text', value: '] ' },
      { type: 'link', url: 'https://y.org' },
    ]);
  });

  it('deactivates only the openers that are open when a link or autolink finishes', () => {
    // openers pushed after the link are active again (the deactivation is a watermark)
    expect(paragraph('[a [b](https://x.org) [c](https://y.org)](https://z.org)')).toMatchObject([
      { type: 'text', value: '[a ' },
      { type: 'link', url: 'https://x.org' },
      { type: 'text', value: ' ' },
      { type: 'link', url: 'https://y.org' },
      { type: 'text', value: '](https://z.org)' },
    ]);
    expect(paragraph('[a <https://x.org> [c](https://y.org)')).toMatchObject([
      { type: 'text', value: '[a ' },
      { type: 'link', url: 'https://x.org' },
      { type: 'text', value: ' ' },
      { type: 'link', url: 'https://y.org' },
    ]);
    // an image opener stays active: the image is still rejected, once
    expect(codes('![alt [b](https://x.org)](https://y.org)')).toEqual([
      'markdown_image_not_allowed',
    ]);
    // emphasis around and inside a finished link still pairs up
    expect(paragraph('*a [b *c* d](https://x.org) e*')).toMatchObject([
      {
        type: 'emphasis',
        children: [
          { type: 'text', value: 'a ' },
          { type: 'link', children: [{ type: 'text' }, { type: 'emphasis' }, { type: 'text' }] },
          { type: 'text', value: ' e' },
        ],
      },
    ]);
  });
});

describe('block citations anchor to the immediately preceding sibling (provenance §3.3)', () => {
  const BLOCK = `::cite{id=${ID.cite} kind=paraphrase ${SRC}}`;

  it('anchors to a preceding block that produced a node', () => {
    expect(blocks(`Para.\n\n${BLOCK}`)).toMatchObject([
      { type: 'paragraph' },
      { type: 'citation_block', anchor: { start: 0, end: 1 } },
    ]);
  });

  it('never re-anchors to an earlier block when the preceding sibling was dropped as empty', () => {
    for (const empty of [
      '>',
      ':::callout{kind=note}\n:::',
      `:::claim{id=${ID.claim}}\n:::`,
      '[](https://a.org)',
      '- \n',
    ]) {
      const result = failure(`Para.\n\n${empty}\n\n${BLOCK}`);
      expect(
        result.errors.map((e) => e.code),
        JSON.stringify(empty),
      ).toEqual(['citation_missing_anchor']);
    }
  });

  it('applies to nested containers and to a citation that is not the first block', () => {
    expect(codes(`> Para.\n>\n> >\n>\n> ${BLOCK}`)).toEqual(['citation_missing_anchor']);
    expect(codes(BLOCK)).toEqual(['citation_missing_anchor']);
  });

  it('reports no second error when the preceding sibling was dropped because of an error', () => {
    expect(codes(`Para.\n\n:::bogus\n:::\n${BLOCK}`)).toEqual(['unknown_directive']);
  });

  it('still shares the anchor of a preceding block citation', () => {
    const second = `::cite{id=${ID.cite2} kind=paraphrase ${SRC}}`;
    expect(blocks(`Para.\n\n${BLOCK}\n${second}`)).toMatchObject([
      { type: 'paragraph' },
      { type: 'citation_block', anchor: { start: 0, end: 1 } },
      { type: 'citation_block', anchor: { start: 0, end: 1 } },
    ]);
  });
});

describe('owner-approved policies (D-081)', () => {
  const U = 'https://a.org';
  const nest = (levels: number, inner: string): string => {
    let open = '';
    let close = '';
    for (let i = 1; i <= levels; i += 1) {
      const d = i % 2 === 1 ? '*' : '_';
      open += `${d}w${String(i)} `;
      close = ` w${String(i)}${d}${close}`;
    }
    return `${open}${inner}${close}`;
  };

  describe('(a) empty constructs are omitted (spec §6.1)', () => {
    it('keeps the start and tightness decided by the source when items are omitted', () => {
      expect(blocks('3.\n4. x\n5.')).toMatchObject([
        { type: 'list', ordered: true, start: 3, tight: true, children: [{ type: 'list_item' }] },
      ]);
      expect(blocks('-\n-')).toEqual([]);
      expect(blocks('Before.\n\n>\n\n>>\n\nAfter.')).toHaveLength(2);
    });

    it('judges required labels after omission and never turns them into silence', () => {
      expect(codes(`:::details[[](${U})]\nx\n:::`)).toEqual(['missing_label']);
      expect(codes(`:claim[[](${U})]{id=${ID.claim}}`)).toEqual(['missing_label']);
      expect(codes(':::details\nx\n:::')).toEqual(['missing_label']);
    });

    it('treats a cite label that was all omitted as an empty label', () => {
      const [first] = blocks(`Text :cite[[](${U})]{id=${ID.cite} kind=paraphrase ${SRC}}`);
      expect(first).toMatchObject({
        children: [{ type: 'text' }, { type: 'citation', anchor: { start: 0, end: 1 } }],
      });
      expect(codes(`[](${U}):cite{id=${ID.cite} kind=paraphrase ${SRC}}`)).toEqual([
        'citation_missing_anchor',
      ]);
    });

    it('still reports the errors inside omitted constructs', () => {
      expect(codes('*[](ftp://a.org)*')).toEqual(['url_scheme_not_allowed']);
      expect(codes('>\n\n[](javascript:x)')).toEqual(['url_scheme_not_allowed']);
    });

    it('keeps an empty table cell and an empty callout title', () => {
      const [table, callout] = blocks(
        `| [](${U}) |\n|---|\n\n:::callout[[](${U})]{kind=tip}\nBody\n:::`,
      );
      expect(table).toMatchObject({
        children: [{ children: [{ type: 'table_cell', children: [] }] }],
      });
      expect(callout).toMatchObject({ type: 'callout', title: [] });
    });
  });

  describe('(b) inline nesting is bounded at 16 levels (spec §4.9)', () => {
    // the 17th level starts where the openers of the first 16 levels end
    const level17 = nest(16, 'X').indexOf('X');
    const limits = (source: string): [number, number][] =>
      failure(source)
        .errors.filter((e) => e.code === 'limit_exceeded')
        .map((e) => [e.location.start.offset, e.location.end.offset]);

    it('accepts 16 and rejects the 17th level, once, at its first token', () => {
      expect(parse(nest(16, 'x')).ok).toBe(true);
      expect(limits(nest(17, 'x'))).toEqual([[level17, level17 + 1]]);
      expect(limits(nest(18, 'x'))).toEqual([[level17, level17 + 1]]);
      expect(failure(nest(17, 'x')).errors[0]).toMatchObject({
        rule: 'NMD-E002',
        details: { limit: 'nesting_depth', max: 16 },
      });
    });

    it('counts each kind of construct and locates it at its first token', () => {
      const claim = `:claim[x]{id=${ID.claim}}`;
      const link = `[x](${U})`;
      const internal = `[x](noetelia:section/${ID.section})`;
      // a link, internal link, autolink or text directive is the 16th level inside 15 emphases ...
      for (const inner of [link, internal, `<${U}>`, claim]) {
        expect(parse(nest(15, inner)).ok, inner).toBe(true);
      }
      // ... and the 17th inside 16
      const at = (length: number): [number, number][] => [[level17, level17 + length]];
      expect(limits(nest(16, link))).toEqual(at(1));
      expect(limits(nest(16, internal))).toEqual(at(1));
      expect(limits(nest(16, `<${U}>`))).toEqual(at(1));
      expect(limits(nest(16, claim))).toEqual(at(':claim'.length));
      expect(limits(nest(16, '**x**'))).toEqual(at(2));
      expect(limits(nest(16, '_x_'))).toEqual(at(1));
    });

    it('counts the depth per inline content, separately from the container depth', () => {
      const quotes = `${'> '.repeat(16)}${nest(16, 'x')}`;
      expect(parse(quotes).ok).toBe(true);
      expect(codes(`${'> '.repeat(17)}x`)).toEqual(['limit_exceeded']);
      expect(parse(`:::callout[${nest(16, 'x')}]{kind=note}\nBody\n:::`).ok).toBe(true);
      expect(codes(`:::callout[${nest(17, 'x')}]{kind=note}\nBody\n:::`)).toEqual([
        'limit_exceeded',
      ]);
      expect(codes(`| ${nest(17, 'x')} |\n|---|`)).toEqual(['limit_exceeded']);
    });

    it('keeps recognition errors, also inside a rejected construct, and skips structural checks', () => {
      expect(codes(nest(16, '[x](ftp://a.org)'))).toEqual([
        'limit_exceeded',
        'url_scheme_not_allowed',
      ]);
      expect(codes(nest(16, '*[x](ftp://a.org)*'))).toEqual([
        'limit_exceeded',
        'url_scheme_not_allowed',
      ]);
      expect(codes(nest(16, '*<b>*'))).toEqual(['limit_exceeded', 'raw_html']);
      // directive checks need the finished structure: not run inside the rejected construct
      expect(codes(nest(16, '*:bogus[x]*'))).toEqual(['limit_exceeded']);
      expect(codes(nest(16, ':bogus[x]'))).toEqual(['limit_exceeded']);
    });
  });

  describe('(c) `$$` around nothing is literal paragraph text (spec §3.5)', () => {
    const pair = {
      type: 'paragraph',
      children: [
        { type: 'text', value: '$$' },
        { type: 'softbreak' },
        { type: 'text', value: '$$' },
      ],
    };

    it('yields one paragraph for adjacent and for blank-separated delimiters', () => {
      expect(blocks('$$\n$$')).toEqual([pair]);
      expect(blocks('$$\n\n$$')).toEqual([pair]);
      expect(blocks('$$\n\n  \n$$\n\nx')).toHaveLength(2);
      expect(blocks('A\n$$\n$$\nB')).toHaveLength(3);
      expect(blocks('> $$\n> $$')).toEqual([{ type: 'blockquote', children: [pair] }]);
    });

    it('is still recognised by its opening line', () => {
      expect(codes('$$\n$$\n$$')).toEqual(['unterminated_math_block']);
      expect(codes('$$\n$$', { profile: 'summary' })).toEqual(['profile_violation']);
      expect(blocks('$$\nx\n$$')).toEqual([{ type: 'math_block', tex: 'x' }]);
      expect(blocks('$$$$')).toEqual([
        { type: 'paragraph', children: [{ type: 'text', value: '$$$$' }] },
      ]);
    });
  });
});

describe('positions and normalization', () => {
  it('counts code points, not UTF-16 units', () => {
    const [e] = failure('😀😀 <b>').errors;
    expect(e?.location.start).toEqual({ line: 1, column: 4, offset: 3 });
    expect(e?.location.end).toEqual({ line: 1, column: 5, offset: 4 });
  });

  it('counts positions in the normalized source, whatever the line ending', () => {
    for (const eol of ['\n', '\r\n', '\r']) {
      const [e] = failure(`a${eol}b${eol}<i>`).errors;
      expect(e?.location.start).toEqual({ line: 3, column: 1, offset: 4 });
    }
  });

  it('ignores a byte-order mark', () => {
    expect(parse('\uFEFFhello')).toEqual(parse('hello'));
  });

  it('rejects control characters and unpaired surrogates, but allows tab', () => {
    expect(codes('a\u0000b\u007f\u0085 \ud800')).toEqual([
      'invalid_character',
      'invalid_character',
      'invalid_character',
      'invalid_character',
    ]);
    expect(codes('a &#0; &#x7F; &#xFFFE; &#xD800; &#xFDD0;')).toEqual(
      Array(5).fill('invalid_character'),
    );
    expect(paragraph('a\tb &#9;')).toEqual([{ type: 'text', value: 'a\tb \t' }]);
  });

  it('does not let a forbidden character hide another error', () => {
    expect(codes('\u0001<b>')).toEqual(['invalid_character', 'raw_html']);
  });
});

describe('versions and options', () => {
  it('accepts only the major and a not greater minor of the parser', () => {
    expect(DIALECT_VERSION).toBe('1.0');
    for (const v of ['1.1', '2.0', '0.9', '1', '1.0.0', 'x', '', '01.0', '1.00']) {
      const result = failure('hello', { dialectVersion: v });
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatchObject({
        code: 'unsupported_dialect_version',
        rule: 'NMD-E003',
        details: { requested: v },
      });
    }
    const ok = parse('hello', { dialectVersion: '1.0' });
    expect(ok.ok && ok.ast.dialect_version).toBe('1.0');
  });

  it('does not parse a source of an unsupported version', () => {
    expect(codes('# heading <b>', { dialectVersion: '2.0' })).toEqual([
      'unsupported_dialect_version',
    ]);
  });

  it('rejects unknown profiles and oversized sources before parsing', () => {
    expect(() => parse('x', { profile: 'other' as 'body' })).toThrow(TypeError);
    expect(() => parse('x'.repeat(DEFAULT_MAX_SOURCE_LENGTH + 1))).toThrow(SourceTooLargeError);
    expect(() => parse('xxxx', { maxSourceLength: 3 })).toThrow(SourceTooLargeError);
    expect(parse('xxx', { maxSourceLength: 3 }).ok).toBe(true);
    expect(parse('x'.repeat(DEFAULT_MAX_SOURCE_LENGTH)).ok).toBe(true);
  });

  it('is deterministic and does not share state between calls', () => {
    const source = `a${CITE}\n\n:claim[x]{id=${ID.claim}}`;
    const first = parse(source);
    expect(parse('<b>').ok).toBe(false);
    expect(parse(source)).toEqual(first);
    expect(JSON.stringify(parse(source))).toBe(JSON.stringify(first));
  });
});

describe('layer 2 (§7.3)', () => {
  const context: ValidationContext = {
    section_id: ID.section,
    known: { article: [ID.article], section: [], objective: [], source: [ID.source], path: [] },
    media: { [ID.media]: 'image' },
    claims: { [ID.claim]: '0190a8c4-5e2b-7c3d-8a1f-5ec000000002' },
    citations: {},
    video_hosts: ['Videos.Example'],
  };
  const withContext = (source: string, patch: Partial<ValidationContext> = {}): ParseResult =>
    parse(source, { context: { ...context, ...patch } });

  it('accepts references that resolve', () => {
    const source = `[a](noetelia:article/${ID.article}) x${CITE}\n\n::image{media=${ID.media} alt="a"}\n\n::video{url="https://VIDEOS.example/e/1" title="t"}`;
    expect(withContext(source).ok).toBe(true);
  });

  it('reports one error per reference, unknown before kind, and never mixes layers', () => {
    const result = withContext(
      `[a](noetelia:path/${ID.article})\n\n::video{media=${ID.media} title="t"}\n\n::video{url="https://evil.example/1" title="t"}\n\n:claim[x]{id=${ID.claim}}`,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => [e.code, e.rule])).toEqual([
      ['unknown_reference', 'NMD-E035'],
      ['media_kind_mismatch', 'NMD-E036'],
      ['video_provider_not_allowed', 'NMD-E037'],
      ['id_conflict', 'NMD-E038'],
    ]);
    expect(result.errors[1]?.details).toEqual({ id: ID.media, expected: 'video', actual: 'image' });
    expect(result.errors[2]?.details).toEqual({ host: 'evil.example' });
    expect(codes('<b>', { context })).toEqual(['raw_html']);
  });

  it('is not run without a context', () => {
    expect(parse(`[a](noetelia:article/${ID.article})`).ok).toBe(true);
  });
});
