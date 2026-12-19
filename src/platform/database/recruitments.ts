import type {DbContext} from './context.js';
import {requireInteger, requireNonEmpty, writeTransaction} from './shared.js';

/**
 * ------------------
 * 募集の状態
 * ------------------
 * open は参加を受け付ける状態、closed は募集者（または管理者）が締め切った状態を表す。
 * 定員に達しただけでは closed にならず、辞退で空きが出れば再び参加できる。
 */
export type RecruitmentStatus = 'open' | 'closed';

/**
 * ------------------
 * 募集の記録
 * ------------------
 * recruitments の行を camelCase へ写した形で、createdAt と closedAt は epoch ミリ秒である。
 * channelId と messageId は投稿前は空文字列、closedAt が null なら締め切られていない。
 * capacity は参加ボタンで入れる人数の上限で、募集者自身は自動では数えない。
 */
export interface RecruitmentRecord {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string;
  creatorId: string;
  title: string;
  schedule: string;
  body: string;
  note: string;
  capacity: number;
  status: RecruitmentStatus;
  createdAt: number;
  closedAt: number | null;
}

/**
 * ------------------
 * 募集の新規作成入力
 * ------------------
 * 投稿前に決まる項目だけを受け取り、ID・状態・作成時刻は保存側で付ける。
 * schedule と note は空文字列を許し、表示側で項目ごと省く。
 */
export interface RecruitmentInput {
  guildId: string;
  creatorId: string;
  title: string;
  schedule: string;
  body: string;
  note: string;
  capacity: number;
}

/**
 * ------------------
 * 参加操作の結果
 * ------------------
 * joined は参加成立、already は既に参加済み、full は定員到達、
 * closed は締切済み、not_found は募集そのものが無い場合を表す。
 * participants は操作後の参加者一覧（参加順）で、not_found のときだけ空になる。
 */
export interface RecruitmentJoinResult {
  outcome: 'joined' | 'already' | 'full' | 'closed' | 'not_found';
  recruitment: RecruitmentRecord | null;
  participants: string[];
}

/**
 * ------------------
 * 辞退操作の結果
 * ------------------
 * left は辞退成立、not_joined は参加していない場合、not_found は募集が無い場合を表す。
 * 締切済みでも辞退自体は受け付け、参加者一覧から外す。
 */
export interface RecruitmentLeaveResult {
  outcome: 'left' | 'not_joined' | 'not_found';
  recruitment: RecruitmentRecord | null;
  participants: string[];
}

interface RecruitmentRow {
  recruitment_id: string;
  guild_id: string;
  channel_id: string;
  message_id: string;
  creator_id: string;
  title: string;
  schedule: string;
  body: string;
  note: string;
  capacity: number;
  status: RecruitmentStatus;
  created_at: string;
  closed_at: string | null;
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
    throw new Error(`stored recruitment timestamp is invalid: ${value}`);
  return parsed;
}

function fromRow(row: RecruitmentRow): RecruitmentRecord {
  return {
    id: row.recruitment_id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    creatorId: row.creator_id,
    title: row.title,
    schedule: row.schedule,
    body: row.body,
    note: row.note,
    capacity: row.capacity,
    status: row.status,
    createdAt: fromDbTimestamp(row.created_at),
    closedAt: row.closed_at === null ? null : fromDbTimestamp(row.closed_at),
  };
}

const COLUMNS =
  'recruitment_id, guild_id, channel_id, message_id, creator_id, title, ' +
  'schedule, body, note, capacity, status, created_at, closed_at';

function getRow(ctx: DbContext, id: string): RecruitmentRow | undefined {
  return ctx
    .prepare(`SELECT ${COLUMNS} FROM recruitments WHERE recruitment_id = ?`)
    .get(id) as RecruitmentRow | undefined;
}

interface RecruitmentWithParticipants {
  recruitment: RecruitmentRecord;
  participants: string[];
  joinedAts: string[];
}

