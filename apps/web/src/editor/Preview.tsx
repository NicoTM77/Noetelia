// Live preview: the same renderer and `.reader` styles as reading mode (README §4.3). It is a
// region of its own that is never announced while typing; only the problem count is.
import { useMemo } from 'react';

import type { BlockNode } from '@noetelia/content';

import { Blocks, SectionView } from '../render/Reader.tsx';
import { makeEnv, ReaderEnvContext, type IncludedBundle } from '../render/env.ts';
import { S } from '../lib/strings.ts';
import type { Language } from '../lib/types.ts';

import type { PreviewSection } from './analysis.ts';

export interface PreviewData {
  readonly tldr: readonly BlockNode[];
  readonly sections: readonly PreviewSection[];
}

export function Preview({
  data,
  included,
  language,
}: {
  data: PreviewData;
  included: IncludedBundle;
  language: Language;
}) {
  const env = useMemo(() => {
    const blocks = [...data.tldr, ...data.sections.flatMap((s) => s.blocks)];
    return makeEnv(included, blocks, { language });
  }, [data, included, language]);
  return (
    <ReaderEnvContext.Provider value={env}>
      <div className="reader" data-detail="full" lang={language}>
        {data.tldr.length > 0 && (
          <section className="tldr" aria-label={S.article.tldr}>
            <h2>{S.article.tldr}</h2>
            <Blocks blocks={data.tldr} />
          </section>
        )}
        {data.sections.map((section, index) => (
          <SectionView
            key={index}
            section={{
              id: String(index),
              title: section.title,
              depth: section.level,
              summary: null,
              body: section.blocks,
            }}
          />
        ))}
      </div>
    </ReaderEnvContext.Provider>
  );
}
