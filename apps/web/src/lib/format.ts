import { S } from './strings.ts';
import type { PrincipalRef } from './types.ts';

/** Relative time in words ("2 hours ago"); an absolute date after a week. */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const seconds = Math.round((now.getTime() - then.getTime()) / 1000);
  if (Number.isNaN(seconds)) return iso;
  if (seconds < 45) return S.time.justNow;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return S.time.minutes(minutes);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return S.time.hours(hours);
  const days = Math.round(hours / 24);
  if (days === 1) return S.time.yesterday;
  if (days < 8) return S.time.days(days);
  return then.toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function principalName(principal: PrincipalRef): string {
  if (principal.type === 'session') return S.principal['session'] ?? principal.display_name;
  return principal.display_name;
}

/** Folder path as one line, for example `Learning science › Memory`. */
export function pathLabel(path: readonly { name: string }[]): string {
  return path.map((p) => p.name).join(' › ');
}

export function languageName(code: string | null | undefined): string {
  if (code === undefined || code === null) return '';
  return S.languages[code] ?? code;
}

/** Bytes as a short human text, for upload limits. */
export function byteLabel(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '')} GB`;
  if (bytes >= 1024 ** 2) return `${String(Math.round(bytes / 1024 ** 2))} MB`;
  return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
}
