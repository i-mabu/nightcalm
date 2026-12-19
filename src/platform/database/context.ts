import {randomBytes, randomInt as cryptoRandomInt} from 'node:crypto';
import type Database from 'better-sqlite3';

/**
 * ------------------
 * UTC 時刻文字列への整形
 * ------------------
 * Date をミリ秒精度のまま末尾へ 000000 を足した固定幅 UTC 文字列にし、文字列比較で時刻順になる形へ揃える。
 * 無効な Date は例外にし、DB へ壊れた時刻文字列を書かせない。
 */
export function formatUtcTimestamp(value: Date): string {
  if (Number.isNaN(value.getTime()))
    throw new Error('invalid date for timestamp formatting');
  return `${value.toISOString().slice(0, 23)}000000Z`;
}

/**
 * ------------------
 * 保存処理へ渡す実行文脈
 * ------------------
 * 接続本体に加え、現在時刻・ランダム ID・乱数・プリペアドステートメント取得を束ねる。
 * prepare は SQL 文字列をキーにキャッシュし、上限到達時は全消去してから作り直す。
 * randomInt は 0 以上 max 未満を返し、範囲外を返す差し替え実装は例外で弾く。
 */
export interface DbContext {
  db: Database.Database;

  now: () => string;

  nowDate: () => Date;

  randomId: (prefix: string) => string;

  randomInt: (max: number) => number;

  prepare: (sql: string) => Database.Statement;
}

/**
 * ------------------
 * 文脈の差し替え口
 * ------------------
 * 時計と乱数生成をテストから固定するための任意フックで、未指定なら実時刻と暗号論的乱数を使う。
 */
export interface DbHooks {
  clock?: () => Date;

  randomId?: (prefix: string) => string;

  randomInt?: (max: number) => number;
}

const STATEMENT_CACHE_LIMIT = 256;

/**
 * ------------------
 * 実行文脈の構築
 * ------------------
 * hooks を補完して DbContext を作る。ステートメントキャッシュは文脈ごとに独立する。
 * randomId の既定は接頭辞＋16バイトの16進数で、衝突回避はこの乱数長に依存する。
 */
export function createContext(
  db: Database.Database,
  hooks: DbHooks = {},
): DbContext {
  const clock = hooks.clock ?? (() => new Date());
  const rawRandomInt =
    hooks.randomInt ?? ((max: number) => cryptoRandomInt(max));
  const statements = new Map<string, Database.Statement>();
  return {
    db,
    now: () => formatUtcTimestamp(clock()),
    nowDate: clock,
    randomId:
      hooks.randomId ??
      ((prefix: string) => prefix + randomBytes(16).toString('hex')),

    randomInt: (max: number) => {
      if (!Number.isSafeInteger(max) || max < 1) {
        throw new Error('randomInt max must be a positive integer');
      }
      const value = rawRandomInt(max);
      if (!Number.isSafeInteger(value) || value < 0 || value >= max) {
        throw new Error('randomInt returned a value out of range');
      }
      return value;
    },
    prepare: (sql: string) => {
      const cached = statements.get(sql);
      if (cached !== undefined) return cached;
      if (statements.size >= STATEMENT_CACHE_LIMIT) statements.clear();
      const statement = db.prepare(sql);
      statements.set(sql, statement);
      return statement;
    },
  };
}
