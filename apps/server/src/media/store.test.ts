import { chmod, mkdtemp, readdir, rm, writeFile, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  copyIdOfFile,
  fileSize,
  mediaFiles,
  moveInto,
  openVerified,
  prepareVolume,
  removeFile,
  StorageError,
  walkVolume,
  writeNew,
} from './store.ts';

/** Path construction and file operations of the media volume (SEC-C05: no path traversal). */

const ID = '0193a5c4-7e40-7a00-8000-000000000001';
const HASH = 'ab'.repeat(32);
let root: string;
const files = () => mediaFiles(root);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'noetelia-store-'));
  await prepareVolume(root);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('paths', () => {
  it('are built only from the minted ID and the lowercase hexadecimal hash', () => {
    expect(files().part(ID)).toBe(join(root, 'incoming', `${ID}.part`));
    expect(files().out(ID)).toBe(join(root, 'incoming', `${ID}.out`));
    expect(files().incomingRendition(ID, 320)).toBe(join(root, 'incoming', `${ID}.r320`));
    expect(files().object(ID, HASH)).toBe(join(root, 'objects', 'ab', `${HASH}-${ID}`));
    expect(files().objectRendition(ID, HASH, 640)).toBe(
      join(root, 'objects', 'ab', `${HASH}-${ID}.r640`),
    );
  });

  const hostileIds = [
    '../../etc/passwd',
    `${ID}/../../x`,
    `..%2f..%2fetc%2fpasswd`,
    `${ID}\u0000.part`,
    ID.toUpperCase(),
    ID.replace('-7a00-', '-4a00-'),
    '',
    '/etc/passwd',
    `${ID} `,
    'incoming/../objects',
  ];

  it.each(hostileIds)('refuse the ID %j before any file-system call', (id) => {
    expect(() => files().part(id)).toThrow(StorageError);
    expect(() => files().out(id)).toThrow(StorageError);
    expect(() => files().incomingRendition(id, 320)).toThrow(StorageError);
    expect(() => files().object(id, HASH)).toThrow(StorageError);
    expect(() => files().objectRendition(id, HASH, 320)).toThrow(StorageError);
  });

  const hostileHashes = [
    '../'.repeat(22),
    HASH.toUpperCase(),
    HASH.slice(1),
    `${HASH}0`,
    'g'.repeat(64),
    '',
  ];

  it.each(hostileHashes)('refuse the hash %j', (hash) => {
    expect(() => files().object(ID, hash)).toThrow(StorageError);
    expect(() => files().objectRendition(ID, hash, 320)).toThrow(StorageError);
  });

  it.each([0, -1, 1.5, 100_000, Number.NaN])('refuse the rendition width %s', (width) => {
    expect(() => files().incomingRendition(ID, width)).toThrow(StorageError);
    expect(() => files().objectRendition(ID, HASH, width)).toThrow(StorageError);
  });
});

describe('operations', () => {
  it('write once, move atomically into the object directory and remove idempotently', async () => {
    const source = files().part(ID);
    await writeNew(source, Buffer.from('bytes'));
    await expect(writeNew(source, Buffer.from('again'))).rejects.toThrow(StorageError);
    const target = files().object(ID, HASH);
    await moveInto(source, target);
    expect(await fileSize(source)).toBeUndefined();
    expect(await fileSize(target)).toBe(5);
    await removeFile(target);
    await removeFile(target);
    expect(await fileSize(target)).toBeUndefined();
  });

  it('verifies existence and size on the open descriptor', async () => {
    const target = files().object(ID, HASH);
    await writeNew(files().part(ID), Buffer.from('12345'));
    await moveInto(files().part(ID), target);
    const ok = await openVerified(target, 5);
    expect(ok.kind).toBe('open');
    if (ok.kind === 'open') await ok.handle.close();
    expect((await openVerified(target, 6)).kind).toBe('size_mismatch');
    await removeFile(target);
    expect((await openVerified(target, 5)).kind).toBe('missing');
  });

  it('does not follow a directory or a symlink out of the volume as a regular file', async () => {
    const dir = files().object(ID, 'cd'.repeat(32));
    await mkdir(dir, { recursive: true });
    expect((await openVerified(dir, 0)).kind).toBe('missing');
    expect(await fileSize(dir)).toBeUndefined();
    const outside = join(root, '..', 'outside-target');
    await writeFile(outside, 'secret');
    const link = files().object(ID, 'ef'.repeat(32));
    await mkdir(join(root, 'objects', 'ef'), { recursive: true });
    await symlink(outside, link);
    // The application never creates a symlink, so a tampered volume cannot redirect a read.
    expect((await openVerified(link, 6)).kind).toBe('missing');
    await rm(outside, { force: true });
  });

  it('reports errors with an operation and a code, never a path', async () => {
    const error = await writeNew(join(root, 'incoming', 'missing-dir', 'x'), Buffer.from('x')).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(StorageError);
    const message = (error as StorageError).message;
    expect(message).toBe('Media storage operation failed: write (ENOENT)');
    expect(message).not.toContain(root);
  });

  it('creates the volume directories once', async () => {
    await prepareVolume(root);
    expect((await readdir(root)).sort()).toEqual(['incoming', 'objects']);
  });
});

