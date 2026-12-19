# Contributing

Thanks for your interest. nightcalm is a private-bot suite: the operator
runs all five bots for their own guilds only. Issues and pull requests
are welcome, but features that assume public multi-tenant hosting
(per-guild feature gates, quotas, abuse scoring) are intentionally out
of scope — see [DESIGN.md](DESIGN.md) for the reasoning.

## Development setup

Node.js 22 or later is required. No Discord token is needed to run the
test suite; tests never connect to Discord.

```sh
npm ci
npm run check        # typecheck + boundaries + public scan + style checks + tests
npm run format:check
```

`npm run check` must pass before you open a pull request. CI additionally
runs the public-readiness scan in `--history` mode, the format check,
and `npm audit --audit-level=high`.

## Code style

TypeScript code follows the
[Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)
(a [Japanese translation](https://qiita.com/yamoridon/items/5870f21c7a2cb966894e)
of the August 2025 revision is available for reference; the English
original is authoritative where they differ).
The points that come up most often in this codebase:

- Single quotes for string literals; semicolons; 2-space indentation.
- `import type` / `export type` for type-only imports and exports.
- No mutable exports (`export let`); export `const` values, functions,
  classes, and types.
- Avoid `any`; prefer `unknown` and narrow it. Prefer `interface` over
  type aliases for object shapes where the guide calls for it.
- Naming: `UpperCamelCase` for types/classes/interfaces,
  `lowerCamelCase` for variables, functions, and methods,
  `CONSTANT_CASE` for module-level constants, and no leading/trailing
  underscores to mark privacy (use TypeScript `private`/`#private` as
  the guide prescribes).
- JSDoc on every top-level export. JSDoc documents what users of the
  code need to know; implementation notes use `//` line comments.
  Comments must add information beyond the identifier name and type
  signature — do not paraphrase them, and add `@param` / `@return`
  only when they say something the types do not.
- Never swallow errors with an empty `catch`; throw `Error` objects
  (never strings or other values), and do not use exceptions for
  ordinary control flow.

Where a rule can be checked mechanically, it is enforced by tooling,
all verified as part of `npm run check`:

- [gts](https://github.com/google/gts) (Google's official ESLint +
  Prettier setup) via `npm run lint` (`gts lint`); `npm run fix`
  (`gts fix`) applies automatic fixes. `eslint.config.js` extends the
  shared gts config. The only local overrides are reading that config
  file itself as ESM (this package is `type: module`) and not counting
  `node:test` registrations in `tests/` as floating promises, since
  the test runner awaits them.
- Prettier settings follow gts defaults (80 columns, no bracket
  spacing, omitted arrow parens where possible); `tsconfig.json`
  extends `gts/tsconfig-google.json` and overrides the options that
  conflict with this project's NodeNext ESM setup, without weakening
  `strict` or the stricter local flags.
- `scripts/check-style.mjs` covers what gts does not: the pinned
  Prettier values, banned constructs gts has no rule for (mutable or
  default exports, namespaces, `const enum`, `any`, `{}` types,
  `#private` fields, throwing non-`Error` values, `parseInt`, `for-in`,
  `public` modifiers, `Array<T>` spelling, function expressions), and
  JSDoc on every top-level export.

The rest is checked in review.

### Intentional deviations

The following project conventions take precedence over the style guide
where they conflict. They are deliberate; do not "fix" them in a pull
request.

- **Comment headings and language**: section headings in comments use
  the project's framed format (`------- ○○ -----------` /
  `=========== ○○ ======` for one line, or a block framed by
  `------------------` / `==============`), and comment bodies are
  written in Japanese. Proper nouns, technical terms, code identifiers,
  API names, environment variable names, URLs, JSDoc tags, and keywords
  such as TODO stay in their original form. This applies to JSDoc,
  TODO, and license comments too; behavior-affecting directive comments
  keep their tokens intact inside the frame. This framing deliberately
  overrides the guide's rule against boxing comments in drawn frames.
- **File names**: kebab-case (`commands-backstage.ts`,
  `guild-guard.ts`), not the guide's naming for files.
- **Externally dictated names**: environment variable names
  (`NIGHTCALM_*` and the legacy-prefixed fallbacks), database table
  and column names (including legacy names kept for compatibility,
  such as `trusted_guilds`), Discord command/option names, and names
  coming from external APIs keep their existing form even when they
  differ from the guide's naming rules.

## Rules of the codebase

- **Layer boundaries**: `platform` ← `domains`/`features` ←
  `surfaces` ← `app`. `scripts/check-boundaries.mjs` enforces the
  import direction; CI fails on violations. `src/` may contain only
  `index.ts` at the top level (the entry shim).
- **No personal data**: real guild/user/channel IDs, webhook URLs,
  tokens, hostnames, and IPs must never be committed — in code,
  tests, or docs. Test fixtures use obviously fake IDs.
  `scripts/check-public.mjs` (and its `--history` mode in CI)
  enforces this. The legacy name may appear only in the migration /
  compatibility documents and code paths the scan allowlists.
- **Database compatibility**: migrations `001`–`008` are frozen for
  compatibility with existing databases. Schema changes go in a new
  numbered migration, never by editing an old one. The SQL files under
  `src/platform/database/migrations/` and the embedded copies must stay
  in sync.
- **Safe defaults**: new features must be off or harmless when
  unconfigured, and secrets must come from the environment only.
  Anything that would let a bot act outside the allowlist
  (`NIGHTCALM_ALLOWED_GUILD_IDS` plus the DB allowlist) needs explicit
  justification in the pull request.
- **User-facing text**: Japanese user-facing strings, bot display
  names, and command names are kept stable for parity. Call out any
  intentional change explicitly.

## Commits and pull requests

- Commit messages follow [docs/COMMIT_RULES.md](docs/COMMIT_RULES.md):
  English Conventional Commits, one topic per commit, SSH-signed.
- Add or update tests for behavior changes; keep `npm run check`
  and `npm run format:check` green.
- Describe user-visible changes (command definitions, env vars,
  defaults, log events) explicitly in the pull request, using the
  pull request template.
- Do not include real tokens, webhook URLs, or guild/user IDs in
  issues, pull requests, or logs you paste. Redact them first.
