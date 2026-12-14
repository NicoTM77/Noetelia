import { useEffect } from 'react';

import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';

import { AnnounceProvider } from '../components/ui.tsx';
import { onUnauthenticated } from '../lib/api.ts';
import { getThemeController } from '../lib/hooks.ts';

import { AppRouter } from './router.tsx';

/** A lost session leaves the single-page app for the server-rendered sign-in page (D-083). */
function redirectToSignIn(): void {
  window.location.assign('/login');
}

export function App({ client }: { client: QueryClient }) {
  useEffect(() => {
    getThemeController(); // keeps the attribute, the stored value and other tabs in step
    onUnauthenticated(redirectToSignIn);
    return () => {
      onUnauthenticated(undefined);
    };
  }, []);
  return (
    <QueryClientProvider client={client}>
      <AnnounceProvider>
        <AppRouter />
      </AnnounceProvider>
    </QueryClientProvider>
  );
}
