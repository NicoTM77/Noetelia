# Offline password blocklist

`password-blocklist.txt` is the bundled list of common and breached passwords that every new
password is checked against (D-036; FR-AUTH-006; `docs/SECURITY.md` §2.1, SEC-P1 disposition in
§2.2). The application reads it from disk and never fetches or queries a list at run time.

## Source and licence

Derived from [SecLists](https://github.com/danielmiessler/SecLists), **MIT licence**, Copyright (c)
2018 Daniel Miessler (`SecLists-LICENSE.txt` in this directory is the unmodified licence text).
MIT satisfies the dependency licence policy D-007; no attribution beyond this notice is required
for the derived list, which is included here deliberately.

Pinned input: SecLists commit `d768eca266c5332ba677e03db1a7f4b41e4e1eb4` (2026-12-08), directory
`Passwords/Common-Credentials/`:

| File                                         | SHA-256                                                            |
| -------------------------------------------- | ------------------------------------------------------------------ |
| `Pwdb_top-1000000.txt`                       | `e9a88f67aafe65496682dc374559ee714e978bee50314767494c3e37a18c9fc8` |
| `xato-net-10-million-passwords-1000000.txt`  | `424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51` |
| `100k-most-used-passwords-NCSC.txt`          | `c2e5696882c603b76bb67a47ee970897e5a76fc4c3f5547abe3d0ca340c576e0` |

## What the generated file contains

Every distinct entry of the inputs that is at least 15 characters long (the minimum password
length; shorter entries are already rejected by the length rule), lower-cased, one per line, sorted,
plus a few Noetelia-specific strings. Matching is case-insensitive and ignores surrounding
whitespace (`src/auth/policy.ts`). The file is generated, never edited by hand.

## Regenerating

```sh
# download the three files above from the pinned commit into an empty directory, verify the
# checksums, then:
pnpm --filter @noetelia/server blocklist:generate -- <output.txt> <Pwdb…> <xato…> <100k…>
```

The commit checked in was reproduced byte for byte from these inputs
(SHA-256 `4e4143f1c436dc0b2b25c50387e6f510a97d9ea12cc8c836946a46217df5bda0`). Updating the list is
an ordinary reviewed change: pin the new SecLists commit and checksums here.
