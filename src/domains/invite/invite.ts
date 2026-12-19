import type {
  InviteJoinRecord,
  InviteLinkRecord,
} from '../../platform/database/invites.js';

/**
 * ------------------
 * 招待一覧の写し1件
 * ------------------
 * コードと使用回数を必須とし、招待者IDとチャンネルIDは取得できない場合にnullになる。参加前後の写しを比べて、使用されたリンクを特定する材料になる。
 */
export interface InviteSnapshotEntry {
  code: string;

  uses: number;

  inviterId: string | null;

  channelId: string | null;
}

/**
 * ------------------
 * 使用回数の増分が最大のリンク特定
 * ------------------
 * 前後の写しで使用回数が最も増えたリンクを返し、増分が無い場合や不正な使用回数しか無い場合はnullを返す。前の写しに無いコードは使用回数0から数えるため、新規リンクの初回使用も拾う。同点では先に現れた方を残す。
 */
export function findUsedInvite(
  before: ReadonlyMap<string, InviteSnapshotEntry>,
  after: ReadonlyMap<string, InviteSnapshotEntry>,
): InviteSnapshotEntry | null {
  let best: InviteSnapshotEntry | null = null;
  let bestDelta = 0;
  for (const entry of after.values()) {
    if (!Number.isFinite(entry.uses) || entry.uses < 0) continue;
    const prev = before.get(entry.code)?.uses ?? 0;
    const prevUses = Number.isFinite(prev) && prev > 0 ? prev : 0;
    const delta = entry.uses - prevUses;
    if (delta > bestDelta) {
      best = entry;
      bestDelta = delta;
    }
  }
  return best;
}

/**
 * ------------------
 * 専用リンク所有者の優先決定
 * ------------------
 * コードが登録済みの専用リンクと一致すればその所有者を招待者とし、一致しなければ招待自体の招待者ID（nullの場合あり）をそのまま返す。
 */
export function resolveInviterId(
  entry: InviteSnapshotEntry,
  links: readonly InviteLinkRecord[],
): string | null {
  const link = links.find(l => l.code === entry.code);
  if (link) return link.ownerId;
  return entry.inviterId;
}

/**
 * ------------------
 * 作成ログを出すかの判定
 * ------------------
 * 招待者が不明な場合、またはBot自身が作成した招待ではnullを返してログを出さない。それ以外は作成者IDを返し、通知文面の組み立ては呼び出し側へ渡す。
 */
export function inviteCreatedNotice(
  entry: InviteSnapshotEntry,
  selfUserId: string | null,
): {creatorId: string} | null {
  if (!entry.inviterId) return null;
  if (selfUserId && entry.inviterId === selfUserId) return null;
  return {creatorId: entry.inviterId};
}

/**
 * ------------------
 * 招待実績の3区分
 * ------------------
 * totalが累計、leftが退出済み、activeが在籍中（累計から退出を引いた値）を表す。
 */
export interface InviteStats {
  total: number;

  active: number;

  left: number;
}

/**
 * ------------------
 * 1メンバー分の招待実績集計
 * ------------------
 * 指定サーバーでそのメンバーが招待した記録だけを数え、leftAtが入っているものを退出として分ける。記録が無ければ全て0になる。
 */
export function computeStats(
  joins: readonly InviteJoinRecord[],
  guildId: string,
  userId: string,
): InviteStats {
  const mine = joins.filter(
    j => j.guildId === guildId && j.inviterId === userId,
  );
  const left = mine.filter(j => j.leftAt !== null).length;
  return {total: mine.length, active: mine.length - left, left};
}

/**
 * ------------------
 * ランキング1行分の実績
 * ------------------
 * InviteStatsへ対象メンバーIDを足した形で、並び順はcomputeRankingが決める。
 */
export interface RankingEntry extends InviteStats {
  userId: string;
}

/**
 * ------------------
 * 在籍数を主キーにした招待順位
 * ------------------
 * 招待者が不明な記録は除き、在籍中の多さ、累計の多さ、IDの辞書順で並べて上位limit件を返す。limitが不正な数値なら10件、負なら0件に丸める。
 */
export function computeRanking(
  joins: readonly InviteJoinRecord[],
  guildId: string,
  limit = 10,
): RankingEntry[] {
  const byUser = new Map<string, RankingEntry>();
  for (const join of joins) {
    if (join.guildId !== guildId || !join.inviterId) continue;
    let entry = byUser.get(join.inviterId);
    if (!entry) {
      entry = {userId: join.inviterId, total: 0, active: 0, left: 0};
      byUser.set(join.inviterId, entry);
    }
    entry.total++;
    if (join.leftAt !== null) entry.left++;
    else entry.active++;
  }
  const entries = [...byUser.values()];
  entries.sort(
    (a, b) =>
      b.active - a.active ||
      b.total - a.total ||
      a.userId.localeCompare(b.userId),
  );
  const capped = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 10;
  return entries.slice(0, capped);
}
