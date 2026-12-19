import type {DbContext} from './context.js';
import {formatUtcTimestamp} from './context.js';
import {
  clampLimit,
  parseSavedJson,
  savedBoolean,
  savedNumber,
  savedRecord,
  savedString,
  writeTransaction,
} from './shared.js';
import type {
  OmikujiDrawRow,
  PointAccountRow,
  PointLedgerRow,
  StarFeatureActionRow,
} from './rows.js';

/**
 * ------------------
 * ポイント操作の結果
 * ------------------
 * balance は操作後の残高、earned は今回実際に増えた分で、付与されなかった場合は0である。
 */
export interface PointResult {
  balance: number;
  earned: number;
}

/**
 * ------------------
 * ポイント口座行の参照
 * ------------------
 * point_accounts の行をそのまま返し、口座が無いメンバーは null になる。
 */
export function getPointAccountRow(
  ctx: DbContext,
  guildId: string,
  userId: string,
): PointAccountRow | null {
  return (
    (ctx
      .prepare(
        'SELECT * FROM point_accounts WHERE guild_id = ? AND user_id = ?',
      )
      .get(guildId, userId) as PointAccountRow | undefined) ?? null
  );
}

/**
 * ------------------
 * ポイント残高の参照
 * ------------------
 * 口座が無いメンバーは残高0として扱い、null は返さない。
 */
export function getPointBalance(
  ctx: DbContext,
  guildId: string,
  userId: string,
): number {
  const row = ctx
    .prepare(
      'SELECT balance FROM point_accounts WHERE guild_id = ? AND user_id = ?',
    )
    .get(guildId, userId) as {balance: number} | undefined;
  return row?.balance ?? 0;
}

/**
 * ------------------
 * ポイント口座の一覧
 * ------------------
 * 対象サーバーの口座行を user_id 昇順で全件返す。残高0の口座も含む。
 */
export function listPointAccounts(
  ctx: DbContext,
  guildId: string,
): PointAccountRow[] {
  return ctx
    .prepare('SELECT * FROM point_accounts WHERE guild_id = ? ORDER BY user_id')
    .all(guildId) as PointAccountRow[];
}

/**
 * ------------------
 * ポイント台帳の履歴
 * ------------------
 * 対象メンバーの増減を新しい順に返し、同時刻は transaction_id の降順で並べる。
 * 上限は既定100件で、1000件を超える指定は1000件へ切り詰める。
 */
export function listPointLedger(
  ctx: DbContext,
  guildId: string,
  userId: string,
  limit = 100,
): PointLedgerRow[] {
  return ctx
    .prepare(
      'SELECT * FROM point_ledger WHERE guild_id = ? AND user_id = ? ORDER BY created_at DESC, transaction_id DESC LIMIT ?',
    )
    .all(guildId, userId, clampLimit(limit, 100, 1000)) as PointLedgerRow[];
}

/**
 * ------------------
 * 冪等キーからの台帳参照
 * ------------------
 * event_key が一致する台帳行を返し、未記録のキーなら null になる。
 * 二重付与の判定と、eventId の所有者確認に使う。
 */
export function getPointLedgerByEventKey(
  ctx: DbContext,
  eventKey: string,
): PointLedgerRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM point_ledger WHERE event_key = ?')
      .get(eventKey) as PointLedgerRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 保存済み実行結果の参照
 * ------------------
 * star_feature_actions の行を返し、未実行の event_key なら null になる。
 */
export function getStarFeatureAction(
  ctx: DbContext,
  eventKey: string,
): StarFeatureActionRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM star_feature_actions WHERE event_key = ?')
      .get(eventKey) as StarFeatureActionRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 実行結果の保存
 * ------------------
 * resultJson がオブジェクトの JSON であることを確かめてから star_feature_actions へ入れる。
 * 同じ event_key が既にあれば主キー衝突で例外になり、上書きはしない。
 */
export function putStarFeatureAction(
  ctx: DbContext,
  eventKey: string,
  resultJson: string,
): void {
  parseSavedJson(resultJson, 'feature action');
  ctx
    .prepare(
      'INSERT INTO star_feature_actions(event_key, result_json, created_at) VALUES(?, ?, ?)',
    )
    .run(eventKey, resultJson, ctx.now());
}

