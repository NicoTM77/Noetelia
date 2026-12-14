// The Light / Dark / System choice (docs/design/knowledge-ui/README.md §7.1). One component for
// Settings and for the phone Menu sheet.
import { useId, useState } from 'react';

import { getThemeController, useThemeChoice } from '../lib/hooks.ts';
import { S } from '../lib/strings.ts';
import type { ThemeChoice } from '../lib/theme.ts';

const OPTIONS: readonly { value: ThemeChoice; label: string; hint: string }[] = [
  { value: 'system', label: S.settings.system, hint: S.settings.systemHint },
  { value: 'light', label: S.settings.light, hint: S.settings.lightHint },
  { value: 'dark', label: S.settings.dark, hint: S.settings.darkHint },
];

export function Appearance({ showHints }: { showHints: boolean }) {
  const choice = useThemeChoice();
  const name = useId();
  const [notPersisted, setNotPersisted] = useState<ThemeChoice | null>(null);
  const status =
    notPersisted === null
      ? S.settings.saved
      : S.settings.notSaved(OPTIONS.find((o) => o.value === notPersisted)?.label ?? notPersisted);

  return (
    <>
      <fieldset data-theme-group>
        <legend className={showHints ? 'visually-hidden' : undefined}>
          {showHints ? S.settings.themeLegend : <strong>{S.nav.appearance}</strong>}
        </legend>
        {OPTIONS.map((option) => (
          <label className="choice" key={option.value}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={choice === option.value}
              onChange={() => {
                const { persisted } = getThemeController().setChoice(option.value);
                setNotPersisted(persisted ? null : option.value);
              }}
            />
            <span>
              <strong>{option.label}</strong>
            </span>
            {showHints && <span className="hint">{option.hint}</span>}
          </label>
        ))}
      </fieldset>
      <p className="meta" role="status" data-testid="theme-status">
        {status}
      </p>
    </>
  );
}
