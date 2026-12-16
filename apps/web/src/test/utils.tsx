import type { ReactElement } from 'react';

import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { vi } from 'vitest';

import { AnnounceProvider } from '../components/ui.tsx';
import { createQueryClient } from '../lib/queries.ts';

export function renderApp(ui: ReactElement) {
  const client = createQueryClient();
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <AnnounceProvider>{ui}</AnnounceProvider>
      </QueryClientProvider>,
    ),
  };
}

export interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: unknown;
}

export type Handler = (call: RecordedCall) => Response | Promise<Response>;

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { status: 200, ...init, headers });
}

export function problem(
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
): Response {
  return json(
    { status, code, title: code, retryable: false, request_id: 'req-test', ...extra },
    { status, headers: { 'Content-Type': 'application/problem+json' } },
  );
}

/** Replaces `fetch` by a recorder that answers by `METHOD /path` and fails on anything else. */
export function mockFetch(routes: Record<string, Handler>) {
  const calls: RecordedCall[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const text = typeof init?.body === 'string' ? init.body : undefined;
    const call: RecordedCall = {
      method,
      url,
      headers,
      body: text === undefined ? undefined : JSON.parse(text),
    };
    calls.push(call);
    const path = url.split('?')[0] ?? url;
    const handler = routes[`${method} ${path}`];
    if (handler === undefined) {
      return problem(500, 'unmocked', { detail: `${method} ${url}` });
    }
    return handler(call);
  });
  return {
    calls,
    spy,
    count: (key: string): number =>
      calls.filter((c) => `${c.method} ${c.url.split('?')[0] ?? c.url}` === key).length,
  };
}
