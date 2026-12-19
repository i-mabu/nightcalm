import type {DbContext} from './context.js';
import {requireInteger, requireNonEmpty} from './shared.js';

/**
 * ------------------
 * サイト通知カーソルの読み取り
 * ------------------
 * kind ごとの最終処理 ID を返し、未登録の kind は null で「まだ何も処理していない」を表す。
 * kind が空白だけなら例外にする。
 */
export function getSiteNotifyCursor(
  ctx: DbContext,
  kind: string,
): number | null {
  requireNonEmpty(kind, 'kind');
  const row = ctx
    .prepare('SELECT last_id FROM site_notify_cursors WHERE kind = ?')
    .get(kind) as {last_id: number} | undefined;
  return row === undefined ? null : row.last_id;
}

/**
 * ------------------
 * サイト通知カーソルの前進
 * ------------------
 * 既存値と新しい lastId の大きい方を残す単調更新で、古い値の書き戻しではカーソルが戻らない。
 * updated_at は値が進まなかった場合も現在時刻へ更新する。負の lastId は例外にする。
 */
export function setSiteNotifyCursor(
  ctx: DbContext,
  kind: string,
  lastId: number,
): void {
  requireNonEmpty(kind, 'kind');
  requireInteger(lastId, 'lastId');
  if (lastId < 0) throw new Error('lastId must not be negative');
  ctx
    .prepare(
      `INSERT INTO site_notify_cursors (kind, last_id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(kind) DO UPDATE SET
         last_id = MAX(site_notify_cursors.last_id, excluded.last_id),
         updated_at = excluded.updated_at`,
    )
    .run(kind, lastId, ctx.now());
}
