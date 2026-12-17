// How the pinpoint of one citation is written in reading mode (provenance-1 §2.3): `p. 12`,
// `pp. 12–14`, `ch. Two`, … The same source can be cited many times with different pinpoints, so
// the text belongs to the citation, never to the source.
import type { CitationLocator as Locator } from '@noetelia/content';

/** `83` as `1:23`, `3723` as `1:02:03`. */
export function clockTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const two = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${String(h)}:${two(m)}:${two(s)}` : `${String(m)}:${two(s)}`;
}

/** The pinpoint as text; the empty string when the citation names no place. */
export function locatorText(locator: Locator | null | undefined): string {
  if (locator === null || locator === undefined) return '';
  const parts: string[] = [];
  const pages = locator.pages;
  if (pages !== undefined) {
    parts.push(
      pages.to === null || pages.to === pages.from
        ? `p. ${pages.from}`
        : `pp. ${pages.from}–${pages.to}`,
    );
  }
  if (locator.chapter !== undefined) parts.push(`ch. ${locator.chapter}`);
  if (locator.section !== undefined) parts.push(`sec. ${locator.section}`);
  if (locator.figure !== undefined) parts.push(`fig. ${locator.figure}`);
  if (locator.table !== undefined) parts.push(`table ${locator.table}`);
  if (locator.paragraph !== undefined) parts.push(`para. ${locator.paragraph}`);
  const time = locator.timestamp;
  if (time !== undefined) {
    parts.push(
      time.end === null
        ? `at ${clockTime(time.start)}`
        : `at ${clockTime(time.start)}–${clockTime(time.end)}`,
    );
  }
  return parts.join(', ');
}
