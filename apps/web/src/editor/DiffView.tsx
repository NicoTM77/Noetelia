import type { DiffLine } from '../lib/diff.ts';

/**
 * Unified diff with `+` and `−` signs *and* different backgrounds (never colour alone, WCAG 1.4.1).
 * The text is a React child, so it is always inert text (SECURITY.md §4.3.1 item 8).
 */
export function DiffView({ lines, label }: { lines: readonly DiffLine[]; label: string }) {
  return (
    <div className="diff" role="group" aria-label={label} tabIndex={0}>
      {lines.map((line, index) => (
        <div key={index} className={line.sign === '+' ? 'add' : line.sign === '−' ? 'del' : 'ctx'}>
          <span className="sign" aria-hidden="true">
            {line.sign}
          </span>
          <span>
            {line.sign !== ' ' && (
              <span className="visually-hidden">{line.sign === '+' ? 'Added: ' : 'Removed: '}</span>
            )}
            {line.text === '' ? '\u00a0' : line.text}
          </span>
        </div>
      ))}
    </div>
  );
}