/**
 * ------------------
 * eventId 所有者の確認
 * ------------------
 * 台帳に同じ event_key があり、サーバーかメンバーが違えば流用として例外にする。
 * 台帳に記録が無い場合は素通しするため、結果保存だけがあるケースはここでは弾けない。
 */
export function assertSavedActionOwner(
  ctx: DbContext,
  eventKey: string,
  guildId: string,
  userId: string,
): void {
  const ledger = getPointLedgerByEventKey(ctx, eventKey);
  if (
    ledger !== null &&
    (ledger.guild_id !== guildId || ledger.user_id !== userId)
  ) {
    throw new Error('event id was already used by another guild or user');
  }
}

/**
 * ------------------
 * 保存済み結果からの残高復元
 * ------------------
 * 保存 JSON の points から balance と earned を取り出し、欠けていれば破損として例外にする。
 */
export function savedPointResult(
  record: Record<string, unknown>,
  what: string,
): PointResult {
  const points = savedRecord(record, 'points', what);
  return {
    balance: savedNumber(points, 'balance', what),
    earned: savedNumber(points, 'earned', what),
  };
}

/**
 * ------------------
 * メッセージ報酬の付与
 * ------------------
 * 即時取引の中で、冪等キー・クールダウン・UTC 日次上限を見てから台帳と口座を更新する。
 * 同じ eventId の再実行、クールダウン中、上限到達のいずれも例外にせず earned 0 で現在の残高を返す。
 * 上限に近い場合は付与量を残り枠まで切り詰め、別メンバーの eventId 流用だけは例外にする。
 */
export function earnPoints(
  ctx: DbContext,
  args: {
    guildId: string;
    userId: string;
    eventId: string;
    points: number;
    cooldownSeconds: number;
    dailyLimit: number;
  },
): PointResult {
  const {guildId, userId, eventId, cooldownSeconds, dailyLimit} = args;
  let {points} = args;
  if (
    guildId === '' ||
    userId === '' ||
    eventId === '' ||
    !Number.isSafeInteger(points) ||
    points < 1 ||
    !Number.isFinite(cooldownSeconds) ||
    cooldownSeconds < 0 ||
    !Number.isSafeInteger(dailyLimit) ||
    dailyLimit < 1
  ) {
    throw new Error('invalid point earning parameters');
  }
  const precheck = ((): PointResult | null => {
    const current = ctx.nowDate();
    const date = formatUtcTimestamp(current).slice(0, 10);
    const existing = getPointAccountRow(ctx, guildId, userId);
    const already = getPointLedgerByEventKey(ctx, `earn:${eventId}`);
    if (
      already !== null &&
      (already.guild_id !== guildId || already.user_id !== userId)
    ) {
      throw new Error('event id was already used by another guild or user');
    }
    let earnedToday = existing?.earned_today ?? 0;
    if ((existing?.earned_date ?? date) !== date) earnedToday = 0;
    let allowed = already === null && earnedToday < dailyLimit;
    const lastEarned = existing?.last_earned_at ?? '';
    if (allowed && lastEarned !== '') {
      const last = Date.parse(lastEarned);
      if (Number.isNaN(last))
        throw new Error(`invalid stored point timestamp: ${lastEarned}`);
      allowed = current.getTime() - last >= cooldownSeconds * 1000;
    }
    return allowed ? null : {balance: existing?.balance ?? 0, earned: 0};
  })();
  if (precheck !== null) return precheck;
  return writeTransaction(ctx, (): PointResult => {
    const current = ctx.nowDate();
    const date = formatUtcTimestamp(current).slice(0, 10);
    const existing = getPointAccountRow(ctx, guildId, userId);
    let balance = existing?.balance ?? 0;
    let earnedToday = existing?.earned_today ?? 0;
    const earnedDate = existing?.earned_date ?? date;
    const lastEarned = existing?.last_earned_at ?? '';
    if (earnedDate !== date) earnedToday = 0;

    const already = getPointLedgerByEventKey(ctx, `earn:${eventId}`);
    if (
      already !== null &&
      (already.guild_id !== guildId || already.user_id !== userId)
    ) {
      throw new Error('event id was already used by another guild or user');
    }
    let allowed = already === null && earnedToday < dailyLimit;
    if (allowed && lastEarned !== '') {
      const last = Date.parse(lastEarned);
      if (Number.isNaN(last))
        throw new Error(`invalid stored point timestamp: ${lastEarned}`);
      allowed = current.getTime() - last >= cooldownSeconds * 1000;
    }

    let earned = 0;
    if (allowed) {
      if (points > dailyLimit - earnedToday) points = dailyLimit - earnedToday;
      if (points > 0) {
        ctx
          .prepare(
            `INSERT INTO point_ledger(transaction_id, event_key, guild_id, user_id, delta, reason, created_at)
             VALUES(?, ?, ?, ?, ?, 'message reward', ?)`,
          )
          .run(
            ctx.randomId('pt_'),
            `earn:${eventId}`,
            guildId,
            userId,
            points,
            ctx.now(),
          );
        ctx
          .prepare(
            `INSERT INTO point_accounts(guild_id, user_id, balance, earned_today, earned_date, last_earned_at)
             VALUES(?, ?, ?, ?, ?, ?)
             ON CONFLICT(guild_id, user_id) DO UPDATE SET balance = point_accounts.balance + excluded.balance,
               earned_today = excluded.earned_today, earned_date = excluded.earned_date,
               last_earned_at = excluded.last_earned_at`,
          )
          .run(guildId, userId, points, earnedToday + points, date, ctx.now());
        balance += points;
        earned = points;
      }
    }
    return {balance, earned};
  });
}

