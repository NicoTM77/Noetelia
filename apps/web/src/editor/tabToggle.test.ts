// The Tab setting: Control+Shift+M toggles it on every platform. On a Mac, Command+Shift+M is the
// browser's own (Chrome opens the profile menu), so the editor never claimed it; the help text,
// the shortcut list and the button name the Control key.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { S } from '../lib/strings.ts';

import { createEditor, TAB_TOGGLE_KEY, type EditorHandle } from './cm.ts';

let handle: EditorHandle | null = null;

function mount(onToggleTabIndents: () => void): EditorHandle {
  const parent = document.createElement('div');
  document.body.append(parent);
  handle = createEditor({
    parent,
    doc: 'Some text.',
    nonce: undefined,
    describedBy: 'x',
    dark: false,
    tabIndents: false,
    onChange: () => undefined,
    onSave: () => undefined,
    onInsertLink: () => undefined,
    onToggleTabIndents,
  });
  return handle;
}

function press(editor: EditorHandle, init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  // CodeMirror reads the legacy key code of the event where the browser supplies one (jsdom does
  // not derive it from `code`).
  Object.defineProperty(event, 'keyCode', { value: init.code === 'KeyM' ? 77 : 9 });
  editor.view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

afterEach(() => {
  handle?.destroy();
  handle = null;
  document.body.replaceChildren();
});

describe('the Tab toggle shortcut', () => {
  it('is bound to the Control key, not to Command', () => {
    expect(TAB_TOGGLE_KEY).toBe('Ctrl-Shift-m');
  });

  it('Control+Shift+M toggles, and the editor keeps the key from the browser', () => {
    const toggle = vi.fn();
    const editor = mount(toggle);
    const prevented = press(editor, {
      key: 'M',
      code: 'KeyM',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(prevented).toBe(true);
  });

  it('works in both directions: every press toggles', () => {
    const toggle = vi.fn();
    const editor = mount(toggle);
    press(editor, { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true });
    press(editor, { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true });
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it('Command+Shift+M is left to the browser', () => {
    const toggle = vi.fn();
    const editor = mount(toggle);
    const prevented = press(editor, {
      key: 'M',
      code: 'KeyM',
      metaKey: true,
      shiftKey: true,
    });
    expect(toggle).not.toHaveBeenCalled();
    expect(prevented).toBe(false);
  });

  it('Tab is not claimed while the setting is off, so focus can leave the editor', () => {
    const editor = mount(() => undefined);
    expect(press(editor, { key: 'Tab', code: 'Tab' })).toBe(false);
    editor.setTabIndents(true);
    expect(press(editor, { key: 'Tab', code: 'Tab' })).toBe(true);
    editor.setTabIndents(false);
    expect(press(editor, { key: 'Tab', code: 'Tab' })).toBe(false);
  });

  it('the help text names the shortcut and the shortcut list keeps the Control-key note', () => {
    expect(S.editor.help).toBe(
      'Tab moves to the next control. Press Control+Shift+M or use the button to turn on Tab for indenting.',
    );
    expect(S.editor.helpIndent).toBe(
      'Tab indents text. Press Control+Shift+M or use the button to make Tab move to the next control again.',
    );
    // The note is gone from the explanatory help in both states, and only from there.
    expect(S.editor.help).not.toMatch(/Control key|Mac/u);
    expect(S.editor.helpIndent).not.toMatch(/Control key|Mac/u);
    expect(S.settings.shortcuts.map(([, what]) => what).join('\n')).toMatch(
      /Tab indents text \/ Tab moves focus \(editor; the Control key, also on a Mac\)/u,
    );
  });
});
