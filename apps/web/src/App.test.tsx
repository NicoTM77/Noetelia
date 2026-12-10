import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { App } from './App.tsx';

describe('App', () => {
  it('renders the placeholder heading', () => {
    expect(renderToStaticMarkup(<App />)).toBe('<main><h1>Noetelia</h1></main>');
  });
});
