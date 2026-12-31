# nightcalm

[English](README.en.md) | [日本語](README.md)

nightcalm is an invite-only Discord bot suite made of five bots.
It runs on TypeScript / Node.js 22 or later, and all five bots share a
single SQLite database. There is one codebase (a modular monolith),
with one process per bot.

The internal architecture was redesigned while preserving features,
commands, user-facing text, and database compatibility. See
[DESIGN.md](DESIGN.md) for design decisions,
[docs/migration-from-p1228.md](docs/migration-from-p1228.md) for
migration from the previous version, and
[docs/history.md](docs/history.md) for the background.

> **nightcalm is invite-only.** It operates only in guilds on the
> allowlist (`NIGHTCALM_ALLOWED_GUILD_IDS` plus entries added to the DB
> via `/owner allow-add`). All bots leave every other guild and deny its
> interactions. In allowed guilds every feature is enabled; there are no
> feature gates or daily quotas. Before first start, set the IDs of all
> guilds the bots have joined in the allowlist (if it is empty, the
> safe-side default is to leave all guilds).

## Bots

| Bot ID         | Display name | Role                                                                                              | Commands |
| -------------- | ------------ | ------------------------------------------------------------------------------------------------- | -------- |
| `general`      | 星燈         | General bot: points, games, shop, tickets, recruitments, AI replies (currently on hold), invite tracking, role panels, `/owner` | 19       |
| `backstage`    | 影縫         | Admin / backstage bot: join/leave notices, auto-roles, various logs, sticky messages, auto VC creation, etc. | 11       |
| `tsuyu`        | 月結         | Site-integration notification bot: polls the site API and posts updates as embeds                  | None     |
| `read_aloud_a` | 言ノ葉       | Read-aloud bot (A): text-to-speech via a VOICEVOX-compatible API and transcription via a whisper-compatible API | 8        |
| `read_aloud_b` | 紡言         | Read-aloud bot (B): a second instance with the same features as 言ノ葉                              | 8        |

There are 38 command definitions in total (星燈 19 + 影縫 11 +
read-aloud 8; the 8 read-aloud commands are registered on both 言ノ葉
and 紡言, so registrations total 46).

- 星燈 (19): `/ping`, `/role-panel`, `/omikuji`, `/points`, `/lottery`,
  `/shop`, `/buy`, `/ticket`, `/tsukigakure`, `/game`, `/today`,
  `/random`, `/profile`, `/ranking`, `/ai`, `/invite`, `/recruit`,
  `/staff-roles`, `/owner`
- 影縫 (11): `/welcome`, `/goodbye`, `/autorole`, `/blacklist`, `/logs`,
  `/sticky`, `/game-config`, `/vc-auto`, `/game-points`, `/game-logs`,
  `/game-stats`
- 言ノ葉 / 紡言 (8 each): `/join`, `/leave`, `/say`, `/config`,
  `/guild-config`, `/dictionary`, `/speakers`, `/transcribe`

`/recruit` takes a recruitment template (title, date/time, details,
capacity, notes) via a form and posts a recruitment message with
join / leave / close buttons. Capacity is the number of people who can
join via the button (1-50; the organizer is not counted automatically);
once full, the join button is disabled, and pressing it beyond capacity
returns an error visible only to that user. Leaving frees a slot so
others can join again; closing and reopening can only be done by the
organizer (or holders of 夜衛-or-above roles / server admin permission).
Recruitments and participants are stored in the DB, so buttons keep
working after a bot restart.

Bot display names, "watching" status text, and Japanese user-facing
strings are in principle unchanged from before.

## Quick start

### Prerequisites

