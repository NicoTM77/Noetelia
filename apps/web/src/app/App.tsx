import { useEffect } from 'react';

import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';

import { AnnounceProvider } from '../components/ui.tsx';
import { onUnauthenticated } from '../lib/api.ts';
import { getThemeController } from '../lib/hooks.ts';
import { handleUnauthenticated } from '../lib/session.ts';

import { AppRouter } from './router.tsx';

export function App({ client }: { client: QueryClient }) {
  useEffect(() => {
    getThemeController(); // keeps the attribute, the stored value and other tabs in step
    // A lost session leaves for the server-rendered sign-in page (D-083), unless unsaved work
    // would be lost: then the page stays and shows the notice (src/lib/session.ts).
    onUnauthenticated(() => {
      handleUnauthenticated();
    });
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
