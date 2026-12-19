import type {DbContext} from './context.js';

/**
 * ------------------
 * 即時書き込み取引
 * ------------------
 * BEGIN IMMEDIATE 相当で書き込みロックを先に取り、fn の例外時は全体をロールバックする。
 * 読み取り後に書き込む競合を避けるため、残高や在庫を触る処理はこの境界の中で完結させる。
 */
export function writeTransaction<T>(ctx: DbContext, fn: () => T): T {
  return ctx.db.transaction(fn).immediate();
}

/**
 * ------------------
 * 取得件数上限の丸め
 * ------------------
 * limit が未指定・非有限なら fallback を返し、それ以外は1以上 max 以下へ切り詰める。
 * 小数は切り捨て、0や負数は1になる。
 */
export function clampLimit(
  limit: number | undefined,
  fallback: number,
  max: number,
): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.max(1, Math.min(Math.trunc(limit), max));
}

/**
 * ------------------
 * 必須文字列の検査
 * ------------------
 * 空白だけの値も未入力として例外にし、エラーメッセージには引数名だけを出す。
 */
export function requireNonEmpty(value: string, name: string): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} is required`);
  }
}

/**
 * ------------------
 * 安全な整数の検査
 * ------------------
 * Number.isSafeInteger を満たさない値を例外にし、金額や回数への小数・巨大数の混入を防ぐ。
 */
export function requireInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${name} must be an integer`);
  }
}

/**
 * ------------------
 * LIKE パターンの無害化
 * ------------------
 * バックスラッシュ・%・_ の前にバックスラッシュを置き、ESCAPE 指定と組み合わせて部分一致を防ぐ。
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, ch => `\\${ch}`);
}

/**
 * ------------------
 * 保存済み結果 JSON の復元
 * ------------------
 * 冪等再実行用に保存した結果文字列をオブジェクトとして復元する。
 * JSON として壊れている、または配列・null・プリミティブなら、保存データ破損として例外にする。
 */
export function parseSavedJson(
  json: string,
  what: string,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(`stored ${what} result is not valid JSON`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`stored ${what} result has an unexpected shape`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * ------------------
 * 保存済み結果からの数値取り出し
 * ------------------
 * 指定キーが有限数でなければ保存データ破損として例外にし、欠けた値を0で補わない。
 */
export function savedNumber(
  record: Record<string, unknown>,
  key: string,
  what: string,
): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`stored ${what} result is missing numeric field ${key}`);
  }
  return value;
}

/**
 * ------------------
 * 保存済み結果からの文字列取り出し
 * ------------------
 * 指定キーが文字列でなければ保存データ破損として例外にし、空文字列はそのまま返す。
 */
export function savedString(
  record: Record<string, unknown>,
  key: string,
  what: string,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw new Error(`stored ${what} result is missing string field ${key}`);
  }
  return value;
}

/**
 * ------------------
 * 保存済み結果からの真偽値取り出し
 * ------------------
 * 指定キーが真偽値でなければ保存データ破損として例外にし、truthy な値への読み替えはしない。
 */
export function savedBoolean(
  record: Record<string, unknown>,
  key: string,
  what: string,
): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') {
    throw new Error(`stored ${what} result is missing boolean field ${key}`);
  }
  return value;
}

/**
 * ------------------
 * 保存済み結果からの入れ子取り出し
 * ------------------
 * 指定キーが null でない非配列オブジェクトでなければ例外にし、内部項目の検査は呼び出し側に残す。
 */
export function savedRecord(
  record: Record<string, unknown>,
  key: string,
  what: string,
): Record<string, unknown> {
  const value = record[key];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`stored ${what} result is missing object field ${key}`);
  }
  return value as Record<string, unknown>;
}