describe('the files the orphan sweep may consider', () => {
  it('names the copy of a file only when the name follows the pattern of the volume', () => {
    expect(copyIdOfFile('incoming', `${ID}.part`)).toBe(ID);
    expect(copyIdOfFile('incoming', `${ID}.out`)).toBe(ID);
    expect(copyIdOfFile('incoming', `${ID}.r320`)).toBe(ID);
    expect(copyIdOfFile('ab', `${HASH}-${ID}`)).toBe(ID);
    expect(copyIdOfFile('ab', `${HASH}-${ID}.r2560`)).toBe(ID);
    for (const [directory, name] of [
      ['incoming', `${ID}.part.bak`],
      ['incoming', `${ID}.r0`],
      ['incoming', `${ID}.r123456`],
      ['incoming', `${ID}.R320`],
      ['incoming', `${ID.toUpperCase()}.part`],
      ['incoming', `x${ID}.part`],
      ['incoming', `${ID}.part\n`],
      ['incoming', 'README'],
      ['incoming', `${HASH}-${ID}`],
      ['ab', `${ID}.part`],
      ['ab', `${HASH}-${ID}.part`],
      ['ab', `${HASH}-${ID}.r320.bak`],
      ['cd', `${HASH}-${ID}`],
      ['ab', `${HASH.toUpperCase()}-${ID}`],
      ['ab', `${HASH.slice(1)}-${ID}`],
      ['ab', `${HASH}-${ID.replace('-7a00-', '-4a00-')}`],
    ] as const) {
      expect(copyIdOfFile(directory, name), `${directory}/${name}`).toBeUndefined();
    }
  });

  it('walks only regular files that match, with their copy, size and age', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'noetelia-walk-'));
    try {
      await prepareVolume(dir);
      const other = '0193a5c4-7e40-7a00-8000-000000000002';
      await writeFile(join(dir, 'incoming', `${ID}.part`), '12345');
      await mkdir(join(dir, 'objects', 'ab'), { recursive: true });
      await writeFile(join(dir, 'objects', 'ab', `${HASH}-${other}`), '123');
      await writeFile(join(dir, 'objects', 'ab', 'README'), 'foreign');
      await writeFile(join(dir, 'incoming', 'notes.txt'), 'foreign');
      await mkdir(join(dir, 'incoming', `${other}.out`));
      await symlink('/etc/hostname', join(dir, 'incoming', `${other}.r320`));
      await mkdir(join(dir, 'objects', 'not-a-prefix'));
      await writeFile(join(dir, 'objects', 'not-a-prefix', `${HASH}-${ID}`), 'x');

      const found = [];
      for await (const file of walkVolume(dir)) found.push(file);
      expect(
        found.map((file) => [file.path.slice(dir.length + 1), file.id, file.size]).sort(),
      ).toEqual([
        [`incoming/${ID}.part`, ID, 5],
        [`objects/ab/${HASH}-${other}`, other, 3],
      ]);
      expect(found.every((file) => Math.abs(file.modifiedMs - Date.now()) < 60_000)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('yields nothing for a volume that has no directories yet', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'noetelia-walk-'));
    try {
      const found = [];
      for await (const file of walkVolume(dir)) found.push(file);
      expect(found).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  // A directory cannot be made unreadable for root, so this one needs an unprivileged user.
  it.skipIf(process.getuid?.() === 0)(
    'reports an unreadable directory to onError and walks on; without onError it throws',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'noetelia-walk-'));
      const sealed = join(dir, 'objects', 'ab');
      try {
        await mkdir(join(dir, 'incoming'), { recursive: true });
        await mkdir(join(dir, 'objects', 'cd'), { recursive: true });
        await mkdir(sealed, { recursive: true });
        const other = '0193a5c4-7e40-7a00-8000-000000000002';
        await writeFile(join(dir, 'incoming', `${ID}.part`), 'bytes');
        await writeFile(join(dir, 'objects', 'cd', `${'cd'.repeat(32)}-${other}`), 'bytes');
        await chmod(sealed, 0o000);

        const found: string[] = [];
        await expect(
          (async () => {
            for await (const file of walkVolume(dir)) found.push(file.id);
          })(),
        ).rejects.toMatchObject({ name: 'StorageError', operation: 'readdir', code: 'EACCES' });

        found.length = 0;
        const errors: StorageError[] = [];
        for await (const file of walkVolume(dir, (error) => errors.push(error))) {
          found.push(file.id);
        }
        expect(found.sort()).toEqual([ID, other].sort());
        expect(errors.map((error) => [error.operation, error.code])).toEqual([
          ['readdir', 'EACCES'],
        ]);
      } finally {
        await chmod(sealed, 0o700);
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