/**
 * ------------------
 * ポイント抽選
 * ------------------
 * 即時取引の中で参加費と賞金の差分を台帳へ1行で記録し、残高へ反映する。
 * 同じ eventId の再実行は保存済みの当落と残高を返し、再抽選はしない。
 * 口座が無い、または残高が参加費に満たない場合は例外にし、残高を添えて投げる場合がある。
 */
export function drawLottery(
  ctx: DbContext,
  args: {
    guildId: string;
    userId: string;
    eventId: string;
    cost: number;
    prize: number;
    chance: number;
  },
): {points: PointResult; won: boolean} {
  const {guildId, userId, eventId, cost, prize, chance} = args;
  if (
    guildId === '' ||
    userId === '' ||
    eventId === '' ||
    !Number.isSafeInteger(cost) ||
    cost < 1 ||
    !Number.isSafeInteger(prize) ||
    prize < 0 ||
    !Number.isFinite(chance) ||
    chance < 0 ||
    chance > 100
  ) {
    throw new Error('invalid lottery parameters');
  }
  return writeTransaction(ctx, (): {points: PointResult; won: boolean} => {
    const saved = getStarFeatureAction(ctx, `lottery:${eventId}`);
    if (saved !== null) {
      assertSavedActionOwner(ctx, `lottery:${eventId}`, guildId, userId);
      const parsed = parseSavedJson(saved.result_json, 'lottery');
      return {
        points: savedPointResult(parsed, 'lottery'),
        won: savedBoolean(parsed, 'won', 'lottery'),
      };
    }
    const account = getPointAccountRow(ctx, guildId, userId);
    if (account === null) throw new Error('insufficient points');
    if (account.balance < cost) {
      throw Object.assign(new Error('insufficient points'), {
        balance: account.balance,
      });
    }
    const won = ctx.randomInt(100) < chance;
    const reward = won ? -cost + prize : -cost;
    const reason = won ? 'lottery:won' : 'lottery:lost';
    ctx
      .prepare(
        `INSERT INTO point_ledger(transaction_id, event_key, guild_id, user_id, delta, reason, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ctx.randomId('pt_'),
        `lottery:${eventId}`,
        guildId,
        userId,
        reward,
        reason,
        ctx.now(),
      );
    ctx
      .prepare(
        'UPDATE point_accounts SET balance = balance + ? WHERE guild_id = ? AND user_id = ?',
      )
      .run(reward, guildId, userId);
    const points: PointResult = {balance: account.balance + reward, earned: 0};
    putStarFeatureAction(
      ctx,
      `lottery:${eventId}`,
      JSON.stringify({points, won}),
    );
    return {points, won};
  });
}

/**
 * ------------------
 * おみくじ結果の候補
 * ------------------
 * 大吉から凶までの6種を凍結済み配列で持ち、抽選はこの中から等確率で選ぶ。
 */
export const OMIKUJI_RESULTS: readonly string[] = Object.freeze([
  '大吉',
  '中吉',
  '小吉',
  '吉',
  '末吉',
  '凶',
] as const);

/**
 * ------------------
 * おみくじ記録の参照
 * ------------------
 * 指定日の記録行を返し、その日に引いていなければ null になる。
 */
export function getOmikujiDraw(
  ctx: DbContext,
  guildId: string,
  userId: string,
  drawDate: string,
): OmikujiDrawRow | null {
  return (
    (ctx
      .prepare(
        'SELECT * FROM omikuji_draws WHERE guild_id = ? AND user_id = ? AND draw_date = ?',
      )
      .get(guildId, userId, drawDate) as OmikujiDrawRow | undefined) ?? null
  );
}

/**
 * ------------------
 * おみくじ履歴の一覧
 * ------------------
 * 対象メンバーの記録を draw_date の降順で全件返す。
 */
export function listOmikujiDraws(
  ctx: DbContext,
  guildId: string,
  userId: string,
): OmikujiDrawRow[] {
  return ctx
    .prepare(
      'SELECT * FROM omikuji_draws WHERE guild_id = ? AND user_id = ? ORDER BY draw_date DESC',
    )
    .all(guildId, userId) as OmikujiDrawRow[];
}

/**
 * ------------------
 * おみくじを引く
 * ------------------
 * 即時取引の中で結果を決め、omikuji_draws・増減0の台帳行・結果保存をまとめて書く。
 * 同じ eventId の再実行は保存済みの結果を返し、その日に別 eventId で引くと例外になる。
 * 日付は UTC で判定するため、日本時間の深夜は前日分として数える場合がある。
 */
export function drawOmikuji(
  ctx: DbContext,
  args: {guildId: string; userId: string; eventId: string},
): string {
  const {guildId, userId, eventId} = args;
  if (guildId === '' || userId === '' || eventId === '') {
    throw new Error('guild_id, user_id and event_id are required');
  }
  return writeTransaction(ctx, (): string => {
    const saved = getStarFeatureAction(ctx, `omikuji:${eventId}`);
    if (saved !== null) {
      assertSavedActionOwner(ctx, `omikuji:${eventId}`, guildId, userId);
      return savedString(
        parseSavedJson(saved.result_json, 'omikuji'),
        'fortune',
        'omikuji',
      );
    }

    const result =
      OMIKUJI_RESULTS[ctx.randomInt(OMIKUJI_RESULTS.length)] ?? '吉';
    const date = formatUtcTimestamp(ctx.nowDate()).slice(0, 10);
    try {
      ctx
        .prepare(
          'INSERT INTO omikuji_draws(guild_id, user_id, draw_date, result) VALUES(?, ?, ?, ?)',
        )
        .run(guildId, userId, date, result);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.toLowerCase().includes('unique')
      ) {
        throw new Error('omikuji already drawn today');
      }
      throw error;
    }
    ctx
      .prepare(
        `INSERT INTO point_ledger(transaction_id, event_key, guild_id, user_id, delta, reason, created_at)
         VALUES(?, ?, ?, ?, 0, 'omikuji', ?)`,
      )
      .run(
        ctx.randomId('pt_'),
        `omikuji:${eventId}`,
        guildId,
        userId,
        ctx.now(),
      );
    putStarFeatureAction(
      ctx,
      `omikuji:${eventId}`,
      JSON.stringify({fortune: result}),
    );
    return result;
  });
}
