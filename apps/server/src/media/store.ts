import {
  constants,
  type FileHandle,
  mkdir,
  open,
  readdir,
  rename,
  stat,
  statfs,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * The media volume (docs/MEDIA_STORAGE.md §3.1, SEC-C05): every path is built **only** from a
 * server-minted UUIDv7 and a lowercase hexadecimal SHA-256, both validated by pattern before any
 * file-system call, so a supplied name, path or type can never choose a location.
 *
 *   incoming/<id>.part                  bytes while they are received
 *   incoming/<id>.out, <id>.r<width>    processed output before it is moved
 *   objects/<hash[0:2]>/<hash>-<id>     the stored copy
 *   objects/<hash[0:2]>/<hash>-<id>.r<width>   its renditions
 *
 * Errors carry an operation name and the system error code, never a path (SEC-C14: operational
 * logs hold no storage paths).
 */

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const WIDTH = /^[1-9][0-9]{0,4}$/u;

export class StorageError extends Error {
  readonly operation: string;
  readonly code: string;

  constructor(operation: string, code: string) {
    super(`Media storage operation failed: ${operation} (${code})`);
    this.name = 'StorageError';
    this.operation = operation;
    this.code = code;
  }
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'UNKNOWN';
}

async function guarded<T>(operation: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw new StorageError(operation, codeOf(error));
  }
}

export function assertId(id: string): void {
  if (!ID.test(id)) throw new StorageError('path', 'INVALID_ID');
}

export function assertHash(hash: string): void {
  if (!HASH.test(hash)) throw new StorageError('path', 'INVALID_HASH');
}

export interface MediaFiles {
  /** `incoming/<id>.part`. */
  part(id: string): string;
  /** `incoming/<id>.out`: the processed original before it is moved. */
  out(id: string): string;
  /** `incoming/<id>.r<width>`. */
  incomingRendition(id: string, width: number): string;
  /** `objects/<hash[0:2]>/<hash>-<id>`. */
  object(id: string, hash: string): string;
  /** `objects/<hash[0:2]>/<hash>-<id>.r<width>`. */
  objectRendition(id: string, hash: string, width: number): string;
}

export function mediaFiles(root: string): MediaFiles {
  const incoming = join(root, 'incoming');
  const objects = join(root, 'objects');
  const object = (id: string, hash: string): string => {
    assertId(id);
    assertHash(hash);
    return join(objects, hash.slice(0, 2), `${hash}-${id}`);
  };
  const width = (value: number): string => {
    const text = String(value);
    if (!WIDTH.test(text)) throw new StorageError('path', 'INVALID_WIDTH');
    return text;
  };
  return {
    part: (id) => {
      assertId(id);
      return join(incoming, `${id}.part`);
    },
    out: (id) => {
      assertId(id);
      return join(incoming, `${id}.out`);
    },
    incomingRendition: (id, w) => {
      assertId(id);
      return join(incoming, `${id}.r${width(w)}`);
    },
    object,
    objectRendition: (id, hash, w) => `${object(id, hash)}.r${width(w)}`,
  };
}

/** Creates the directories of the volume (idempotent). */
export async function prepareVolume(root: string): Promise<void> {
  await guarded('prepare', async () => {
    await mkdir(join(root, 'incoming'), { recursive: true, mode: 0o700 });
    await mkdir(join(root, 'objects'), { recursive: true, mode: 0o700 });
  });
}

/** Flushes a file's data to disk. */
export async function syncFile(path: string): Promise<void> {
  await guarded('fsync', async () => {
    const handle = await open(path, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  });
}

/** Flushes a directory entry (a rename or creation) to disk. */
export async function syncDirectory(path: string): Promise<void> {
  await guarded('fsync-dir', async () => {
    const handle = await open(path, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  });
}

/** Writes a new file (never overwrites) and flushes it. */
export async function writeNew(path: string, bytes: Uint8Array): Promise<void> {
  await guarded('write', async () => {
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  });
  await syncFile(path);
}

/** Atomically moves `from` to `to`, creating the target directory, and flushes both directories. */
export async function moveInto(from: string, to: string): Promise<void> {
  await guarded('move', async () => {
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await rename(from, to);
  });
  await syncDirectory(dirname(to));
}

/** Removes a file; a file that is already gone is success (cleanup is idempotent). */
export async function removeFile(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw new StorageError('unlink', codeOf(error));
  }
}

/** The size of a regular file, or `undefined` when it is absent or not a regular file. */
export async function fileSize(path: string): Promise<number | undefined> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : undefined;
  } catch (error) {
    if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return undefined;
    throw new StorageError('stat', codeOf(error));
  }
}

export type OpenResult =
  | { readonly kind: 'open'; readonly handle: FileHandle }
  | { readonly kind: 'missing' }
  | { readonly kind: 'size_mismatch' };

/**
 * Opens a stored file for serving and checks, on the open descriptor, that it is a regular file
 * of the recorded size (MEDIA_STORAGE.md §8.2: existence and size are checked on every read). The
 * descriptor is the snapshot that is served, so the file cannot change between check and read.
 */
export async function openVerified(path: string, expectedSize: number): Promise<OpenResult> {
  let handle: FileHandle;
  try {
    // The application never creates a symbolic link in the volume, so none is followed.
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = codeOf(error);
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return { kind: 'missing' };
    throw new StorageError('open', code);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      await handle.close();
      return { kind: 'missing' };
    }
    if (info.size !== expectedSize) {
      await handle.close();
      return { kind: 'size_mismatch' };
    }
    return { kind: 'open', handle };
  } catch (error) {
    await handle.close();
    throw new StorageError('stat', codeOf(error));
  }
}

/** Free bytes on the volume available to the unprivileged application. */
export async function freeBytes(root: string): Promise<number> {
  return guarded('statfs', async () => {
    const info = await statfs(root);
    return info.bavail * info.bsize;
  });
}

/** Names of a directory (used by tests and the recovery sweeps). */
export async function listDirectory(path: string): Promise<string[]> {
  return guarded('readdir', () => readdir(path));
}
