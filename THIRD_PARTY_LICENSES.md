# Third-party licenses

nightcalm itself is MIT-licensed (see [LICENSE](LICENSE)). It depends
on the direct dependencies below; each remains under its own license.
Versions are those resolved in `package-lock.json` at the time of
writing, and license names were verified from each package's metadata
in the lockfile. When dependencies are updated, update this file in
the same change.

## Runtime dependencies

| Package            | Version | License    | Used for                                   |
| ------------------ | ------- | ---------- | ------------------------------------------ |
| discord.js         | 14.28.1 | Apache-2.0 | Discord API / gateway client               |
| @discordjs/voice   | 0.19.2  | Apache-2.0 | Voice connections (read-aloud/transcribe)  |
| @snazzah/davey     | 0.2.1   | MIT        | DAVE voice encryption protocol             |
| better-sqlite3     | 12.11.1 | MIT        | Shared SQLite database                     |
| libsodium-wrappers | 0.8.4   | ISC        | Voice encryption primitives                |
| opusscript         | 0.0.8   | MIT        | Pure-JS Opus codec (exact-pinned)          |
| prism-media        | 1.3.5   | Apache-2.0 | Audio stream plumbing / Opus encode-decode |

## Development dependencies

| Package               | Version | License    | Used for              |
| --------------------- | ------- | ---------- | --------------------- |
| typescript            | 5.9.3   | Apache-2.0 | Compiler / type check |
| prettier              | 3.10.2  | MIT        | Formatting            |
| @types/better-sqlite3 | 9.6.0   | MIT        | Type definitions      |
| @types/node           | 22.20.8 | MIT        | Type definitions      |

Transitive dependencies are listed in `package-lock.json`; their
license texts ship inside `node_modules/<package>/` after `npm ci`.
Apache-2.0 components require preserving their copyright and NOTICE
attributions when redistributing those components themselves; running
nightcalm as-is does not add obligations beyond the licenses above.
