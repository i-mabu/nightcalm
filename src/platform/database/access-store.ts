import type {DbContext} from './context.js';
import {requireNonEmpty} from './shared.js';

/**
 * ------------------
 * 許可サーバー一覧の1件
 * ------------------
 * trusted_guilds の行に is_configured を添えた形で、環境変数由来の許可は added_by と created_at が空文字列になる。
 */
export interface AllowedGuildEntry {
  guild_id: string;
  added_by: string;
  created_at: string;

  is_configured: boolean;
}

/**
 * ------------------
 * 遮断サーバー一覧の1件
 * ------------------
 * blocked_guilds の行そのもので、reason と added_by は未記録なら空文字列である。
 */
export interface BlockedGuildEntry {
  guild_id: string;
  reason: string;
  added_by: string;
  created_at: string;
}

/**
 * ------------------
 * サーバー許可の判定
 * ------------------
 * 環境変数の許可リストにあれば遮断登録より優先して許可し、次に遮断を、最後に trusted_guilds 登録を見る。
 * どこにも無ければ不許可で、例外は投げない。
 */
export function isAllowedGuild(
  ctx: DbContext,
  guildId: string,
  configuredAllowedGuildIds: readonly string[] = [],
): boolean {
  if (configuredAllowedGuildIds.includes(guildId)) return true;
  const row = ctx
    .prepare(
      'SELECT EXISTS(SELECT 1 FROM blocked_guilds WHERE guild_id = ?) AS blocked, ' +
        'EXISTS(SELECT 1 FROM trusted_guilds WHERE guild_id = ?) AS trusted',
    )
    .get(guildId, guildId) as {blocked: number; trusted: number};
  return row.blocked === 0 && row.trusted !== 0;
}

/**
 * ------------------
 * 許可サーバーの一覧
 * ------------------
 * 環境変数由来を先頭に並べ、続けて trusted_guilds のうち重複と遮断済みを除いた分を guild_id 順に足す。
 */
export function listAllowedGuilds(
  ctx: DbContext,
  configuredAllowedGuildIds: readonly string[] = [],
): AllowedGuildEntry[] {
  const rows = ctx
    .prepare(
      'SELECT guild_id, added_by, created_at FROM trusted_guilds ORDER BY guild_id',
    )
    .all() as Array<{guild_id: string; added_by: string; created_at: string}>;
  const blocked = new Set(listBlockedGuilds(ctx).map(entry => entry.guild_id));
  const entries: AllowedGuildEntry[] = configuredAllowedGuildIds.map(
    guildId => ({
      guild_id: guildId,
      added_by: '',
      created_at: '',
      is_configured: true,
    }),
  );
  for (const row of rows) {
    if (configuredAllowedGuildIds.includes(row.guild_id)) continue;
    if (blocked.has(row.guild_id)) continue;
    entries.push({...row, is_configured: false});
  }
  return entries;
}

/**
 * ------------------
 * 許可サーバーの追加
 * ------------------
 * trusted_guilds へ1行入れ、実際に追加できた場合だけ true を返す。
 * 環境変数で既に許可済み、登録済み、遮断中のいずれかなら false で、遮断は解除しない。
 */
export function addAllowedGuild(
  ctx: DbContext,
  guildId: string,
  addedBy: string,
  configuredAllowedGuildIds: readonly string[] = [],
): boolean {
  requireNonEmpty(guildId, 'guild_id');
  if (configuredAllowedGuildIds.includes(guildId)) return false;

  const result = ctx
    .prepare(
      `INSERT INTO trusted_guilds (guild_id, added_by, created_at)
       SELECT ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM trusted_guilds WHERE guild_id = ?)
         AND NOT EXISTS (SELECT 1 FROM blocked_guilds WHERE guild_id = ?)`,
    )
    .run(guildId, addedBy, ctx.now(), guildId, guildId);
  return result.changes > 0;
}

/**
 * ------------------
 * 許可サーバーの削除
 * ------------------
 * trusted_guilds から消し、行が消えた場合だけ true を返す。
 * 環境変数由来の許可はここでは消せず、その場合は false になる。
 */
export function removeAllowedGuild(
  ctx: DbContext,
  guildId: string,
  configuredAllowedGuildIds: readonly string[] = [],
): boolean {
  if (configuredAllowedGuildIds.includes(guildId)) return false;
  const result = ctx
    .prepare('DELETE FROM trusted_guilds WHERE guild_id = ?')
    .run(guildId);
  return result.changes > 0;
}

/**
 * ------------------
 * サーバー遮断の判定
 * ------------------
 * blocked_guilds に行があるかどうかだけを見て、許可リストとの優先関係は判定しない。
 */
export function isBlockedGuild(ctx: DbContext, guildId: string): boolean {
  const row = ctx
    .prepare('SELECT guild_id FROM blocked_guilds WHERE guild_id = ?')
    .get(guildId) as {guild_id: string} | undefined;
  return row !== undefined;
}

/**
 * ------------------
 * 遮断サーバーの一覧
 * ------------------
 * blocked_guilds の全行を guild_id 昇順で返す。
 */
export function listBlockedGuilds(ctx: DbContext): BlockedGuildEntry[] {
  return ctx
    .prepare(
      'SELECT guild_id, reason, added_by, created_at FROM blocked_guilds ORDER BY guild_id',
    )
    .all() as BlockedGuildEntry[];
}

/**
 * ------------------
 * サーバーの遮断登録
 * ------------------
 * blocked_guilds へ upsert し、既存行は reason と added_by を上書きして created_at を保つ。
 * 環境変数で許可済みのサーバーは遮断できず false を返し、それ以外は登録の成否によらず true である。
 * trusted_guilds の行は消さないが、判定では遮断が優先する。
 */
export function blockGuild(
  ctx: DbContext,
  guildId: string,
  reason: string,
  addedBy: string,
  configuredAllowedGuildIds: readonly string[] = [],
): boolean {
  requireNonEmpty(guildId, 'guild_id');
  if (configuredAllowedGuildIds.includes(guildId)) return false;
  ctx
    .prepare(
      `INSERT INTO blocked_guilds (guild_id, reason, added_by, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(guild_id) DO UPDATE SET
         reason = excluded.reason,
         added_by = excluded.added_by`,
    )
    .run(guildId, reason, addedBy, ctx.now());
  return true;
}

/**
 * ------------------
 * サーバー遮断の解除
 * ------------------
 * blocked_guilds から消し、行が消えた場合だけ true を返す。許可登録は復活させない。
 */
export function unblockGuild(ctx: DbContext, guildId: string): boolean {
  const result = ctx
    .prepare('DELETE FROM blocked_guilds WHERE guild_id = ?')
    .run(guildId);
  return result.changes > 0;
}
