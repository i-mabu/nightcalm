import {formatUtcTimestamp} from './context.js';
import type {DbContext} from './context.js';
import {clampLimit, requireNonEmpty, writeTransaction} from './shared.js';

/**
 * ------------------
 * 招待リンクの記録
 * ------------------
 * invite_links の行を camelCase へ写した形で、createdAt は epoch ミリ秒である。
 * ownerId が発行者、channelId が発行先チャンネルを表す。
 */
export interface InviteLinkRecord {
  guildId: string;
  code: string;
  ownerId: string;
  channelId: string;
  createdAt: number;
}

/**
 * ------------------
 * 招待経由参加の記録
 * ------------------
 * invite_joins の行を camelCase へ写した形で、joinedAt と leftAt は epoch ミリ秒である。
 * code と inviterId が null なら招待元不明、leftAt が null なら在籍中を表す。
 */
export interface InviteJoinRecord {
  id: string;
  guildId: string;
  memberId: string;
  code: string | null;
  inviterId: string | null;
  joinedAt: number;
  leftAt: number | null;
}

/**
 * ------------------
 * 参加記録の保持上限
 * ------------------
 * サーバーごとに保持する invite_joins の最大件数で、超過分は記録時に古い順へ間引く。
 */
export const INVITE_JOINS_CAP = 5000;

function toDbTimestamp(epochMs: number): string {
  if (!Number.isFinite(epochMs))
    throw new Error('timestamp must be a finite epoch millisecond');
  return formatUtcTimestamp(new Date(epochMs));
}

function fromDbTimestamp(value: string): number {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d+)Z$/.exec(value);
  const parsed =
    match === null
      ? Date.parse(value)
      : Date.parse(
          `${match[1]}.${(match[2] ?? '0').slice(0, 3).padEnd(3, '0')}Z`,
        );
  if (Number.isNaN(parsed))
    throw new Error(`stored invite timestamp is invalid: ${value}`);
  return parsed;
}

interface InviteLinkRow {
  guild_id: string;
  code: string;
  owner_id: string;
  channel_id: string;
  created_at: string;
}

interface InviteJoinRow {
  join_id: string;
  guild_id: string;
  member_id: string;
  code: string | null;
  inviter_id: string | null;
  joined_at: string;
  left_at: string | null;
}

function linkFromRow(row: InviteLinkRow): InviteLinkRecord {
  return {
    guildId: row.guild_id,
    code: row.code,
    ownerId: row.owner_id,
    channelId: row.channel_id,
    createdAt: fromDbTimestamp(row.created_at),
  };
}

function joinFromRow(row: InviteJoinRow): InviteJoinRecord {
  return {
    id: row.join_id,
    guildId: row.guild_id,
    memberId: row.member_id,
    code: row.code,
    inviterId: row.inviter_id,
    joinedAt: fromDbTimestamp(row.joined_at),
    leftAt: row.left_at === null ? null : fromDbTimestamp(row.left_at),
  };
}

const LINK_COLUMNS = 'guild_id, code, owner_id, channel_id, created_at';
const JOIN_COLUMNS =
  'join_id, guild_id, member_id, code, inviter_id, joined_at, left_at';

/**
 * ------------------
 * 発行者からの招待リンク参照
 * ------------------
 * 対象サーバーでそのメンバーが発行したリンクを1件返し、無ければ null になる。
 * 発行者ごとにリンクは1件へ寄せる前提のため、複数あっても先頭だけを返す。
 */
export function getInviteLinkByOwner(
  ctx: DbContext,
  guildId: string,
  ownerId: string,
): InviteLinkRecord | null {
  const row = ctx
    .prepare(
      `SELECT ${LINK_COLUMNS} FROM invite_links WHERE guild_id = ? AND owner_id = ?`,
    )
    .get(guildId, ownerId) as InviteLinkRow | undefined;
  return row === undefined ? null : linkFromRow(row);
}

/**
 * ------------------
 * コードからの招待リンク参照
 * ------------------
 * (guild_id, code) で invite_links を引き、未登録のコードは null になる。
 */
export function getInviteLinkByCode(
  ctx: DbContext,
  guildId: string,
  code: string,
): InviteLinkRecord | null {
  const row = ctx
    .prepare(
      `SELECT ${LINK_COLUMNS} FROM invite_links WHERE guild_id = ? AND code = ?`,
    )
    .get(guildId, code) as InviteLinkRow | undefined;
  return row === undefined ? null : linkFromRow(row);
}

/**
 * ------------------
 * 招待リンクの一覧
 * ------------------
 * 対象サーバーのリンクを code 昇順で全件返す。
 */
