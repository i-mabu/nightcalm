# Security policy

[English](SECURITY.md) | [日本語](SECURITY.ja.md)

## Reporting a vulnerability

Please report vulnerabilities privately via GitHub's **Private
Vulnerability Reporting** (repository → Security → Report a
vulnerability). Do not open a public issue for security problems, and
never include real bot tokens, webhook URLs, site-integration secrets,
or guild/user IDs in a report — describe the issue with obviously fake
values instead. If a token or webhook URL may already have leaked,
rotate it first and report afterwards.

## Supported versions

Only the latest commit on `main` is supported. There are no maintained
release branches; fixes land on `main`.

## Threat model (summary)

nightcalm is an **invite-only** bot suite: the operator runs all five bots
for their own guilds only. It is not designed for public multi-tenant
hosting.

- **Allowlist by default**: a bot operates only in guilds listed in
  `NIGHTCALM_ALLOWED_GUILD_IDS` (or added by the owner via
  `/owner allow-add`). It leaves every other guild — on join and on a
  60-second scan — and denies its interactions. An empty allowlist
  means the bot leaves **all** guilds and logs an `allowlist_empty`
  warning, so set the allowlist before first start. The blacklist
  takes precedence over DB allowlist additions; guilds in the
  configured allowlist cannot be blacklisted or removed via `/owner`.
- **Guilds are operator-trusted**: inside an allowed guild, all
  features are enabled; there are no per-guild feature gates or
  quotas. Admin commands are gated at runtime by staff-role rank
  (registered staff roles, or the Discord `ManageGuild` /
  `Administrator` permission); command visibility is not restricted.
  `/owner` additionally requires the configured owner user
  ID (`NIGHTCALM_OWNER_USER_ID`, unset means `/owner` is disabled).
  If you invite the bots into a guild you do not control, you are
  trusting that guild's admins with admin features.
- **Secrets come only from the environment**: bot tokens, webhook
  URLs, and the site-integration secret are read from environment
  variables, never from the repository or the database. There are no
  default webhooks. The site-integration secret is sent as a Bearer
  token to the configured site API only. Logs redact
  token/secret/webhook-shaped values by key and by value; command logs
  record IDs and outcomes, not user input text. Startup refuses to run
  when the same token is configured for multiple bots.
- **Privileged intents**: backstage requests Server Members and
  Message Content intents, and the read-aloud bots request Message
  Content. Message content is used for logging, sticky messages,
  auto-read-aloud, and transcription; the backstage message cache is
  in-memory only (bounded size and TTL) and is not persisted.
- **External services are operator-run**: VOICEVOX, whisper.cpp, and
  llama-server endpoints are whatever you configure; the bots send
  message text (synthesis/AI) and voice audio (transcription) to them.
  Point them only at services you trust, preferably on loopback or a
  private network. The same applies to the site API the tsuyu bot
  polls.
- **Data at rest**: a single SQLite file (plus its `-wal`/`-shm`
  sidecars) holds points and ledgers, guild/user settings, read-aloud
  settings and dictionaries, invite links and join records, sticky
  messages, audit logs, and allow/block lists. It is not encrypted at
  rest; protect it like any database file. The read-aloud audio cache
  directory likewise holds synthesized audio on disk until its TTL or
  size cap evicts it.

## Operator checklist

- Keep `.env` / systemd `EnvironmentFile`s out of git and readable
  only by the service user. The sample unit
  (`deploy/nightcalm@.service`) runs with `ProtectSystem=strict` and
  a single writable path; keep the database and audio cache inside it.
- Set `NIGHTCALM_ALLOWED_GUILD_IDS` before first start, and review it
  before every deployment — a typo can make the bots leave a guild
  you operate.
- Rotate a bot token immediately if it may have leaked; Discord
  tokens grant full control of that bot. Rotate webhook URLs and the
  site-integration secret the same way.
- Back up the SQLite file (including a consistent WAL checkpoint)
  before upgrades, and restrict who can read the backups.
- Keep dependencies current: CI fails on `npm audit` findings of high
  severity or above, and Dependabot proposes weekly updates.
