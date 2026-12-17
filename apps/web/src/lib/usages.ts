// Grouping of `source.usages` rows for display. The API orders the rows by article and then by
// the order of the sections inside it, so the rows of one article are neighbours, also across
// the page boundary; grouping them needs no sorting and never reorders what the server decided.
import type { SourceUsage } from './types.ts';

export interface UsageGroup {
  readonly articleId: string;
  readonly title: string;
  readonly sections: readonly SourceUsage[];
}

export function groupUsages(rows: readonly SourceUsage[]): UsageGroup[] {
  const groups: { articleId: string; title: string; sections: SourceUsage[] }[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last?.articleId === row.article_id) last.sections.push(row);
    else groups.push({ articleId: row.article_id, title: row.article_title, sections: [row] });
  }
  return groups;
}

export function totalCitations(rows: readonly SourceUsage[]): number {
  return rows.reduce((sum, row) => sum + row.citation_count, 0);
}