- Node.js 22 or later
- One Discord application per bot, five in total (create them in the
  [Discord Developer Portal](https://discord.com/developers/applications))
- Optional external services (transcription is disabled when unset;
  read-aloud and `/ai` error at runtime if no service is running at the
  default endpoint):
  - Read-aloud: VOICEVOX ENGINE-compatible API
  - Transcription: whisper.cpp server-compatible API
  - `/ai`: llama-server OpenAI-compatible API

The Opus codec is a pure-JS implementation (opusscript), so no native
build is needed. The only native dependency is better-sqlite3, which
normally fetches a prebuild. On environments without a prebuild, source
builds need python3 / make / g++.

Privileged intents must be enabled for these bots:

| Bot                              | Required privileged intents                   |
| -------------------------------- | --------------------------------------------- |
| 影縫 (backstage)                 | Server Members Intent, Message Content Intent |
| 言ノ葉 / 紡言 (read_aloud_a / b) | Message Content Intent                        |
| 星燈 (general) / 月結 (tsuyu)    | None                                          |

When inviting, use the `bot` and `applications.commands` scopes and
grant the permissions the features you use need (send messages, embeds,
manage roles, manage channels, connect/speak in VC, etc.).

### Starting

```sh
npm ci
cp .env.example .env   # fill in tokens and allowed guild IDs (never commit .env)
npm run build
node --env-file=.env dist/src/index.js            # all bots
node --env-file=.env dist/src/index.js general    # 星燈 only
```

The startup argument is one of `general` / `backstage` / `tsuyu` /
`read_aloud_a` / `read_aloud_b`, or omitted / `all` for all bots.
`npm start` also reads `.env` and starts all bots.

Startup behavior:

- A bot with no token configured emits a structured log
  (`bot_skipped_missing_token`) and is excluded from startup. If no bot
  can start, the process exits normally (exit code 0).
- If the same token is configured for multiple bots, the startup
  argument is invalid, or config validation fails, nothing starts and
  the exit code is 1.
- If one bot fails to start, the others still start. Exit code 1 only
  when all fail.

## Configuration (environment variables)

The template is [.env.example](.env.example), which also documents each
variable's purpose, whether it is required, and its default.

The canonical names are `NIGHTCALM_*`. The old `P1228_*` names are not
read. There are two exceptions:

- The old name `NIGHTCALM_TRUSTED_GUILD_IDS` is still read as an alias
  for `NIGHTCALM_ALLOWED_GUILD_IDS`.
- `VOICEVOX_BASE_URL`, `LLAMA_BASE_URL`, `YANAGI_API_BASE_URL`,
  `YANAGI_INTEGRATION_SECRET`, and `YANAGI_HEARTBEAT_SECRET` have no prefix.

Values are validated at startup. URLs must be http / https and cannot
contain userinfo (`user:password@`) or fragments. Discord IDs are 17-20
digit numbers, and numeric values have caps (audio cache 1048576 MB,
TTL 8760 hours, polling interval 86400 seconds). An invalid value fails
startup, naming the environment variable that was actually read.

### Bot tokens

| Name                           | Default           | Meaning                  |
| ------------------------------ | ----------------- | ------------------------ |
| `NIGHTCALM_GENERAL_TOKEN`      | Unset (not started) | 星燈 bot token         |
| `NIGHTCALM_BACKSTAGE_TOKEN`    | Unset (not started) | 影縫 bot token         |
| `NIGHTCALM_TSUYU_TOKEN`        | Unset (not started) | 月結 bot token         |
| `NIGHTCALM_READ_ALOUD_A_TOKEN` | Unset (not started) | 言ノ葉 bot token       |
| `NIGHTCALM_READ_ALOUD_B_TOKEN` | Unset (not started) | 紡言 bot token         |

### Access control / operations

| Name                          | Default                 | Meaning |
| ----------------------------- | ----------------------- | ------- |
| `NIGHTCALM_ALLOWED_GUILD_IDS` | Empty                   | **Required.** Comma-separated list of guild IDs allowed to operate. Cannot be removed via `/owner` and cannot be blacklisted. If combined with the DB allowlist it is empty, bots leave all guilds (`allowlist_empty` warning at startup) |
| `NIGHTCALM_OWNER_USER_ID`     | Unset (`/owner` disabled) | Bot owner's user ID. Enables `/owner` |
| `NIGHTCALM_OPS_WEBHOOK_URL`   | Unset (no notifications) | Webhook URL for operator reports (leaving unapproved / blacklisted guilds) |
| `NIGHTCALM_ALERT_WEBHOOK_URL` | Unset                   | Reserved for future alert notifications. Currently only read and validated; nothing sends to it |
| `NIGHTCALM_LOG_LEVEL`         | `info`                  | Minimum log level (`debug` / `info` / `warn` / `error`). Use `debug` when investigating |

### Storage

| Name                              | Default                  | Meaning                                    |
| --------------------------------- | ------------------------ | ------------------------------------------ |
| `NIGHTCALM_DB_PATH`               | `data/nightcalm.sqlite3` | Path of the shared SQLite database         |
| `NIGHTCALM_AUDIO_CACHE_DIR`       | `data/audio-cache`       | Read-aloud audio cache directory           |
| `NIGHTCALM_AUDIO_CACHE_MAX_MB`    | `512`                    | Audio cache cap (MB, max 1048576)          |
| `NIGHTCALM_AUDIO_CACHE_TTL_HOURS` | `24`                     | Audio cache retention (hours, max 8760)    |

### External services / site integration

| Name                                | Default                    | Meaning                                       |
| ----------------------------------- | -------------------------- | --------------------------------------------- |
| `VOICEVOX_BASE_URL`                 | `http://127.0.0.1:50021`   | VOICEVOX ENGINE-compatible API (speech synthesis) |
| `LLAMA_BASE_URL`                    | `http://127.0.0.1:8080`    | llama-server OpenAI-compatible API (`/ai`)    |
| `NIGHTCALM_STT_BASE_URL`            | Unset (transcription off)  | whisper.cpp server-compatible API (transcription) |
| `NIGHTCALM_STT_LANGUAGE`            | `ja`                       | Transcription language (language code or `auto`) |
| `YANAGI_API_BASE_URL`               | Unset (site integration off) | Site API base URL                           |
| `YANAGI_INTEGRATION_SECRET`         | Unset (site integration off) | Site API integration secret                 |
| `YANAGI_HEARTBEAT_SECRET`           | Unset (heartbeat off)      | Heartbeat-only secret (different value from integration) |
| `NIGHTCALM_TSUYU_NOTIFY_CHANNEL_ID` | Unset (notify poller off)  | 月結 notification channel ID                  |
| `NIGHTCALM_TSUYU_POLL_SECONDS`      | `60`                       | 月結 / 星燈 polling interval (seconds, max 86400) |

月結's notification poller is enabled only when all three of
`YANAGI_API_BASE_URL`, `YANAGI_INTEGRATION_SECRET`, and
`NIGHTCALM_TSUYU_NOTIFY_CHANNEL_ID` are set. Notification kinds are
`application` and `contact`; `contact` only notifies inquiries without a
Discord ID (no login). Inquiries with a Discord ID are imported by 星燈
as regular tickets (enabled by the two of `YANAGI_API_BASE_URL` and
`YANAGI_INTEGRATION_SECRET`; past items are not imported on first run).
All five bots send a heartbeat every 60 seconds while connected to
Discord, if `YANAGI_API_BASE_URL` and `YANAGI_HEARTBEAT_SECRET` are set.

## Operations

### Access control

- All bots leave unapproved guilds on join (GuildCreate) and on a
  60-second scan, and deny interactions with "このBotは非公開です"
  (this bot is private).
- The blacklist takes precedence over DB allowlist additions. Configured
  allowed guilds cannot be blacklisted at all.
- Only `/owner` can be run by the owner regardless of allowlist status
  (but in a blacklisted guild the bots leave without responding).

### Administration / debugging

- Whether admin commands can run is decided by staff role assignment.
  Registering the 月主・近侍・月司・宵守・夜司・夜衛 roles via 星燈's
  `/staff-roles set` splits permissions by role (for example, settings
  changes only for 近侍・月主, day-to-day handling for 夜衛 and above).
  Until registered, the conventional server-manage permission
  (ManageGuild) / administrator check applies. ManageGuild /
  administrator holders can do everything even after registration. No
  command visibility restrictions are set (so role holders can see them).
  In between: point adjustments are 宵守・月司 and above, tsukigakure
  room/VC creation is 夜司 and above, `/invite recent` is 夜衛 and above
  while `/invite panel` is 近侍・月主. Read-aloud and transcription are
  open to all members (server-wide settings/dictionary changes are
  近侍・月主 only), and a ticket can be closed by its opener or 夜衛 and
  above. `/owner` is for the owner only.
- `/owner` has six subcommands: `status` / `allow-add` / `allow-remove`
  / `blacklist-add` / `blacklist-remove` / `guilds`. Destructive
  operations (`blacklist-add` / `allow-remove`) go through a confirmation
  button showing the target guild name.
- `/owner status` shows uptime, Gateway ping, DB state, guild count,
  whether the operator-report webhook is configured, and log level;
  `/owner guilds` lists allowed, blacklisted, and joined guilds.
  `/ping` also shows ping and uptime.

### Logs

All logs are structured JSON Lines (one JSON per line). Command
executions are also recorded as structured `event="command_executed"`
events.

```json
{"timestamp":"2026-12-12T04:30:00.000Z","level":"INFO","service":"general","event":"command_executed","command":"owner","subcommand":"guilds","route":"slash","result":"ok","guild_id":"...","channel_id":"...","user_id":"...","interaction_id":"...","duration_ms":12}
{"timestamp":"2026-12-12T04:30:01.000Z","level":"WARN","service":"backstage","event":"health_check_failed","bot_id":"backstage","consecutive_failures":1,"error":{"name":"Error","message":"..."}}
```

| Field       | Meaning |
| ----------- | ------- |
| `timestamp` | ISO 8601 (UTC) |
| `level`     | `DEBUG` / `INFO` / `WARN` / `ERROR` |
| `service`   | Bot identifier (`general` / `backstage` / `tsuyu` / `read_aloud_a` / `read_aloud_b`; `nightcalm` before startup) |
| `event`     | snake_case event name |
| Others      | Event-specific fields (`guild_id` / `user_id` / `duration_ms`, etc.) |

- DEBUG/INFO go to stdout, WARN/ERROR to stderr (journald captures both).
- The minimum level is controlled by `NIGHTCALM_LOG_LEVEL` (default `info`).
- State-changing admin / owner operations are recorded as
  `event="admin_action"` with actor, target, and result (free-text input
  such as reasons is not recorded).
- Secrets are redacted by both key name and value (tokens, webhook URLs,
  Bearer tokens, `token=` in URL queries, etc.). User input text
  (option values, message bodies) is not recorded.
- Ongoing failures (DB health, site notification poller, leave failures)
  WARN only the first time, then DEBUG, with one INFO on recovery.

Investigation examples (systemd + jq):

```sh
# Errors only
journalctl -u 'nightcalm@*' -o cat | jq -c 'select(.level=="ERROR")'
# Command executions in a specific guild
journalctl -u nightcalm@general -o cat | jq -c 'select(.event=="command_executed" and .guild_id=="<ID>")'
# Admin action audit
journalctl -u 'nightcalm@*' -o cat | jq -c 'select(.event=="admin_action")'
```

### Graceful shutdown

On SIGINT / SIGTERM, timers (health checks, presence, the periodic
unapproved-guild scan, the site notification poller) stop, read-aloud
bots leave voice channels, Discord clients are destroyed, and the
database is closed before exiting. Each bot's stop has a 10-second
timeout; a second signal during shutdown exits immediately (exit code 1).

### Deployment (systemd)

A template unit for one process per bot,
[deploy/nightcalm@.service](deploy/nightcalm@.service), is provided.

- Install location: `/opt/nightcalm` (including built `dist/`)
- Run user: a dedicated system user `nightcalm` (never run as root).
  Create it beforehand (for example
  `useradd --system --home-dir /var/lib/nightcalm --shell /usr/sbin/nologin nightcalm`).
  If an existing DB is root-owned, transfer ownership while stopped with
  `chown -R nightcalm:nightcalm /var/lib/nightcalm`
- Environment files: `/etc/nightcalm/common.env` (shared settings) and
  `/etc/nightcalm/<bot>.env` (that bot's token). Make them readable by
  the `nightcalm` user
- Writable path: `/var/lib/nightcalm` (`StateDirectory`). It is also the
  working directory, so the default relative paths
  (`data/nightcalm.sqlite3`, `data/audio-cache`) work as-is. If you point
  environment variables elsewhere, make those locations writable too
- Stop grace: `TimeoutStopSec=30` (waits for graceful shutdown on SIGTERM)

```sh
systemctl enable --now nightcalm@general
systemctl enable --now nightcalm@backstage
systemctl enable --now nightcalm@tsuyu
systemctl enable --now nightcalm@read_aloud_a
systemctl enable --now nightcalm@read_aloud_b
```

For migration from an existing database, see
[docs/migration-from-p1228.md](docs/migration-from-p1228.md).

## Development

`src/` is split into the layers below. Dependency direction is checked
mechanically by `scripts/check-boundaries.mjs`.

```text
src/
  index.ts        entry shim (real code in app/main.ts)
  app/            composition root
    main.ts         data-driven BOT_STARTERS registry, signal handling
    runtime.ts      BotRuntime / BotHandle (shared graceful shutdown)
    bots/           per-bot startup (general / backstage / tsuyu / read-aloud)
  surfaces/       Discord-facing layer
    general/        星燈 commands and events
    backstage/      影縫 admin commands and event automation
    notify/         月結 site notifications
    read-aloud/     read-aloud and transcription
    shared/         shared surface code (command definitions, state, reply helpers, etc.)
  domains/        Discord-independent domain logic
    access/         access control (guild allowlist, leave watcher, operator reports, owner)
    economy/        points / game logic
    invite/         invite tracking logic
  features/
    presence/       presence display
  platform/       foundation
    config.ts       environment variable loading and validation
    logger.ts       structured logging
    events.ts       typed event map (NightcalmEventMap)
    health.ts       health checks
    database/       SQLite connection, migrations, accessors and Stores for all tables
```

- Database migrations are `001`-`009` in
  `src/platform/database/migrations/` and are compatible with existing
  DBs (`009` only adds two recruitment tables; no conversion needed).
  Schema and table names keep their legacy form for compatibility.
- TypeScript enables `strict` plus `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitOverride`,
  `noFallthroughCasesInSwitch`, `noUncheckedSideEffectImports`,
  `forceConsistentCasingInFileNames`, and `verbatimModuleSyntax`.
- Code style follows the Google TypeScript Style Guide (see
  [CONTRIBUTING.en.md](CONTRIBUTING.en.md) for details including intentional
  deviations).

| Command                                   | What it does |
| ----------------------------------------- | ------------ |
| `npm run build`                           | Compile TypeScript to `dist/` |
| `npm run typecheck`                       | Type-check only (no output) |
| `npm test`                                | Build and run tests |
| `npm run check:boundaries`                | Check import boundaries between layers (`scripts/check-boundaries.mjs`) |
| `npm run check:public`                    | Public-release scan (personal infrastructure info / secrets, `scripts/check-public.mjs`) |
| `npm run lint` / `npm run fix`            | Check / auto-fix with gts (official ESLint + Prettier setup) |
| `npm run check:style`                     | Mechanical checks gts cannot cover (`scripts/check-style.mjs`) |
| `npm run check`                           | Type-check + lint + boundaries + public scan (incl. history) + style + format check + tests |
| `npm run format` / `npm run format:check` | Format with Prettier / check formatting |

CI (`.github/workflows/ci.yml`) runs `npm run check` plus
`npm audit --audit-level=high`. The Release workflow also passes
`npm run check` at tag time before creating a Release.

Commits must be English Conventional Commits + GPG-signed. See
[docs/COMMIT_RULES.en.md](docs/COMMIT_RULES.en.md) and
[CONTRIBUTING.en.md](CONTRIBUTING.en.md) for details.

## License

[MIT License](LICENSE). For direct dependency licenses, see
[THIRD_PARTY_LICENSES.en.md](THIRD_PARTY_LICENSES.en.md).
`private: true` in `package.json` only prevents accidental npm
publishing and is unrelated to repository visibility (nightcalm runs
from source).

For vulnerability reports see [SECURITY.en.md](SECURITY.en.md); for
contributing see [CONTRIBUTING.en.md](CONTRIBUTING.en.md).
