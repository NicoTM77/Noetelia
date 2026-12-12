import { describe, expect, it } from 'vitest';

import { extractReferences, parse } from './index.ts';

const MEDIA_A = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c9d';
const MEDIA_B = '0193a5c4-7e11-7b44-9d3e-5a6b7c8d9e0f';
const MEDIA_C = '0193a5c4-7e12-7c55-8e4f-6b7c8d9e0f1a';
const ARTICLE = '0193a5c4-7e13-7d66-9f50-7c8d9e0f1a2b';
const SECTION = '0193a5c4-7e14-7e77-a061-8d9e0f1a2b3c';
const SOURCE = '0193a5c4-7e15-7f88-b172-9e0f1a2b3c4d';
const CLAIM = '0193a5c4-7e16-7099-8283-af1a2b3c4d5e';
const CITATION = '0193a5c4-7e17-71aa-9394-b02b3c4d5e6f';

function ast(source: string) {
  const result = parse(source);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.ast;
}

describe('extractReferences', () => {
  it('collects each distinct media ID once with the kind its directive needs', () => {
    const refs = extractReferences(
      ast(
        [
          `::image{media=${MEDIA_A} alt="First"}`,
          '',
          `::audio[A caption]{media=${MEDIA_B} title="Listen"}`,
          '',
          `::image{media=${MEDIA_A} decorative}`,
          '',
          `::video{media=${MEDIA_C} title="Local video"}`,
          '',
          '::video{url="https://www.youtube-nocookie.com/embed/abc" title="External"}',
        ].join('\n'),
      ),
    );
    expect(refs.media).toEqual([
      { id: MEDIA_A, kind: 'image' },
      { id: MEDIA_B, kind: 'audio' },
      { id: MEDIA_C, kind: 'video' },
    ]);
  });

  it('collects internal links from paragraphs, lists, tables and labels', () => {
    const refs = extractReferences(
      ast(
        [
          `See [the article](noetelia:article/${ARTICLE}) and *[the section](noetelia:section/${SECTION})*.`,
          '',
          `- [again](noetelia:article/${ARTICLE})`,
          '',
          `| a |`,
          `|---|`,
          `| [cell](noetelia:section/${SECTION}) |`,
        ].join('\n'),
      ),
    );
    expect(refs.links).toEqual([
      { kind: 'article', id: ARTICLE },
      { kind: 'section', id: SECTION },
    ]);
  });

  it('collects claims, citations and cited sources', () => {
    const refs = extractReferences(
      ast(
        `:claim[Water boils at 100 degrees.]{id=${CLAIM}}:cite{id=${CITATION} kind=paraphrase src="noetelia:source/${SOURCE}"}`,
      ),
    );
    expect(refs.claims).toEqual([CLAIM]);
    expect(refs.citations).toEqual([CITATION]);
    expect(refs.sources).toEqual([SOURCE]);
  });

  it('finds nothing in plain text, code and math', () => {
    const refs = extractReferences(
      ast(['Plain text.', '', '```text', `::image{media=${MEDIA_A} alt="x"}`, '```'].join('\n')),
    );
    expect(refs).toEqual({ media: [], links: [], sources: [], claims: [], citations: [] });
  });
});
