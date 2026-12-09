// Per-parse state shared by the block and inline parsers.

import type { ErrorSink, RawError } from './errors.ts';
import type { ErrorCode, ErrorDetails, InternalLinkKind, MediaKind, Profile } from './types.ts';

/** A reference recorded with its location for layer-2 validation (§7.3). */
export type Ref =
  | { t: 'link'; kind: InternalLinkKind; id: string; start: number; end: number }
  | { t: 'source'; id: string; start: number; end: number }
  | { t: 'media'; id: string; expected: MediaKind; start: number; end: number }
  | { t: 'video_url'; host: string; start: number; end: number }
  | { t: 'id'; entity: 'claim' | 'citation'; id: string; start: number; end: number };

export interface Run {
  readonly profile: Profile;
  readonly sink: ErrorSink;
  /** Claim and citation ids seen so far, in source order of their `id` attributes (§7.2). */
  readonly ids: Set<string>;
  readonly refs: Ref[];
}

/**
 * Collects errors of one construct scope. The inline parser buffers its errors so that the
 * contents of a rejected Markdown image can be discarded; `flush` hands them to the sink.
 */
export class Reporter {
  readonly buffer: RawError[] = [];
  private readonly run: Run;
  /** Errors are dropped while true (inside a skipped construct, §7.2 recovery). */
  readonly suppressed: boolean;
  private readonly direct: boolean;

  constructor(run: Run, suppressed: boolean, direct: boolean) {
    this.run = run;
    this.suppressed = suppressed;
    this.direct = direct;
  }

  add(code: ErrorCode, start: number, end: number, details?: ErrorDetails): void {
    if (this.suppressed) return;
    const error: RawError =
      details === undefined ? { code, start, end } : { code, start, end, details };
    if (this.direct) this.run.sink.add(error);
    else this.buffer.push(error);
  }

  get mark(): number {
    return this.buffer.length;
  }

  truncate(mark: number): void {
    this.buffer.length = Math.min(this.buffer.length, mark);
  }

  flush(): void {
    for (const error of this.buffer) this.run.sink.add(error);
    this.buffer.length = 0;
  }
}

export function directReporter(run: Run, suppressed: boolean): Reporter {
  return new Reporter(run, suppressed, true);
}

export function bufferedReporter(run: Run, suppressed: boolean): Reporter {
  return new Reporter(run, suppressed, false);
}
