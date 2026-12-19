import type {DbContext} from './context.js';
import {
  clampLimit,
  escapeLikePattern,
  parseSavedJson,
  savedNumber,
  writeTransaction,
} from './shared.js';
import {
  assertSavedActionOwner,
  getPointAccountRow,
  getPointBalance,
  getStarFeatureAction,
  listPointAccounts,
  putStarFeatureAction,
} from './points-economy.js';

/**
 * ------------------
 * ゲーム結果の区分
 * ------------------
 * win / lose / draw / jackpot の4種で、台帳の reason 文字列にもこの表記で埋め込む。
 */
export type GameOutcome = 'win' | 'lose' | 'draw' | 'jackpot';

/**
 * ------------------
 * ゲーム精算の結果
 * ------------------
 * balance は精算後の残高、delta は今回の符号付き増減である。
 */
export interface GameSettlement {
  balance: number;
  delta: number;
}

/**
 * ------------------
 * 台帳 reason の解釈
 * ------------------
 * game:種別:結果 の形なら分解して返し、game-admin: で始まれば admin を返す。
 * どちらでもない reason は null で、ゲーム戦績の集計対象から外れる。
 */
export function parseGameReason(
  reason: string,
): {game: string; outcome: string} | 'admin' | null {
  if (reason.startsWith('game-admin:')) return 'admin';
  const match = /^game:([a-z]+):(win|lose|draw|jackpot)$/.exec(reason);
  if (!match) return null;
  return {game: match[1]!, outcome: match[2]!};
}

