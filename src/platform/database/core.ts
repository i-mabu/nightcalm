import type {DbContext} from './context.js';
import type {
  AudioEngineSettingsRow,
  BotRow,
  GuildRow,
  GuildSettingsRow,
  UserRow,
  UserSettingsRow,
} from './rows.js';

/**
 * ------------------
 * Bot 登録の追加・更新
 * ------------------
 * bots へ bot_id 主キーで登録し、既存行は表示名と application_id だけを上書きする。
 * applicationId 省略時は空文字列で上書きするため、既存値を残したい呼び出しでは明示する。
 * enabled と bot_user_id には触れない。
 */
export function upsertBot(
  ctx: DbContext,
  bot: {botId: string; displayName: string; applicationId?: string},
): void {
  ctx
    .prepare(
      `INSERT INTO bots(bot_id, display_name, application_id) VALUES(?, ?, ?)
       ON CONFLICT(bot_id) DO UPDATE SET display_name = excluded.display_name,
         application_id = excluded.application_id`,
    )
    .run(bot.botId, bot.displayName, bot.applicationId ?? '');
}

/**
 * ------------------
 * Bot 登録の参照
 * ------------------
 * bot_id で bots を1行引き、未登録なら null を返す。
 */
export function getBot(ctx: DbContext, botId: string): BotRow | null {
  return (
    (ctx.prepare('SELECT * FROM bots WHERE bot_id = ?').get(botId) as
      BotRow | undefined) ?? null
  );
}

/**
 * ------------------
 * Bot 登録の一覧
 * ------------------
 * bots の全行を bot_id 昇順で返し、無効化された Bot も含む。
 */
export function listBots(ctx: DbContext): BotRow[] {
  return ctx.prepare('SELECT * FROM bots ORDER BY bot_id').all() as BotRow[];
}

/**
 * ------------------
 * Bot 有効状態の切り替え
 * ------------------
 * enabled 列へ1または0を書く。対象行が無くても例外にはならず、何も起きない。
 */
export function setBotEnabled(
  ctx: DbContext,
  botId: string,
  enabled: boolean,
): void {
  ctx
    .prepare('UPDATE bots SET enabled = ? WHERE bot_id = ?')
    .run(enabled ? 1 : 0, botId);
}

/**
 * ------------------
 * サーバー登録の追加・更新
 * ------------------
 * guilds へ guild_id 主キーで登録し、既存行は name だけを上書きして created_at を保つ。
 */
export function upsertGuild(
  ctx: DbContext,
  guild: {guildId: string; name: string},
): void {
  ctx
    .prepare(
      `INSERT INTO guilds(guild_id, name, created_at) VALUES(?, ?, ?)
       ON CONFLICT(guild_id) DO UPDATE SET name = excluded.name`,
    )
    .run(guild.guildId, guild.name, ctx.now());
}

/**
 * ------------------
 * サーバー登録の参照
 * ------------------
 * guild_id で guilds を1行引き、未登録のサーバーは null になる。
 */
export function getGuild(ctx: DbContext, guildId: string): GuildRow | null {
  return (
    (ctx.prepare('SELECT * FROM guilds WHERE guild_id = ?').get(guildId) as
      GuildRow | undefined) ?? null
  );
}

/**
 * ------------------
 * サーバー登録の一覧
 * ------------------
 * guilds の全行を guild_id 昇順で返す。
 */
export function listGuilds(ctx: DbContext): GuildRow[] {
  return ctx
    .prepare('SELECT * FROM guilds ORDER BY guild_id')
    .all() as GuildRow[];
}

/**
 * ------------------
 * ユーザー登録の追加・更新
 * ------------------
 * users へ user_id 主キーで登録し、既存行は username だけを上書きして created_at を保つ。
 */
export function upsertUser(
  ctx: DbContext,
  user: {userId: string; username: string},
): void {
  ctx
    .prepare(
      `INSERT INTO users(user_id, username, created_at) VALUES(?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET username = excluded.username`,
    )
    .run(user.userId, user.username, ctx.now());
}

/**
 * ------------------
 * ユーザー登録の参照
 * ------------------
 * user_id で users を1行引き、未登録のユーザーは null になる。
 */
export function getUser(ctx: DbContext, userId: string): UserRow | null {
  return (
    (ctx.prepare('SELECT * FROM users WHERE user_id = ?').get(userId) as
      UserRow | undefined) ?? null
  );
}

