// The source form's mapping to CSL-JSON: a new record is complete, and an edit is a minimal merge
// patch that never rewrites what the author did not touch (members the form does not know, author
// names that are stored as given/family).
import { describe, expect, it } from 'vitest';

import {
  EMPTY_SOURCE_VALUES,
  authorNames,
  checkValues,
  cslFromValues,
  cslPatch,
  doiUrl,
  sourceLabel,
  valuesFromSource,
} from './sources.ts';
import type { Source } from './types.ts';

const stored = {
  id: '01a28100-95fd-7952-bcdc-811e76178ffe',
  title: 'Biology of Plants',
  authors: ['Peter H. Raven', 'Ray F. Evert'],
  year: 2013,
  url: 'https://example.org/bp',
  type: 'book',
  revision: '"r1"',
  language: null,
  tags: [],
  created_at: '',
  updated_at: '',
  csl: {
    type: 'book',
    title: 'Biology of Plants',
    author: [{ given: 'Peter H.', family: 'Raven' }, { literal: 'Ray F. Evert' }],
    issued: { 'date-parts': [[2013]] },
    URL: 'https://example.org/bp',
    publisher: 'W. H. Freeman',
    ISBN: '978-1-4292-1961-7',
  },
  notes: null,
  private_copy_media_id: null,
  citation_count: 2,
  claim_count: 0,
} as unknown as Source;

describe('forms to CSL-JSON', () => {
  it('builds the whole record of a new source', () => {
    expect(
      cslFromValues({
        ...EMPTY_SOURCE_VALUES,
        type: 'scientific_paper',
        title: ' A paper ',
        authors: 'Ada Lovelace\n\n  Alan Turing ',
        year: '1950',
        url: 'https://example.org/p',
        doi: '10.1000/xyz',
      }),
    ).toEqual({
      type: 'article-journal',
      title: 'A paper',
      author: [{ literal: 'Ada Lovelace' }, { literal: 'Alan Turing' }],
      issued: { 'date-parts': [[1950]] },
      URL: 'https://example.org/p',
      DOI: '10.1000/xyz',
    });
  });

  it('a minimal record has only a type and a title', () => {
    expect(cslFromValues({ ...EMPTY_SOURCE_VALUES, title: 'Only a title' })).toEqual({
      type: 'webpage',
      title: 'Only a title',
    });
  });

  it('shows stored names the way the server derives them', () => {
    expect(authorNames(stored.csl)).toEqual(['Peter H. Raven', 'Ray F. Evert']);
    expect(valuesFromSource(stored)).toMatchObject({
      type: 'book',
      title: 'Biology of Plants',
      authors: 'Peter H. Raven\nRay F. Evert',
      year: '2013',
      doi: '',
    });
  });
});

describe('cslPatch', () => {
  const before = valuesFromSource(stored);

  it('an unchanged form patches nothing', () => {
    expect(cslPatch(before, { ...before })).toEqual({});
  });

  it('changes only what changed: other CSL members and given/family names stay as stored', () => {
    expect(cslPatch(before, { ...before, year: '2014' })).toEqual({
      issued: { 'date-parts': [[2014]] },
    });
  });

  it('removing a value sets the member to null (RFC 7396)', () => {
    expect(cslPatch(before, { ...before, url: '', year: '' })).toEqual({ URL: null, issued: null });
  });

  it('rewrites the author list only when it was edited', () => {
    expect(cslPatch(before, { ...before, authors: 'Peter H. Raven' })).toEqual({
      author: [{ literal: 'Peter H. Raven' }],
    });
  });
});

describe('checkValues', () => {
  const ok = { ...EMPTY_SOURCE_VALUES, title: 'T' };

  it('needs a title and plausible optional fields', () => {
    expect(checkValues(ok)).toEqual({});
    expect(checkValues({ ...ok, title: '  ' }).title).toBeDefined();
    expect(checkValues({ ...ok, year: '20x1' }).year).toBeDefined();
    expect(checkValues({ ...ok, url: 'javascript:alert(1)' }).url).toBeDefined();
    expect(checkValues({ ...ok, url: 'not a url' }).url).toBeDefined();
    expect(checkValues({ ...ok, url: 'https://example.org', year: '2020' })).toEqual({});
  });
});

describe('labels', () => {
  it('names a source like a citation, with et al. for several authors', () => {
    expect(sourceLabel(stored)).toBe('Peter H. Raven et al. (2013)');
    expect(sourceLabel({ title: 'Untitled', authors: [], year: null })).toBe('Untitled');
  });

  it('turns a DOI into a link only when it is one', () => {
    expect(doiUrl('10.1000/xyz123')).toBe('https://doi.org/10.1000/xyz123');
    expect(doiUrl('doi:10.1000/xyz123')).toBe('https://doi.org/10.1000/xyz123');
    expect(doiUrl('https://doi.org/10.1000/xyz123')).toBe('https://doi.org/10.1000/xyz123');
    expect(doiUrl('javascript:alert(1)')).toBeNull();
    expect(doiUrl('not a doi')).toBeNull();
  });
});
