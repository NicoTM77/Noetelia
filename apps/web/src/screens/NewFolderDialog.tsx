// New folder (FR-LIB, UN-LIB-01/02): every article has a home folder, so a first folder is the first
// step of an empty library. The dialog says so when it is the first one, and the caller can carry
// on into "New article" with the folder that was just made.
import { useRef, useState, type SyntheticEvent } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import { Modal, ModalBody } from '../components/Modal.tsx';
import { ErrorBanner, Field, useAnnounce } from '../components/ui.tsx';
import { ApiError, newIdempotencyKey, request } from '../lib/api.ts';
import { pathLabel } from '../lib/format.ts';
import { useResetOnChange } from '../lib/hooks.ts';
import { keys } from '../lib/queries.ts';
import { S } from '../lib/strings.ts';
import type { Folder } from '../lib/types.ts';

export function NewFolderDialog({
  open,
  onClose,
  folders,
  defaultParent,
  first,
  continueTo,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  folders: readonly Folder[];
  /** The folder the list is showing, offered as the parent. */
  defaultParent: string | undefined;
  /** No folder exists yet: the dialog explains why one is needed. */
  first: boolean;
  /** What happens next, named on the button ("Create folder and continue"). */
  continueTo: boolean;
  onCreated: (folder: Folder) => void;
}) {
  const client = useQueryClient();
  const announce = useAnnounce();
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [serverError, setServerError] = useState<ApiError | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  // One key per opening: a create retried after a lost answer never makes a second folder.
  const [key, setKey] = useState(newIdempotencyKey);
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setName('');
    setNameError(undefined);
    setServerError(null);
    setKey(newIdempotencyKey());
    setParent(
      defaultParent !== undefined && folders.some((f) => f.id === defaultParent)
        ? defaultParent
        : '',
    );
  });

  const create = useMutation({
    mutationFn: () =>
      request<Folder>('/folders', {
        method: 'POST',
        idempotencyKey: key,
        body: { name: name.trim(), parent_id: parent === '' ? null : parent },
      }),
    onSuccess: ({ data }) => {
      // The list is current at once; the server's counts follow with the refetch.
      client.setQueryData<Folder[]>(keys.folders, (old) => [
        ...(old ?? []).filter((f) => f.id !== data.id),
        data,
      ]);
      void client.invalidateQueries({ queryKey: keys.folders });
      onClose();
      announce(S.newFolder.created(data.name), { toast: true });
      onCreated(data);
    },
    onError: (error) => {
      setServerError(error instanceof ApiError ? error : null);
    },
  });

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    if (name.trim() === '') {
      setNameError(S.newFolder.nameRequired);
      nameField.current?.focus();
      return;
    }
    setNameError(undefined);
    setServerError(null);
    create.mutate();
  };

  const nameProblem = serverError?.items.find((item) => item.path === '/name');
  const serverNameError =
    nameProblem === undefined
      ? undefined
      : nameProblem.code === 'name_taken'
        ? S.newFolder.nameTaken
        : nameProblem.message;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={first ? S.newFolder.firstTitle : S.newFolder.title}
      testId="dlg-new-folder"
    >
      <form onSubmit={submit} noValidate>
        <ModalBody>
          {first && <p>{S.newFolder.firstBody}</p>}
          <Field
            label={S.newFolder.nameLabel}
            hint={S.newFolder.nameHint}
            error={nameError ?? serverNameError}
          >
            {(props) => (
              <input
                {...props}
                ref={nameField}
                value={name}
                maxLength={120}
                required
                data-autofocus
                autoComplete="off"
                onChange={(event) => {
                  setName(event.target.value);
                }}
              />
            )}
          </Field>
          {folders.length > 0 && (
            <Field label={S.newFolder.parentLabel}>
              {(props) => (
                <select
                  {...props}
                  value={parent}
                  onChange={(event) => {
                    setParent(event.target.value);
                  }}
                >
                  <option value="">{S.newFolder.topLevel}</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {pathLabel(folder.path)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          {serverError !== null && nameProblem === undefined && (
            <ErrorBanner error={serverError} what="the new folder" />
          )}
        </ModalBody>
        <div className="dialog__foot">
          <button className="btn" type="button" onClick={onClose}>
            {S.cancel}
          </button>
          <button className="btn btn--primary" type="submit" disabled={create.isPending}>
            {continueTo ? S.newFolder.createAndContinue : S.newFolder.create}
          </button>
        </div>
      </form>
    </Modal>
  );
}
