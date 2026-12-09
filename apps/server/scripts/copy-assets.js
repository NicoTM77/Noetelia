#!/usr/bin/env node
// Copies non-TypeScript runtime assets next to the compiled output (`tsc` does not copy them).
// Currently: the bundled password blocklist (src/auth/data -> dist/auth/data, D-036).
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = [['src/auth/data', 'dist/auth/data']];

for (const [from, to] of assets) {
  mkdirSync(join(root, to), { recursive: true });
  cpSync(join(root, from), join(root, to), { recursive: true });
  console.log(`copied ${from} -> ${to}`);
}
