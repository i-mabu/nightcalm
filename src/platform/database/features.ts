import type {DbContext} from './context.js';
import type {
  GuildFeatureSettingRow,
  GuildUserBlacklistRow,
  StickyMessageRow,
} from './rows.js';

/**
 * ------------------
 * 機能設定のキー値マップ取得
 * ------------------
 * guild_feature_settings の全キーを、JSON 文字列のまま Map で返す。復元は呼び出し側の仕事である。
 * 設定が無いサーバーは空の Map になる。
 */
export function getGuildFeatureSettings(
  ctx: DbContext,
  guildId: string,
): Map<string, string> {
  const rows = ctx
    .prepare(
      'SELECT setting_key, setting_json FROM guild_feature_settings WHERE guild_id = ?',
    )
    .all(guildId) as Array<
    Pick<GuildFeatureSettingRow, 'setting_key' | 'setting_json'>
  >;
  return new Map(rows.map(row => [row.setting_key, row.setting_json]));
}

/**
 * ------------------
 * 機能設定1キーの取得
 * ------------------
 * 指定キーの JSON 文字列だけを返し、無ければ null になる。
 * 全キー取得と違い、メッセージごとの判定でも他キーの復元を伴わない。
 */
export function getGuildFeatureSetting(
  ctx: DbContext,
  guildId: string,
  key: string,
): string | null {
  const row = ctx
    .prepare(
      'SELECT setting_json FROM guild_feature_settings ' +
        'WHERE guild_id = ? AND setting_key = ?',
    )
    .get(guildId, key) as
    Pick<GuildFeatureSettingRow, 'setting_json'> | undefined;
  return row?.setting_json ?? null;
}

/**
 * ------------------
 * 機能設定1キーの保存
 * ------------------
 * guild_feature_settings へ (guild_id, setting_key) 主キーで upsert する。
 * キーは100文字まで、値は16KiB までで、JSON として不正な値や空の guild_id は例外にする。
 */
export function setGuildFeatureSetting(
  ctx: DbContext,
  guildId: string,
  key: string,
  valueJson: string,
): void {
  if (guildId.trim() === '' || key.trim() === '' || key.length > 100) {
    throw new Error('guild_id, setting key and valid JSON value are required');
  }
  if (valueJson.length > 16 << 10)
    throw new Error('setting value is too large');
  try {
    JSON.parse(valueJson);
  } catch {
    throw new Error('guild_id, setting key and valid JSON value are required');
  }
  ctx
    .prepare(
      `INSERT INTO guild_feature_settings(guild_id, setting_key, setting_json, updated_at) VALUES(?, ?, ?, ?)
       ON CONFLICT(guild_id, setting_key) DO UPDATE SET setting_json = excluded.setting_json,
         updated_at = excluded.updated_at`,
    )
    .run(guildId, key, valueJson, ctx.now());
}

/**
 * ------------------
 * 機能設定1キーの削除
 * ------------------
 * 指定キーの行を消す。元々無いキーでも例外にはならず、何も起きない。
 */
export function deleteGuildFeatureSetting(
  ctx: DbContext,
  guildId: string,
  key: string,
): void {
  ctx
    .prepare(
      'DELETE FROM guild_feature_settings WHERE guild_id = ? AND setting_key = ?',
    )
    .run(guildId, key);
}

/**
 * ------------------
 * 機能設定の行一覧
 * ------------------
 * guild_feature_settings の行を setting_key 昇順で、updated_at 込みの生の形で返す。
 */
export function listGuildFeatureSettings(
  ctx: DbContext,
  guildId: string,
): GuildFeatureSettingRow[] {
  return ctx
    .prepare(
      'SELECT * FROM guild_feature_settings WHERE guild_id = ? ORDER BY setting_key',
    )
    .all(guildId) as GuildFeatureSettingRow[];
}

/**
 * ------------------
 * サーバー内ブラックリストへの追加
 * ------------------
 * guild_user_blacklist へ upsert し、既存行は reason と created_at を新しい値へ置き換える。
 * reason は500コードポイントまでで、空の guild_id / user_id は例外にする。
 */
export function addGuildBlacklist(
  ctx: DbContext,
  guildId: string,
  userId: string,
  reason: string,
): void {
  if (
    guildId.trim() === '' ||
    userId.trim() === '' ||
    [...reason].length > 500
  ) {
    throw new Error('valid guild_id and user_id are required');
  }
  ctx
    .prepare(
      `INSERT INTO guild_user_blacklist(guild_id, user_id, reason, created_at) VALUES(?, ?, ?, ?)
       ON CONFLICT(guild_id, user_id) DO UPDATE SET reason = excluded.reason,
         created_at = excluded.created_at`,
    )
    .run(guildId, userId, reason, ctx.now());
}

/**
 * ------------------
 * サーバー内ブラックリストからの削除
 * ------------------
 * 指定メンバーの行を消す。登録が無い場合も例外にはならない。
 */
export function removeGuildBlacklist(
  ctx: DbContext,
  guildId: string,
  userId: string,
): void {
  ctx
    .prepare(
      'DELETE FROM guild_user_blacklist WHERE guild_id = ? AND user_id = ?',
    )
    .run(guildId, userId);
}