function getWithParticipants(
  ctx: DbContext,
  id: string,
): RecruitmentWithParticipants | null {
  const rows = ctx
    .prepare(
      'SELECT r.*, p.user_id AS participant_id, p.joined_at AS joined_at ' +
        'FROM recruitments r ' +
        'LEFT JOIN recruitment_participants p ' +
        'ON p.recruitment_id = r.recruitment_id ' +
        'WHERE r.recruitment_id = ? ORDER BY p.joined_at, p.user_id',
    )
    .all(id) as Array<
    RecruitmentRow & {participant_id: string | null; joined_at: string | null}
  >;
  const first = rows[0];
  if (first === undefined) return null;
  const participants: string[] = [];
  const joinedAts: string[] = [];
  for (const row of rows) {
    if (row.participant_id !== null && row.joined_at !== null) {
      participants.push(row.participant_id);
      joinedAts.push(row.joined_at);
    }
  }
  return {recruitment: fromRow(first), participants, joinedAts};
}

function participantIds(ctx: DbContext, id: string): string[] {
  const rows = ctx
    .prepare(
      'SELECT user_id FROM recruitment_participants ' +
        'WHERE recruitment_id = ? ORDER BY joined_at, user_id',
    )
    .all(id) as Array<{user_id: string}>;
  return rows.map(row => row.user_id);
}

/**
 * ------------------
 * 募集の作成
 * ------------------
 * ID を採番して open 状態で保存し、保存済みの記録を返す。
 * 定員が1〜50の整数でない場合と、必須文字列が空の場合は例外にする。
 */
export function createRecruitment(
  ctx: DbContext,
  input: RecruitmentInput,
): RecruitmentRecord {
  requireNonEmpty(input.guildId, 'guild_id');
  requireNonEmpty(input.creatorId, 'creator_id');
  requireNonEmpty(input.title, 'title');
  requireNonEmpty(input.body, 'body');
  requireInteger(input.capacity, 'capacity');
  if (input.capacity < 1 || input.capacity > 50) {
    throw new Error('capacity must be between 1 and 50');
  }
  const row = ctx
    .prepare(
      'INSERT INTO recruitments(recruitment_id, guild_id, creator_id, title, ' +
        'schedule, body, note, capacity, status, created_at) ' +
        "VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'open', ?) " +
        `RETURNING ${COLUMNS}`,
    )
    .get(
      ctx.randomId('recruit_'),
      input.guildId,
      input.creatorId,
      input.title,
      input.schedule,
      input.body,
      input.note,
      input.capacity,
      ctx.now(),
    ) as RecruitmentRow | undefined;
  if (row === undefined) throw new Error('created recruitment is missing');
  return fromRow(row);
}

/**
 * ------------------
 * 募集の参照
 * ------------------
 * ID で recruitments を引き、無ければ null になる。
 */
export function getRecruitment(
  ctx: DbContext,
  id: string,
): RecruitmentRecord | null {
  const row = getRow(ctx, id);
  return row === undefined ? null : fromRow(row);
}

/**
 * ------------------
 * 参加者一覧の取得
 * ------------------
 * 参加した順にユーザーIDを返し、募集が無い場合は空配列になる。
 */
export function listRecruitmentParticipants(
  ctx: DbContext,
  id: string,
): string[] {
  return participantIds(ctx, id);
}

/**
 * ------------------
 * 投稿先メッセージの記録
 * ------------------
 * 募集メッセージを投稿した後にチャンネルIDとメッセージIDを書き戻す。
 * 対象が無い場合は何もせず、戻り値で更新できたかどうかを返す。
 */
export function setRecruitmentMessage(
  ctx: DbContext,
  id: string,
  channelId: string,
  messageId: string,
): boolean {
  const result = ctx
    .prepare(
      'UPDATE recruitments SET channel_id = ?, message_id = ? ' +
        'WHERE recruitment_id = ?',
    )
    .run(channelId, messageId, id);
  return result.changes > 0;
}