export function listInviteLinks(
  ctx: DbContext,
  guildId: string,
): InviteLinkRecord[] {
  const rows = ctx
    .prepare(
      `SELECT ${LINK_COLUMNS} FROM invite_links WHERE guild_id = ? ORDER BY code`,
    )
    .all(guildId) as InviteLinkRow[];
  return rows.map(linkFromRow);
}

/**
 * ------------------
 * 招待リンクの登録
 * ------------------
 * 即時取引の中で、同じ発行者の別コードのリンクを消してから upsert し、発行者1人1リンクへ寄せる。
 * 同じコードが別発行者のものだった場合は所有者と発行先を上書きする。
 * guildId・code・ownerId の空や、有限でない createdAt は例外にする。
 */
export function addInviteLink(ctx: DbContext, link: InviteLinkRecord): void {
  requireNonEmpty(link.guildId, 'guild_id');
  requireNonEmpty(link.code, 'code');
  requireNonEmpty(link.ownerId, 'owner_id');
  const createdAt = toDbTimestamp(link.createdAt);
  writeTransaction(ctx, () => {
    ctx
      .prepare(
        'DELETE FROM invite_links WHERE guild_id = ? AND owner_id = ? AND code <> ?',
      )
      .run(link.guildId, link.ownerId, link.code);
    ctx
      .prepare(
        `INSERT INTO invite_links (guild_id, code, owner_id, channel_id, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, code) DO UPDATE SET
           owner_id = excluded.owner_id,
           channel_id = excluded.channel_id,
           created_at = excluded.created_at`,
      )
      .run(link.guildId, link.code, link.ownerId, link.channelId, createdAt);
  });
}

/**
 * ------------------
 * 招待リンクの削除
 * ------------------
 * (guild_id, code) の行を消し、実際に消えた場合だけ true を返す。
 */
export function removeInviteLink(
  ctx: DbContext,
  guildId: string,
  code: string,
): boolean {
  const result = ctx
    .prepare('DELETE FROM invite_links WHERE guild_id = ? AND code = ?')
    .run(guildId, code);
  return result.changes > 0;
}

/**
 * ------------------
 * 参加記録の追加
 * ------------------
 * invite_joins へ1行入れ、同じ即時取引の中で上限超過分を間引く。
 * 間引きは退出済みを優先し、その中で参加が古い順に消す。
 * leftAt が joinedAt より前、必須 ID が空、時刻が有限でない場合は例外にする。
 */
