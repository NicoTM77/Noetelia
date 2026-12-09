// Layer 2: referential validation against a snapshot of application data (§7.3).

import type { ErrorSink } from './errors.ts';
import type { Ref } from './run.ts';
import type { ValidationContext } from './types.ts';

/**
 * Checks the references recorded during layer 1 against `context`. One error per reference; an
 * unknown reference is reported before any kind or provider check (§7.2 Cap).
 */
export function checkReferences(
  refs: readonly Ref[],
  context: ValidationContext,
  sink: ErrorSink,
): void {
  const known = {
    article: new Set(context.known.article),
    section: new Set(context.known.section),
    objective: new Set(context.known.objective),
    source: new Set(context.known.source),
    path: new Set(context.known.path),
  };
  const hosts = new Set(context.video_hosts.map((h) => h.toLowerCase()));
  const lookup = (table: Readonly<Record<string, string>>, id: string): string | undefined =>
    Object.hasOwn(table, id) ? table[id] : undefined;

  for (const ref of refs) {
    switch (ref.t) {
      case 'link':
        if (!known[ref.kind].has(ref.id)) {
          sink.add({
            code: 'unknown_reference',
            start: ref.start,
            end: ref.end,
            details: { kind: ref.kind, id: ref.id },
          });
        }
        break;
      case 'source':
        if (!known.source.has(ref.id)) {
          sink.add({
            code: 'unknown_reference',
            start: ref.start,
            end: ref.end,
            details: { kind: 'source', id: ref.id },
          });
        }
        break;
      case 'media': {
        const actual = lookup(context.media, ref.id);
        if (actual === undefined) {
          sink.add({
            code: 'unknown_reference',
            start: ref.start,
            end: ref.end,
            details: { kind: 'media', id: ref.id },
          });
        } else if (actual !== ref.expected) {
          sink.add({
            code: 'media_kind_mismatch',
            start: ref.start,
            end: ref.end,
            details: { id: ref.id, expected: ref.expected, actual },
          });
        }
        break;
      }
      case 'video_url':
        if (!hosts.has(ref.host)) {
          sink.add({
            code: 'video_provider_not_allowed',
            start: ref.start,
            end: ref.end,
            details: { host: ref.host },
          });
        }
        break;
      case 'id': {
        const owner = lookup(ref.entity === 'claim' ? context.claims : context.citations, ref.id);
        if (owner !== undefined && owner !== context.section_id) {
          sink.add({
            code: 'id_conflict',
            start: ref.start,
            end: ref.end,
            details: { entity: ref.entity, id: ref.id },
          });
        }
        break;
      }
    }
  }
}
