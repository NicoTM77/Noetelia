// Small routes: the resolver of internal section links and the not-found page.
import { useEffect } from 'react';

import { Link, useNavigate } from '../app/nav.tsx';

import { Empty, ErrorBanner, Skeleton, useAnnounce } from '../components/ui.tsx';
import { getJson, isApiError } from '../lib/api.ts';
import { usePageTitle } from '../lib/hooks.ts';
import { S } from '../lib/strings.ts';
import type { Section } from '../lib/types.ts';
import { useQuery } from '@tanstack/react-query';

/** `noetelia:section/<id>` has no article in its address: read the section, then open its article. */
export function SectionResolver({ sectionId }: { sectionId: string }) {
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ['section', sectionId],
    queryFn: () => getJson<Section>(`/sections/${sectionId}`),
  });
  const announce = useAnnounce();
  usePageTitle(S.loading, announce);
  const articleId = query.data?.article_id;
  useEffect(() => {
    if (articleId === undefined) return;
    void navigate({
      to: '/articles/$articleId',
      params: { articleId },
      hash: `section-${sectionId}`,
      replace: true,
    });
  }, [articleId, sectionId, navigate]);

  if (query.isError) {
    if (isApiError(query.error) && query.error.code === 'not_found') {
      return (
        <div className="page">
          <Empty title={S.article.notFoundTitle}>
            <p>{S.article.notFoundBody}</p>
            <Link className="btn" to="/library">
              {S.article.backToLibrary}
            </Link>
          </Empty>
        </div>
      );
    }
    return (
      <div className="page">
        <ErrorBanner error={query.error} what="the section" onRetry={() => void query.refetch()} />
      </div>
    );
  }
  return (
    <div className="page">
      <Skeleton rows={2} label={S.loading} />
    </div>
  );
}

export function NotFoundScreen() {
  const announce = useAnnounce();
  usePageTitle(S.notFound.title, announce);
  return (
    <div className="page">
      <h1 tabIndex={-1}>{S.notFound.title}</h1>
      <Empty title={S.notFound.title} headingLevel={2}>
        <p>{S.notFound.body}</p>
        <Link className="btn" to="/library">
          {S.article.backToLibrary}
        </Link>
      </Empty>
    </div>
  );
}