export function recordInviteJoin(ctx: DbContext, join: InviteJoinRecord): void {
  requireNonEmpty(join.id, 'join_id');
  requireNonEmpty(join.guildId, 'guild_id');
  requireNonEmpty(join.memberId, 'member_id');
  const joinedAt = toDbTimestamp(join.joinedAt);
  const leftAt = join.leftAt === null ? null : toDbTimestamp(join.leftAt);
  if (join.leftAt !== null && join.leftAt < join.joinedAt) {
    throw new Error('leftAt must not be before joinedAt');
  }
  writeTransaction(ctx, () => {
    ctx
      .prepare(
        `INSERT INTO invite_joins (join_id, guild_id, member_id, code, inviter_id, joined_at, left_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        join.id,
        join.guildId,
        join.memberId,
        join.code,
        join.inviterId,
        joinedAt,
        leftAt,
      );
    trimInviteJoins(ctx, join.guildId);
  });
}

function trimInviteJoins(ctx: DbContext, guildId: string): void {
  const row = ctx
    .prepare('SELECT COUNT(*) AS count FROM invite_joins WHERE guild_id = ?')
    .get(guildId) as {count: number};
  if (row.count <= INVITE_JOINS_CAP) return;
  const overflow = row.count - INVITE_JOINS_CAP;
  ctx
    .prepare(
      `DELETE FROM invite_joins WHERE join_id IN (
         SELECT join_id FROM invite_joins WHERE guild_id = ?
         ORDER BY (left_at IS NULL) ASC, joined_at ASC, join_id ASC
         LIMIT ?)`,
    )
    .run(guildId, overflow);
}

/**
 * ------------------
 * 参加記録への退出時刻記入
 * ------------------
 * 対象メンバーの在籍中（left_at が null）の最新記録へ退出時刻を入れ、更新後の記録を返す。
 * 在籍中の記録が無い、または並行更新で先に閉じられた場合は null を返す。
 * 読み取りと更新は取引で囲まないため、競合時は null 側へ倒れる。
 */
export function closeInviteJoin(
  ctx: DbContext,
  guildId: string,
  memberId: string,
  leftAt: number,
): InviteJoinRecord | null {
  const row = ctx
    .prepare(
      `SELECT ${JOIN_COLUMNS} FROM invite_joins
       WHERE guild_id = ? AND member_id = ? AND left_at IS NULL
       ORDER BY joined_at DESC, join_id DESC LIMIT 1`,
    )
    .get(guildId, memberId) as InviteJoinRow | undefined;
  if (row === undefined) return null;

  const result = ctx
    .prepare(
      'UPDATE invite_joins SET left_at = ? WHERE join_id = ? AND left_at IS NULL',
    )
    .run(toDbTimestamp(leftAt), row.join_id);
  if (result.changes === 0) return null;
  return joinFromRow({...row, left_at: toDbTimestamp(leftAt)});
}

/**
 * ------------------
 * 参加記録の一覧
 * ------------------
 * 対象サーバーの記録を参加時刻の昇順、同時刻は join_id 昇順で全件返す。
 */
export function listInviteJoins(
  ctx: DbContext,
  guildId: string,
): InviteJoinRecord[] {
  const rows = ctx
    .prepare(
      `SELECT ${JOIN_COLUMNS} FROM invite_joins WHERE guild_id = ? ORDER BY joined_at ASC, join_id ASC`,
    )
    .all(guildId) as InviteJoinRow[];
  return rows.map(joinFromRow);
}

/**
 * ------------------
 * 直近の参加記録
 * ------------------
 * 参加時刻の降順に最大 limit 件を返し、limit は1〜1000へ丸める。
 * limit が非有限なら10件として扱う。
 */
export function recentInviteJoins(
  ctx: DbContext,
  guildId: string,
  limit: number,
): InviteJoinRecord[] {
  const rows = ctx
    .prepare(
      `SELECT ${JOIN_COLUMNS} FROM invite_joins
       WHERE guild_id = ? ORDER BY joined_at DESC, join_id DESC LIMIT ?`,
    )
    .all(guildId, clampLimit(limit, 10, 1000)) as InviteJoinRow[];
  return rows.map(joinFromRow);
}

/**
 * ------------------
 * 招待実績の集計
 * ------------------
 * 指定招待者の累計・在籍中・退出済みを SQL 集計で返し、記録の全件取得を避ける。
 */
export interface InviteStatsRecord {
  total: number;
  active: number;
  left: number;
}

export function inviteStats(
  ctx: DbContext,
  guildId: string,
  inviterId: string,
): InviteStatsRecord {
  const row = ctx
    .prepare(
      'SELECT COUNT(*) AS total, ' +
        'SUM(CASE WHEN left_at IS NULL THEN 1 ELSE 0 END) AS active, ' +
        'SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END) AS left_count ' +
        'FROM invite_joins WHERE guild_id = ? AND inviter_id = ?',
    )
    .get(guildId, inviterId) as {
    total: number;
    active: number | null;
    left_count: number | null;
  };
  return {
    total: row.total,
    active: row.active ?? 0,
    left: row.left_count ?? 0,
  };
}

/**
 * ------------------
 * 招待ランキングの集計
 * ------------------
 * 招待者不明の記録を除き、在籍中・累計・ID 昇順で上位 limit 件を SQL 集計で返す。
 */
export function inviteRanking(
  ctx: DbContext,
  guildId: string,
  limit: number,
): Array<InviteStatsRecord & {userId: string}> {
  const rows = ctx
    .prepare(
      'SELECT inviter_id AS user_id, COUNT(*) AS total, ' +
        'SUM(CASE WHEN left_at IS NULL THEN 1 ELSE 0 END) AS active, ' +
        'SUM(CASE WHEN left_at IS NOT NULL THEN 1 ELSE 0 END) AS left_count ' +
        'FROM invite_joins WHERE guild_id = ? AND inviter_id IS NOT NULL ' +
        "AND inviter_id <> '' GROUP BY inviter_id " +
        'ORDER BY active DESC, total DESC, inviter_id ASC LIMIT ?',
    )
    .all(guildId, clampLimit(limit, 10, 1000)) as Array<{
    user_id: string;
    total: number;
    active: number;
    left_count: number;
  }>;
  return rows.map(row => ({
    userId: row.user_id,
    total: row.total,
    active: row.active,
    left: row.left_count,
  }));
}

/**
 * ------------------
 * 未終了の参加記録の有無
 * ------------------
 * 退出が記録されていない参加記録があるかだけを EXISTS で判定する。
 */
export function hasOpenInviteJoin(
  ctx: DbContext,
  guildId: string,
  memberId: string,
): boolean {
  const row = ctx
    .prepare(
      'SELECT EXISTS(SELECT 1 FROM invite_joins ' +
        'WHERE guild_id = ? AND member_id = ? AND left_at IS NULL) AS open_join',
    )
    .get(guildId, memberId) as {open_join: number};
  return row.open_join !== 0;
}
