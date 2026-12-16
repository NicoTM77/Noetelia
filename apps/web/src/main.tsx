import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/App.tsx';
import { createQueryClient, sessionOptions } from './lib/queries.ts';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Root element #root not found');
}

const client = createQueryClient();
// The CSRF token and the principal come with the session; a 401 sends the user to the sign-in page.
client.query(sessionOptions).catch(() => undefined);

createRoot(container).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
