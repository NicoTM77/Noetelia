// Settings: appearance and keyboard (docs/design/knowledge-ui/README.md §4.7). Other settings
// belong to later milestones.
import { Appearance } from '../components/Appearance.tsx';
import { Field, useAnnounce } from '../components/ui.tsx';
import { useShell } from '../app/Shell.tsx';
import { usePageTitle } from '../lib/hooks.ts';
import {
  READING_WIDTHS,
  isReadingWidth,
  setReadingWidth,
  setSetting,
  useReadingWidth,
  useSetting,
} from '../lib/settings.ts';
import { S } from '../lib/strings.ts';

export function SettingsScreen() {
  const announce = useAnnounce();
  const { openShortcuts } = useShell();
  const singleKey = useSetting('singleKeyShortcuts');
  const tabIndents = useSetting('tabIndents');
  const readingWidth = useReadingWidth();
  usePageTitle(S.settings.title, announce);

  return (
    <div className="page">
      <div className="page__head">
        <h1 tabIndex={-1}>{S.settings.title}</h1>
      </div>
      <div className="settings">
        <section className="card" aria-labelledby="appearance-h">
          <h2 id="appearance-h">{S.settings.appearance}</h2>
          <Appearance showHints />
        </section>
        <section className="card" aria-labelledby="reading-h" data-desktop-only>
          <h2 id="reading-h">{S.settings.reading}</h2>
          <Field label={S.settings.readingWidth} hint={S.settings.readingWidthHint}>
            {(props) => (
              <select
                {...props}
                value={readingWidth}
                data-testid="settings-reading-width"
                onChange={(event) => {
                  const next = event.target.value;
                  if (isReadingWidth(next)) setReadingWidth(next);
                }}
              >
                {READING_WIDTHS.map((choice) => (
                  <option key={choice} value={choice}>
                    {S.article.widths[choice] ?? choice}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </section>
        <section className="card" aria-labelledby="kb-h">
          <h2 id="kb-h">{S.settings.keyboard}</h2>
          <label className="choice">
            <input
              type="checkbox"
              checked={singleKey}
              onChange={(event) => {
                setSetting('singleKeyShortcuts', event.target.checked);
              }}
            />
            <span>
              <strong>{S.settings.singleKey}</strong>
            </span>
            <span className="hint">{S.settings.singleKeyHint}</span>
          </label>
          <label className="choice">
            <input
              type="checkbox"
              checked={tabIndents}
              onChange={(event) => {
                setSetting('tabIndents', event.target.checked);
              }}
            />
            <span>
              <strong>{S.settings.tabIndent}</strong>
            </span>
            <span className="hint">{S.settings.tabIndentHint}</span>
          </label>
          <button className="btn" type="button" aria-haspopup="dialog" onClick={openShortcuts}>
            {S.settings.showShortcuts}
          </button>
        </section>
      </div>
    </div>
  );
}