/**
 * ------------------
 * ブラックリスト登録の判定
 * ------------------
 * guild_user_blacklist に (guild_id, user_id) の行があるかどうかを EXISTS で判定する。
 */
export function isGuildBlacklisted(
  ctx: DbContext,
  guildId: string,
  userId: string,
): boolean {
  const row = ctx
    .prepare(
      'SELECT EXISTS(SELECT 1 FROM guild_user_blacklist WHERE guild_id = ? AND user_id = ?) AS found',
    )
    .get(guildId, userId) as {found: number};
  return row.found === 1;
}

/**
 * ------------------
 * ブラックリストの一覧
 * ------------------
 * 対象サーバーの登録を user_id 昇順で、reason と created_at 込みで返す。
 */
export function listGuildBlacklist(
  ctx: DbContext,
  guildId: string,
): GuildUserBlacklistRow[] {
  return ctx
    .prepare(
      'SELECT * FROM guild_user_blacklist WHERE guild_id = ? ORDER BY user_id',
    )
    .all(guildId) as GuildUserBlacklistRow[];
}

/**
 * ------------------
 * 固定メッセージの設定値
 * ------------------
 * 掲示先チャンネルと本文に、掲示中の messageId を添えた形である。
 * messageId が空文字列なら未掲示で、次回掲示時に ID が埋まる。
 */
export interface StickyMessage {
  guildId: string;
  channelId: string;
  messageId: string;
  content: string;
}

/**
 * ------------------
 * 固定メッセージ設定の保存
 * ------------------
 * sticky_messages へ (guild_id, channel_id) 主キーで upsert し、本文と掲示中 ID を同時に置き換える。
 * 本文は空白のみ不可・2000コードポイントまでで、空の guildId / channelId も例外にする。
 */
export function setStickyMessage(ctx: DbContext, sticky: StickyMessage): void {
  if (
    sticky.guildId === '' ||
    sticky.channelId === '' ||
    sticky.content.trim() === '' ||
    [...sticky.content].length > 2000
  ) {
    throw new Error('guild_id, channel_id and message content are required');
  }
  ctx
    .prepare(
      `INSERT INTO sticky_messages(guild_id, channel_id, message_id, content, updated_at) VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(guild_id, channel_id) DO UPDATE SET message_id = excluded.message_id,
         content = excluded.content, updated_at = excluded.updated_at`,
    )
    .run(
      sticky.guildId,
      sticky.channelId,
      sticky.messageId,
      sticky.content,
      ctx.now(),
    );
}

/**
 * ------------------
 * 固定メッセージ設定の参照
 * ------------------
 * 対象チャンネルの設定を StickyMessage 形で返し、未設定なら null になる。
 */
export function getStickyMessage(
  ctx: DbContext,
  guildId: string,
  channelId: string,
): StickyMessage | null {
  const row = ctx
    .prepare(
      'SELECT guild_id, channel_id, message_id, content FROM sticky_messages WHERE guild_id = ? AND channel_id = ?',
    )
    .get(guildId, channelId) as
    | Pick<
        StickyMessageRow,
        'guild_id' | 'channel_id' | 'message_id' | 'content'
      >
    | undefined;
  if (row === undefined) return null;
  return {
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    content: row.content,
  };
}

/**
 * ------------------
 * 固定メッセージ設定の一覧
 * ------------------
 * 対象サーバーの設定行を channel_id 昇順で生の行のまま返す。
 */
export function listStickyMessages(
  ctx: DbContext,
  guildId: string,
): StickyMessageRow[] {
  return ctx
    .prepare(
      'SELECT * FROM sticky_messages WHERE guild_id = ? ORDER BY channel_id',
    )
    .all(guildId) as StickyMessageRow[];
}

/**
 * ------------------
 * 固定メッセージ設定の削除
 * ------------------
 * 設定行を消すだけで、掲示済みメッセージ自体の削除は呼び出し側が行う。
 * 設定が無いチャンネルでも例外にはならない。
 */
export function removeStickyMessage(
  ctx: DbContext,
  guildId: string,
  channelId: string,
): void {
  ctx
    .prepare(
      'DELETE FROM sticky_messages WHERE guild_id = ? AND channel_id = ?',
    )
    .run(guildId, channelId);
}

/**
 * ------------------
 * 掲示中メッセージ ID の付け替え
 * ------------------
 * 現在の message_id が oldMessageId と一致する場合だけ newMessageId へ更新する楽観的更新である。
 * 一致する行が1件でなければ、設定が並行して変わったものとして例外にする。
 */
export function updateStickyMessageId(
  ctx: DbContext,
  guildId: string,
  channelId: string,
  oldMessageId: string,
  newMessageId: string,
): void {
  const result = ctx
    .prepare(
      'UPDATE sticky_messages SET message_id = ?, updated_at = ? WHERE guild_id = ? AND channel_id = ? AND message_id = ?',
    )
    .run(newMessageId, ctx.now(), guildId, channelId, oldMessageId);
  if (result.changes !== 1) {
    throw new Error(
      'sticky message configuration changed before its message ID could be updated',
    );
  }
}