/**
 * ------------------
 * ユーザー登録の一覧
 * ------------------
 * users の全行を user_id 昇順で返す。
 */
export function listUsers(ctx: DbContext): UserRow[] {
  return ctx.prepare('SELECT * FROM users ORDER BY user_id').all() as UserRow[];
}

/**
 * ------------------
 * サーバー設定 JSON の参照
 * ------------------
 * guild_settings の行をそのまま返し、未保存のサーバーは null で、既定値の補完はしない。
 */
export function getGuildSettings(
  ctx: DbContext,
  guildId: string,
): GuildSettingsRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM guild_settings WHERE guild_id = ?')
      .get(guildId) as GuildSettingsRow | undefined) ?? null
  );
}

/**
 * ------------------
 * サーバー設定 JSON の保存
 * ------------------
 * guild_settings へ upsert し、保存後の revision を返す。初回は1、以降は1ずつ増える。
 * JSON として不正な文字列は例外にし、既存行は変更しない。
 */
export function putGuildSettings(
  ctx: DbContext,
  guildId: string,
  settingsJson: string,
): number {
  return putJsonSettings(
    ctx,
    'guild_settings',
    'guild_id',
    guildId,
    settingsJson,
    'settings',
  );
}

/**
 * ------------------
 * ユーザー設定 JSON の参照
 * ------------------
 * user_settings の行をそのまま返し、未保存のユーザーは null になる。
 */
export function getUserSettings(
  ctx: DbContext,
  userId: string,
): UserSettingsRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM user_settings WHERE user_id = ?')
      .get(userId) as UserSettingsRow | undefined) ?? null
  );
}

/**
 * ------------------
 * ユーザー設定 JSON の保存
 * ------------------
 * user_settings へ upsert し、保存後の revision を返す。不正な JSON は例外にする。
 */
export function putUserSettings(
  ctx: DbContext,
  userId: string,
  settingsJson: string,
): number {
  return putJsonSettings(
    ctx,
    'user_settings',
    'user_id',
    userId,
    settingsJson,
    'settings',
  );
}

/**
 * ------------------
 * 音声エンジン設定の参照
 * ------------------
 * engine_id で audio_engine_settings を1行引き、未保存のエンジンは null になる。
 */
export function getAudioEngineSettings(
  ctx: DbContext,
  engineId: string,
): AudioEngineSettingsRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM audio_engine_settings WHERE engine_id = ?')
      .get(engineId) as AudioEngineSettingsRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 音声エンジン設定の一覧
 * ------------------
 * audio_engine_settings の全行を engine_id 昇順で返す。
 */
export function listAudioEngineSettings(
  ctx: DbContext,
): AudioEngineSettingsRow[] {
  return ctx
    .prepare('SELECT * FROM audio_engine_settings ORDER BY engine_id')
    .all() as AudioEngineSettingsRow[];
}

/**
 * ------------------
 * 音声エンジン設定の保存
 * ------------------
 * audio_engine_settings の config_json へ upsert し、保存後の revision を返す。
 * config_json が JSON として読めなければ例外にし、保存済みの設定はそのまま残す。
 */
export function putAudioEngineSettings(
  ctx: DbContext,
  engineId: string,
  configJson: string,
): number {
  return putJsonSettings(
    ctx,
    'audio_engine_settings',
    'engine_id',
    engineId,
    configJson,
    'config',
  );
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function putJsonSettings(
  ctx: DbContext,
  table: 'guild_settings' | 'user_settings' | 'audio_engine_settings',
  idColumn: 'guild_id' | 'user_id' | 'engine_id',
  id: string,
  json: string,
  label: string,
): number {
  if (!isJson(json)) throw new Error(`${label} must be valid JSON`);
  const jsonColumn =
    table === 'audio_engine_settings' ? 'config_json' : 'settings_json';
  const row = ctx
    .prepare(
      `INSERT INTO ${table}(${idColumn}, ${jsonColumn}, revision, updated_at) VALUES(?, ?, 1, ?)
       ON CONFLICT(${idColumn}) DO UPDATE SET ${jsonColumn} = excluded.${jsonColumn},
         revision = ${table}.revision + 1, updated_at = excluded.updated_at
       RETURNING revision`,
    )
    .get(id, json, ctx.now()) as {revision: number};
  return row.revision;
}
