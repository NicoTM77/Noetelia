// The callout and claim dialogs explain what they insert, and write Markdown that the shared parser
// accepts, including the collapsible form (a `details` container around the callout: the outer
// fence must be longer than the inner one).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { S } from '../lib/strings.ts';

import { analyze } from './analysis.ts';
import {
  CalloutDialog,
  ClaimDialog,
  calloutMarkup,
  claimMarkup,
  escapeDirectiveLabel,
} from './InsertDialogs.tsx';

const valid = (markup: string): void => {
  expect(analyze(`# T\n\nIntro.\n${markup}`).problems).toEqual([]);
};

describe('markup', () => {
  it.each(['note', 'tip', 'warning', 'important'] as const)('a %s callout is valid', (kind) => {
    valid(calloutMarkup(kind, 'Careful with the dose.', null));
  });

  it('a collapsible callout is a details container around the callout, and valid', () => {
    const markup = calloutMarkup('tip', 'Water daily.', { title: 'Care [advice]' });
    expect(markup).toContain('::::details[Care \\[advice\\]]');
    expect(markup).toContain(':::callout{kind=tip}');
    valid(markup);
  });

  it('an empty callout text gets a placeholder so the container is never empty', () => {
    valid(calloutMarkup('note', '   ', null));
  });

  it('a claim is valid and its label cannot end early', () => {
    const id = '01a28100-9689-7cc3-b11f-7ff1dd63333b';
    expect(claimMarkup('Light drives [photosynthesis].', id)).toBe(
      `:claim[Light drives \\[photosynthesis\\].]{id=${id}}`,
    );
    valid(`\n${claimMarkup('Light drives photosynthesis.', id)}\n`);
    expect(escapeDirectiveLabel('a\\b\n c')).toBe('a\\\\b c');
  });
});

describe('CalloutDialog', () => {
  it('explains the four kinds and the collapsible option at insertion time', async () => {
    render(
      <CalloutDialog open onClose={() => undefined} selection="" onInsert={() => undefined} />,
    );
    for (const hint of [
      S.callout.noteHint,
      S.callout.tipHint,
      S.callout.warningHint,
      S.callout.importantHint,
      S.callout.collapsibleHint,
    ]) {
      expect(await screen.findByText(hint)).toBeTruthy();
    }
    expect(screen.getByText(S.callout.explain)).toBeTruthy();
  });

  it('inserts the chosen kind, collapsible with its title, and uses the selection as the text', async () => {
    const user = userEvent.setup();
    const onInsert = vi.fn();
    render(
      <CalloutDialog
        open
        onClose={() => undefined}
        selection="Mind the gap."
        onInsert={onInsert}
      />,
    );
    // the hint is part of each option's accessible name
    await user.click(await screen.findByRole('radio', { name: new RegExp(S.callout.warning) }));
    await user.click(screen.getByRole('checkbox', { name: new RegExp(S.callout.collapsible) }));
    await user.click(screen.getByRole('button', { name: S.callout.insert }));
    // collapsible needs a title: nothing is inserted until it is given
    expect(onInsert).not.toHaveBeenCalled();
    expect(await screen.findByText(S.callout.titleRequired)).toBeTruthy();
    await user.type(screen.getByLabelText(S.callout.titleLabel), 'Safety');
    await user.click(screen.getByRole('button', { name: S.callout.insert }));
    expect(onInsert).toHaveBeenCalledTimes(1);
    const markup = String(onInsert.mock.calls[0]?.[0]);
    expect(markup).toContain('::::details[Safety]');
    expect(markup).toContain(':::callout{kind=warning}');
    expect(markup).toContain('Mind the gap.');
    valid(markup);
  });
});

describe('CalloutDialog in edit mode', () => {
  it.each([
    ['plain', ':::callout[Titled warning]{kind=warning}\nMind the gap.\n:::', null],
    [
      'collapsible',
      '::::details[Open me]\n:::callout[Inner title]{kind=warning}\nMind the gap.\n:::\n::::',
      'Open me',
    ],
  ] as const)(
    'Save changes keeps the callout title (%s)',
    async (name, block, collapsibleTitle) => {
      const user = userEvent.setup();
      const onInsert = vi.fn();
      render(
        <CalloutDialog
          open
          onClose={() => undefined}
          selection=""
          onInsert={onInsert}
          existing={{
            kind: 'warning',
            text: 'Mind the gap.',
            collapsibleTitle,
            label: name === 'plain' ? 'Titled warning' : 'Inner title',
            fence: 3,
          }}
        />,
      );
      await user.click(await screen.findByRole('button', { name: S.callout.save }));
      expect(onInsert).toHaveBeenCalledWith(block);
    },
  );
});

describe('ClaimDialog', () => {
  it('says that claims are optional and ordinary prose can be cited without one', async () => {
    render(<ClaimDialog open onClose={() => undefined} selection="" onInsert={() => undefined} />);
    expect(await screen.findByText(/Claims are optional/u)).toBeTruthy();
    expect(screen.getByText(/ordinary prose can cite a source/u)).toBeTruthy();
  });

  it('needs a statement, then inserts a claim directive', async () => {
    const user = userEvent.setup();
    const onInsert = vi.fn();
    render(<ClaimDialog open onClose={() => undefined} selection="" onInsert={onInsert} />);
    await user.click(await screen.findByRole('button', { name: S.claim.insert }));
    expect(await screen.findByText(S.claim.textRequired)).toBeTruthy();
    expect(onInsert).not.toHaveBeenCalled();
    await user.type(
      screen.getByLabelText(S.claim.textLabel),
      'Water boils at 100 °C at sea level.',
    );
    await user.click(screen.getByRole('button', { name: S.claim.insert }));
    expect(String(onInsert.mock.calls[0]?.[0])).toMatch(
      /^:claim\[Water boils at 100 °C at sea level\.\]\{id=[0-9a-f-]{36}\}$/u,
    );
  });
});