/**
 * ------------------
 * 募集への参加
 * ------------------
 * 即時取引の中で状態・参加済み・定員を確認してから参加者へ加えるため、
 * 同時押下でも定員を超えて入ることはない。
 */
export function joinRecruitment(
  ctx: DbContext,
  id: string,
  userId: string,
): RecruitmentJoinResult {
  requireNonEmpty(userId, 'user_id');
  return writeTransaction(ctx, () => {
    const found = getWithParticipants(ctx, id);
    if (found === null) {
      return {outcome: 'not_found', recruitment: null, participants: []};
    }
    const {recruitment, participants, joinedAts} = found;
    if (participants.includes(userId)) {
      return {outcome: 'already', recruitment, participants};
    }
    if (recruitment.status === 'closed') {
      return {outcome: 'closed', recruitment, participants};
    }
    if (participants.length >= recruitment.capacity) {
      return {outcome: 'full', recruitment, participants};
    }
    const joinedAt = ctx.now();
    ctx
      .prepare(
        'INSERT INTO recruitment_participants(recruitment_id, user_id, joined_at) ' +
          'VALUES(?, ?, ?)',
      )
      .run(id, userId, joinedAt);
    let index = participants.length;
    while (index > 0) {
      const prevAt = joinedAts[index - 1] ?? '';
      const prevId = participants[index - 1] ?? '';
      if (prevAt < joinedAt || (prevAt === joinedAt && prevId < userId)) break;
      index--;
    }
    participants.splice(index, 0, userId);
    return {outcome: 'joined', recruitment, participants};
  });
}

/**
 * ------------------
 * 募集からの辞退
 * ------------------
 * 参加者一覧から外し、操作後の募集と参加者を返す。締切済みでも辞退は受け付ける。
 */
export function leaveRecruitment(
  ctx: DbContext,
  id: string,
  userId: string,
): RecruitmentLeaveResult {
  requireNonEmpty(userId, 'user_id');
  return writeTransaction(ctx, () => {
    const found = getWithParticipants(ctx, id);
    if (found === null) {
      return {outcome: 'not_found', recruitment: null, participants: []};
    }
    const {recruitment, participants} = found;
    const index = participants.indexOf(userId);
    if (index === -1) {
      return {outcome: 'not_joined', recruitment, participants};
    }
    ctx
      .prepare(
        'DELETE FROM recruitment_participants ' +
          'WHERE recruitment_id = ? AND user_id = ?',
      )
      .run(id, userId);
    participants.splice(index, 1);
    return {outcome: 'left', recruitment, participants};
  });
}

/**
 * ------------------
 * 募集の締切・再開
 * ------------------
 * status を切り替え、closed のときだけ closed_at に現在時刻を入れる。
 * 対象が無ければ null を返し、更新後の記録と参加者一覧を返す。
 */
export function setRecruitmentStatus(
  ctx: DbContext,
  id: string,
  status: RecruitmentStatus,
): {recruitment: RecruitmentRecord; participants: string[]} | null {
  return writeTransaction(ctx, () => {
    const row = ctx
      .prepare(
        'UPDATE recruitments SET status = ?, closed_at = ? ' +
          `WHERE recruitment_id = ? RETURNING ${COLUMNS}`,
      )
      .get(status, status === 'closed' ? ctx.now() : null, id) as
      RecruitmentRow | undefined;
    if (row === undefined) return null;
    return {recruitment: fromRow(row), participants: participantIds(ctx, id)};
  });
}

/**
 * ------------------
 * 募集の削除
 * ------------------
 * 投稿に失敗した募集の後片付け用で、参加者も外部キー連鎖で一緒に消える。
 */
export function deleteRecruitment(ctx: DbContext, id: string): boolean {
  const result = ctx
    .prepare('DELETE FROM recruitments WHERE recruitment_id = ?')
    .run(id);
  return result.changes > 0;
}
