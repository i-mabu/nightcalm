# Commit Rules

[日本語](COMMIT_RULES.md) | [English](COMMIT_RULES.en.md)

Commit message rules for this repository. They apply to every commit,
including documentation-only commits. The format follows
[Conventional Commits](https://www.conventionalcommits.org/).

Code style is not defined here: [CONTRIBUTING.en.md](../CONTRIBUTING.en.md)
is the canonical reference for coding conventions (including the
Google TypeScript Style Guide compliance check that runs as part of
`npm run check`). This document covers commit messages and signing
only.

## Subject line

- Use the form `<type>: <subject>`, or `<type>(<scope>): <subject>`
  when a scope helps.
- Write the subject in English, in the imperative mood
  (for example "add", "fix", "migrate").
- Start the subject with a lowercase letter, unless it begins with a
  proper name or an identifier that must keep its case
  (for example `fix: WAL failure must abort startup`).
- Do not end the subject with a period.
- Keep the subject to about 50 characters; if it does not fit, the
  commit is probably doing more than one thing (see Granularity).
- Name the observable effect, not the file you touched:
  `fix(invite): hide other users' invite links in stats`, not
  `fix: update invite-handler.ts`.

Scopes are optional. When used, pick the area a reader would search
for — a layer (`platform`, `domains`, `features`, `surfaces`, `app`),
a bot (`general`, `backstage`, `tsuyu`, `read-aloud`), or a subsystem
(`config`, `database`, `access`, `invite`, `deploy`, `docs`).

## Types

Start the subject with one of the following types:

| Type     | Use                                                       |
| -------- | --------------------------------------------------------- |
| feat     | A new feature, or a feature migration                     |
| fix      | A bug fix                                                 |
| docs     | Documentation only                                        |
| test     | Tests or verification only                                |
| refactor | A code change that neither fixes a bug nor adds a feature |
| style    | Formatting and other changes that do not affect behavior  |
| perf     | A performance improvement                                 |
| build    | Build system or external dependencies                     |
| ci       | CI configuration files and scripts                        |
| chore    | Other changes that do not modify src or test files        |
| revert   | Reverting an earlier commit (name it in the body)         |

## Body

- Separate the body from the subject with a blank line.
- A body is required whenever the subject alone does not explain the
  change: behavior changes, configuration or environment-variable
  changes, command-definition changes, database changes, and anything
  an operator must act on. A one-line commit is fine for a typo fix.
- Explain what changed and why: the problem, the reasoning behind the
  decision, and any trade-off accepted. Do not restate the diff.
- State user- or operator-visible effects explicitly (for example a
  command that now refuses DM use, or a setting that now fails
  validation at startup), and note how the change was verified when
  that is not obvious from CI.
- Wrap body lines at about 72 characters.
- Tracking IDs such as phase numbers and DEC numbers belong in the
  subject or the body, not in a footer of their own.

## Breaking changes

- Mark a breaking change with `!` after the type or scope
  (for example `feat(config)!: drop the legacy env fallback`), or add
  a `BREAKING CHANGE:` footer that describes the breakage and what an
  operator must do to migrate.
- Removing or renaming an environment variable, a command or
  subcommand, a persisted identifier (button customId, table name), or
  a default that changes who can use a bot is breaking, even if the
  code change is small.

## Granularity

- One commit, one topic. If the subject needs "and", split it.
- Keep behavior changes in separate commits from documentation-only
  changes and from pure formatting (`style`) changes, so each can be
  reviewed and reverted on its own.
- Tests for a behavior change belong in the same commit as the change,
  not in a follow-up.

## Signing

- Every commit must be GPG-signed. This codifies the existing
  practice; unsigned commits are not accepted.
- Configure git once per machine (`gpg.format` set to `openpgp`, a
  signing key configured, and commit signing enabled), and verify before
  pushing that the new commits carry a signature — for example with
  `git log --show-signature` or by checking that
  `git log --format='%h %G?'` reports `G` for each new commit.
- Do not use a push path that cannot sign (for example a web/API file
  edit) as a substitute for a signed local commit.

## Content rules

- Never put secrets or personal infrastructure details in a commit
  message: no tokens, webhook URLs, real guild/user/channel IDs,
  hostnames, or IP addresses. The same rule as for code and docs
  applies, and `node scripts/check-public.mjs --history` scans past
  commits as well.

## Examples

Good:

```text
fix(read-aloud): apply dictionary entries in a single pass

Chained replacement let a later entry rewrite the output of an
earlier one, so readings depended on entry order. Match the
longest entry once per position instead; existing dictionaries
keep working, but entries that relied on chaining no longer
compose.
```

```text
docs: record the production cutover in the history
```

Bad:

```text
feat: fixed stuff.
```

(The subject is not in the imperative mood, is vague, ends with a
period, and mixes several topics.)
