# Public release checklist

[日本語](public-release-checklist.md) | [English](public-release-checklist.en.md)

Reusable checklist for publishing this repository and for cutting a
public release. Work through it in order; do not publish or tag while
any item in the first three sections is unchecked.

Status note (history, not a substitute for re-checking): the
repository was first published on 2026-12-12, with description and
topics set, visibility changed to public, and Secret scanning, Push
protection, Dependabot alerts and security updates, and Private
Vulnerability Reporting enabled. Branch protection and a release/tag
were deliberately deferred at that time. Re-verify the current
GitHub-side state before relying on this note.

Code conventions are defined in [CONTRIBUTING.en.md](../CONTRIBUTING.en.md);
this checklist only verifies that the checks pass.

## 1. Repository contents

- [ ] MIT `LICENSE` present, `license` field set in `package.json`.
      `private: true` is kept deliberately: it only prevents
      accidental `npm publish`; it does not affect repository
      visibility, and nightcalm is run from source, not installed
      from npm.
- [ ] `THIRD_PARTY_LICENSES.en.md` covers the direct dependencies at the
      versions resolved in `package-lock.json`. Re-check after any
      dependency change.
- [ ] `README.md`, `DESIGN.md`, `SECURITY.md`, `CONTRIBUTING.md`,
      and `docs/` describe the current behavior. In particular, no
      stale status claims remain (for example "not yet deployed",
      "not yet published", or outdated test counts presented as
      current), and every relative link resolves.
- [ ] Issue/PR templates present under `.github/`.
- [ ] `.env.example` lists every environment variable with empty or
      placeholder values only. `.gitignore` excludes `.env*`
      (except `.env.example`), `data/`, and SQLite files including
      `-wal` / `-shm`.
- [ ] Safe defaults hold: an empty allowlist leaves all guilds,
      secrets come only from the environment, admin commands are
      gated by staff-role rank (or the manage-guild permission), and
      `/owner` requires the configured owner user ID.

## 2. Automated checks (must all pass locally)

Run from a clean checkout with Node.js 22 or later:

```sh
npm ci
npm run check
npm run format:check
node scripts/check-public.mjs --history
npm audit --audit-level=high
```

- [ ] `npm run check` passes. It covers typecheck, import-boundary
      checks, the public-readiness scan of the working tree, the
      Google TypeScript Style Guide compliance check, and the full
      test suite. If the style-guide check fails, fix the code or
      record a deliberate deviation in `CONTRIBUTING.md` — do not
      publish with the check red or bypassed.
- [ ] `npm run format:check` passes.
- [ ] `node scripts/check-public.mjs --history` passes: no real
      tokens, webhook URLs, snowflake IDs, non-loopback IPs, or
      personal infrastructure names in the working tree or in any
      past commit. Note that the scan is pattern-based; it does not
      replace the manual review in section 3.
- [ ] `npm audit --audit-level=high` reports no high or critical
      vulnerabilities. Medium and below are tracked through
      Dependabot's weekly pull requests.
- [ ] CI (`.github/workflows/ci.yml`) is green on the commit being
      published, with minimal `permissions: contents: read`. CI runs
      the same checks plus the history scan; a green local run with
      a red CI run is not a pass.

## 3. Manual secret and personal-data review

The automated scan cannot catch everything. Before publishing, and
before any release that adds documentation or fixtures:

- [ ] Search the tree and recent history for real guild/user/channel
      IDs, hostnames, IP addresses, file paths from a production
      machine, and unit names from a specific deployment. Test
      fixtures must use obviously fake IDs.
- [ ] Confirm no `.env` file, database file, audio cache, log, or
      snapshot is tracked (`git ls-files` and a logged-out view of
      the repository).
- [ ] Confirm commit messages contain no secrets or personal
      infrastructure details (see
      [COMMIT_RULES.en.md](COMMIT_RULES.en.md)). History rewriting to
      remove a leaked secret is a last resort; rotate the secret
      first.
- [ ] Confirm every commit is GPG-signed
      (`git log --format='%h %G?'` reports `G`).

## 4. GitHub-side settings (verify, do not assume)

1. Settings → General: description and topics are set and still
   accurate (for example: "Private Discord bot suite (5 bots) —
   TypeScript modular monolith, shared SQLite store"; topics
   `discord-bot`, `discord-js`, `typescript`, `sqlite`,
   `text-to-speech`).
2. Settings → General → Danger Zone: visibility is public
   (only when publishing for the first time).
3. Settings → Code security: **Secret scanning**, **Push
   protection**, **Dependabot alerts**, **Dependabot security
   updates**, and **Private Vulnerability Reporting** are enabled
   (`SECURITY.md` points reporters to the latter).
4. Dependabot is configured for npm and GitHub Actions, weekly,
   grouped (`.github/dependabot.yml`), and there are no open
   critical/high alerts.
5. Optional but recommended: branch protection for `main`
   (require CI, require signed commits).

## 5. Release / tag

- [ ] `package.json` version matches the intended tag, and the
      changelog or release notes describe user- and
      operator-visible changes (command definitions, environment
      variables, defaults, behavior changes) explicitly.
- [ ] The tagged commit is the one that passed sections 1–3; do not
      tag first and verify afterwards.
- [ ] The tag-triggered release workflow
      (`.github/workflows/release.yml`) verifies the tag, version,
      and changelog section match before creating the release.

## 6. Post-publish verification

- [ ] Open the repository logged-out: README renders, LICENSE is
      detected as MIT, no `.env` or data files are visible, and
      documentation links work.
- [ ] Confirm the Security tab shows Private Vulnerability Reporting
      and Dependabot alerts with zero open critical/high.
- [ ] Confirm CI runs green on the public repository.
- [ ] Re-run `node scripts/check-public.mjs --history` on a fresh
      public clone.
- [ ] Record the publication/release (date, version, what was
      verified) in [history.md](history.md), and remove any
      now-stale status claims from the docs in the same change.