function applyDelta(
  ctx: DbContext,
  guildId: string,
  userId: string,
  eventKey: string,
  delta: number,
  reason: string,
): number {
  const existing = getPointAccountRow(ctx, guildId, userId);
  const before = existing?.balance ?? 0;
  const after = before + delta;
  if (after < 0) {
    throw Object.assign(new Error('insufficient points'), {balance: before});
  }
  ctx
    .prepare(
      `INSERT INTO point_ledger(transaction_id, event_key, guild_id, user_id, delta, reason, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ctx.randomId('pt_'),
      eventKey,
      guildId,
      userId,
      delta,
      reason,
      ctx.now(),
    );
  if (existing) {
    ctx
      .prepare(
        'UPDATE point_accounts SET balance = ? WHERE guild_id = ? AND user_id = ?',
      )
      .run(after, guildId, userId);
  } else {
    ctx
      .prepare(
        'INSERT INTO point_accounts(guild_id, user_id, balance) VALUES(?, ?, ?)',
      )
      .run(guildId, userId, after);
  }
  return after;
}

/**
 * ------------------
 * ゲーム結果の精算
 * ------------------
 * 即時取引の中で台帳へ増減を記録し、口座残高と結果保存をまとめて更新する。
 * 同じ eventId の再実行は保存済みの精算を返し、残高が負になる精算は例外で巻き戻す。
 * game 名は英小文字のみ、delta は安全な整数に限る。
 */
export function settleGame(
  ctx: DbContext,
  args: {
    guildId: string;
    userId: string;
    eventId: string;
    game: string;
    outcome: GameOutcome;
    delta: number;
  },
): GameSettlement {
  const {guildId, userId, eventId, game, outcome, delta} = args;

  if (
    guildId === '' ||
    userId === '' ||
    eventId === '' ||
    !/^[a-z]+$/.test(game) ||
    !['win', 'lose', 'draw', 'jackpot'].includes(outcome) ||
    !Number.isSafeInteger(delta)
  ) {
    throw new Error('invalid game settlement parameters');
  }
  return writeTransaction(ctx, (): GameSettlement => {
    const saved = getStarFeatureAction(ctx, `game:${eventId}`);
    if (saved !== null) {
      assertSavedActionOwner(ctx, `game:${eventId}`, guildId, userId);
      const parsed = parseSavedJson(saved.result_json, 'game settlement');
      return {
        balance: savedNumber(parsed, 'balance', 'game settlement'),
        delta: savedNumber(parsed, 'delta', 'game settlement'),
      };
    }
    const balance = applyDelta(
      ctx,
      guildId,
      userId,
      `game:${eventId}`,
      delta,
      `game:${game}:${outcome}`,
    );
    const settlement: GameSettlement = {balance, delta};
    putStarFeatureAction(ctx, `game:${eventId}`, JSON.stringify(settlement));
    return settlement;
  });
}

/**
 * ------------------
 * 管理者によるポイント調整
 * ------------------
 * 即時取引の中で amount を増減し、調整前残高 before を含めた結果を保存して返す。
 * 同じ eventId の再実行は保存済み結果を返し、reason は200コードポイントまで台帳へ残す。
 * 残高が負になる調整は例外にし、口座が無いメンバーへの増額は口座を作って受ける。
 */
export function adjustGamePoints(
  ctx: DbContext,
  args: {
    guildId: string;
    userId: string;
    eventId: string;
    amount: number;
    reason: string;
  },
): GameSettlement & {before: number} {
  const {guildId, userId, eventId, amount, reason} = args;
  if (
    guildId === '' ||
    userId === '' ||
    eventId === '' ||
    !Number.isSafeInteger(amount)
  ) {
    throw new Error('invalid game point adjustment parameters');
  }
  return writeTransaction(ctx, (): GameSettlement & {before: number} => {
    const saved = getStarFeatureAction(ctx, `game-admin:${eventId}`);
    if (saved !== null) {
      assertSavedActionOwner(ctx, `game-admin:${eventId}`, guildId, userId);
      const parsed = parseSavedJson(saved.result_json, 'game point adjustment');
      return {
        balance: savedNumber(parsed, 'balance', 'game point adjustment'),
        delta: savedNumber(parsed, 'delta', 'game point adjustment'),
        before: savedNumber(parsed, 'before', 'game point adjustment'),
      };
    }
    const before = getPointBalance(ctx, guildId, userId);
    const balance = applyDelta(
      ctx,
      guildId,
      userId,
      `game-admin:${eventId}`,
      amount,
      `game-admin:${[...reason].slice(0, 200).join('')}`,
    );
    const result = {balance, delta: amount, before};
    putStarFeatureAction(ctx, `game-admin:${eventId}`, JSON.stringify(result));
    return result;
  });
}

/**
 * ------------------
 * メンバーのゲーム戦績
 * ------------------
 * 現在残高に、台帳から数えた対戦数・勝ち・負け・引き分けを添えた形である。
 * jackpot は勝ちに数え、管理者調整は対戦数へ含めない。
 */
export interface GameProfile {
  balance: number;
  games: number;
  wins: number;
  losses: number;
  draws: number;
}

/**
 * ------------------
 * ゲーム戦績の集計
 * ------------------
 * 対象メンバーの game: 系台帳を全件走査して勝敗を数え、残高は口座から取る。
 * 対戦記録が無いメンバーは全項目0で、残高だけが実値を返す。
 */
export function getGameProfile(
  ctx: DbContext,
  guildId: string,
  userId: string,
): GameProfile {
  const rows = ctx
    .prepare(
      "SELECT reason FROM point_ledger WHERE guild_id = ? AND user_id = ? AND reason LIKE 'game:%'",
    )
    .all(guildId, userId) as Array<{reason: string}>;
  const profile: GameProfile = {
    balance: getPointBalance(ctx, guildId, userId),
    games: 0,
    wins: 0,
    losses: 0,
    draws: 0,
  };
  for (const row of rows) {
    const parsed = parseGameReason(row.reason);
    if (parsed === null || parsed === 'admin') continue;
    profile.games++;
    if (parsed.outcome === 'win' || parsed.outcome === 'jackpot')
      profile.wins++;
    else if (parsed.outcome === 'lose') profile.losses++;
    else if (parsed.outcome === 'draw') profile.draws++;
  }
  return profile;
}

/**
 * ------------------
 * ランキング1件分
 * ------------------
 * メンバーの残高・対戦数・勝ち数を束ねた行で、口座のあるメンバーだけが現れる。
 */
export interface GameRankingRow {
  userId: string;
  balance: number;
  games: number;
  wins: number;
}

/**
 * ------------------
 * 残高ランキングの集計
 * ------------------
 * 対象サーバーの全口座へ台帳由来の対戦数と勝ち数を付け、残高・勝ち数・対戦数の順で並べ替える。
 * 件数は既定10・最大100へ丸め、対戦記録の無いメンバーは0件として残る。
 */
export function getGameRanking(
  ctx: DbContext,
  guildId: string,
  limit = 10,
): GameRankingRow[] {
  const accounts = listPointAccounts(ctx, guildId);
  const ledger = ctx
    .prepare(
      "SELECT user_id, reason FROM point_ledger WHERE guild_id = ? AND reason LIKE 'game:%'",
    )
    .all(guildId) as Array<{user_id: string; reason: string}>;
  const tally = new Map<string, {games: number; wins: number}>();
  for (const row of ledger) {
    const parsed = parseGameReason(row.reason);
    if (parsed === null || parsed === 'admin') continue;
    const entry = tally.get(row.user_id) ?? {games: 0, wins: 0};
    entry.games++;
    if (parsed.outcome === 'win' || parsed.outcome === 'jackpot') entry.wins++;
    tally.set(row.user_id, entry);
  }
  const rows: GameRankingRow[] = accounts.map(account => {
    const entry = tally.get(account.user_id) ?? {games: 0, wins: 0};
    return {
      userId: account.user_id,
      balance: account.balance,
      games: entry.games,
      wins: entry.wins,
    };
  });
  rows.sort(
    (a, b) => b.balance - a.balance || b.wins - a.wins || a.games - b.games,
  );
  return rows.slice(0, clampLimit(limit, 10, 100));
}

/**
 * ------------------
 * ゲーム台帳1件分の表示形
 * ------------------
 * 台帳行に解釈済みの game・outcome・adminReason を添えた形である。
 * 管理者調整は game が system、outcome が admin_adjustment になり、解釈できない行は両方 null になる。
 */
export interface GameLedgerEntry {
  userId: string;
  delta: number;
  reason: string;
  createdAt: string;
  game: string | null;
  outcome: string | null;
  adminReason: string | null;
}

/**
 * ------------------
 * ゲーム台帳の一覧
 * ------------------
 * game: と game-admin: の台帳を新しい順に返し、メンバーやゲーム種別で絞り込める。
 * game に system を渡すと管理者調整だけになり、種別名の LIKE 特殊文字は無害化する。
 * 件数は既定20・最大100へ丸める。
 */
export function listGameLedger(
  ctx: DbContext,
  guildId: string,
  filter: {
    userId?: string | undefined;
    game?: string | undefined;
    limit?: number;
  } = {},
): GameLedgerEntry[] {
  let sql =
    "SELECT user_id, delta, reason, created_at FROM point_ledger WHERE guild_id = ? AND (reason LIKE 'game:%' OR reason LIKE 'game-admin:%')";
  const params: Array<string | number> = [guildId];
  if (filter.userId) {
    sql += ' AND user_id = ?';
    params.push(filter.userId);
  }
  if (filter.game === 'system') {
    sql += " AND reason LIKE 'game-admin:%'";
  } else if (filter.game) {
    sql += " AND reason LIKE ? ESCAPE '\\'";
    params.push(`game:${escapeLikePattern(filter.game)}:%`);
  }
  sql += ' ORDER BY created_at DESC, transaction_id DESC LIMIT ?';
  params.push(clampLimit(filter.limit, 20, 100));
  const rows = ctx.prepare(sql).all(...params) as Array<{
    user_id: string;
    delta: number;
    reason: string;
    created_at: string;
  }>;
  return rows.map(row => {
    const parsed = parseGameReason(row.reason);
    return {
      userId: row.user_id,
      delta: row.delta,
      reason: row.reason,
      createdAt: row.created_at,
      game:
        parsed !== null && parsed !== 'admin'
          ? parsed.game
          : parsed === 'admin'
            ? 'system'
            : null,
      outcome:
        parsed !== null && parsed !== 'admin'
          ? parsed.outcome
          : parsed === 'admin'
            ? 'admin_adjustment'
            : null,
      adminReason:
        parsed === 'admin' ? row.reason.slice('game-admin:'.length) : null,
    };
  });
}

/**
 * ------------------
 * ゲーム種別ごとの統計
 * ------------------
 * 種別ごとの対戦数・勝ち・負け・引き分けと、delta の合計 points を持つ。
 */
export interface GameStatsRow {
  game: string;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  points: number;
}

/**
 * ------------------
 * サーバーのゲーム統計
 * ------------------
 * 全体の対戦数・参加メンバー数・delta 合計と、種別ごとの内訳を束ねる。
 * 管理者調整は全体にも内訳にも含めない。
 */
export interface GameStats {
  total: {games: number; users: number; points: number};
  byGame: GameStatsRow[];
}

/**
 * ------------------
 * ゲーム統計の集計
 * ------------------
 * 対象サーバーの game: 系台帳を全件走査し、種別ごとに数えて対戦数の降順で返す。
 * 記録が無ければ全体は全て0で、内訳は空配列になる。
 */
export function getGameStats(ctx: DbContext, guildId: string): GameStats {
  const rows = ctx
    .prepare(
      "SELECT user_id, delta, reason FROM point_ledger WHERE guild_id = ? AND reason LIKE 'game:%'",
    )
    .all(guildId) as Array<{user_id: string; delta: number; reason: string}>;
  const byGame = new Map<string, GameStatsRow>();
  const users = new Set<string>();
  let totalPoints = 0;
  let totalGames = 0;
  for (const row of rows) {
    const parsed = parseGameReason(row.reason);
    if (parsed === null || parsed === 'admin') continue;
    totalGames++;
    users.add(row.user_id);
    totalPoints += row.delta;
    let stat = byGame.get(parsed.game);
    if (!stat) {
      stat = {
        game: parsed.game,
        games: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        points: 0,
      };
      byGame.set(parsed.game, stat);
    }
    stat.games++;
    stat.points += row.delta;
    if (parsed.outcome === 'win' || parsed.outcome === 'jackpot') stat.wins++;
    else if (parsed.outcome === 'lose') stat.losses++;
    else if (parsed.outcome === 'draw') stat.draws++;
  }
  return {
    total: {games: totalGames, users: users.size, points: totalPoints},
    byGame: [...byGame.values()].sort((a, b) => b.games - a.games),
  };
}
