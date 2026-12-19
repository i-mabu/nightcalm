import type {DbContext} from './context.js';
import {requireNonEmpty, writeTransaction} from './shared.js';
import type {
  DiscordOperationRow,
  EventIdempotencyKeyRow,
  WorkerInstanceRow,
} from './rows.js';

/**
 * ------------------
 * ワーカーの識別情報
 * ------------------
 * workerId がワーカー種別、role が役割、botId が担当 Bot を表す。
 * 実体ごとの instanceId は登録時に別途渡し、この型には含めない。
 */
export interface WorkerIdentity {
  workerId: string;
  role: string;
  botId: string;
}

/**
 * ------------------
 * ワーカー実体の登録
 * ------------------
 * 即時取引の中で既存登録と照合し、同じ instanceId が別 workerId / botId のものなら例外にする。
 * 再登録では role と last_heartbeat を更新して online へ戻し、started_at は初回値を保つ。
 */
export function registerWorker(
  ctx: DbContext,
  instanceId: string,
  worker: WorkerIdentity,
): void {
  requireNonEmpty(instanceId, 'instance_id');
  requireNonEmpty(worker.workerId, 'worker_id');
  requireNonEmpty(worker.botId, 'bot_id');

  writeTransaction(ctx, () => {
    const existing = ctx
      .prepare(
        'SELECT worker_id, bot_id FROM worker_instances WHERE instance_id = ?',
      )
      .get(instanceId) as
      Pick<WorkerInstanceRow, 'worker_id' | 'bot_id'> | undefined;
    if (
      existing !== undefined &&
      (existing.worker_id !== worker.workerId ||
        existing.bot_id !== worker.botId)
    ) {
      throw new Error(
        'worker instance id is already registered to another worker',
      );
    }
    const stamp = ctx.now();
    ctx
      .prepare(
        `INSERT INTO worker_instances(instance_id, worker_id, role, bot_id, started_at, last_heartbeat, status)
         VALUES(?, ?, ?, ?, ?, ?, 'online')
         ON CONFLICT(instance_id) DO UPDATE SET role = excluded.role,
           last_heartbeat = excluded.last_heartbeat, status = 'online'`,
      )
      .run(
        instanceId,
        worker.workerId,
        worker.role,
        worker.botId,
        stamp,
        stamp,
      );
  });
}

/**
 * ------------------
 * ワーカー登録の判定
 * ------------------
 * instanceId・workerId・botId が一致し、かつ status が online の行がある場合だけ true になる。
 */
export function isWorkerRegistered(
  ctx: DbContext,
  instanceId: string,
  workerId: string,
  botId: string,
): boolean {
  const row = ctx
    .prepare(
      `SELECT COUNT(*) AS count FROM worker_instances
       WHERE instance_id = ? AND worker_id = ? AND bot_id = ? AND status = 'online'`,
    )
    .get(instanceId, workerId, botId) as {count: number};
  return row.count === 1;
}

/**
 * ------------------
 * 生存時刻の更新
 * ------------------
 * 識別情報が一致する行の last_heartbeat を現在時刻へ進め、status を online にする。
 * 一致する行が無ければ未登録として例外にし、暗黙の登録はしない。
 */
export function heartbeat(
  ctx: DbContext,
  instanceId: string,
  workerId: string,
  botId: string,
): void {
  const result = ctx
    .prepare(
      `UPDATE worker_instances SET last_heartbeat = ?, status = 'online'
       WHERE instance_id = ? AND worker_id = ? AND bot_id = ?`,
    )
    .run(ctx.now(), instanceId, workerId, botId);
  if (result.changes === 0) {
    throw new Error('worker instance is not registered for this identity');
  }
}

/**
 * ------------------
 * Bot ごとの最新生存時刻
 * ------------------
 * online の行だけを bot_id でまとめ、最大の last_heartbeat を Map で返す。
 * online の実体が無い Bot はキー自体が現れない。
 */
export function latestWorkerHeartbeats(ctx: DbContext): Map<string, string> {
  const rows = ctx
    .prepare(
      `SELECT bot_id, MAX(last_heartbeat) AS last_heartbeat FROM worker_instances
       WHERE status = 'online' GROUP BY bot_id`,
    )
    .all() as Array<Pick<WorkerInstanceRow, 'bot_id' | 'last_heartbeat'>>;
  return new Map(rows.map(row => [row.bot_id, row.last_heartbeat]));
}

/**
 * ------------------
 * ワーカー実体行の参照
 * ------------------
 * instance_id で worker_instances を1行引き、無ければ null を返す。
 */
export function getWorkerInstance(
  ctx: DbContext,
  instanceId: string,
): WorkerInstanceRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM worker_instances WHERE instance_id = ?')
      .get(instanceId) as WorkerInstanceRow | undefined) ?? null
  );
}

/**
 * ------------------
 * ワーカー実体の一覧
 * ------------------
 * worker_instances の全行を instance_id 昇順で、停止済みも含めて返す。
 */
export function listWorkerInstances(ctx: DbContext): WorkerInstanceRow[] {
  return ctx
    .prepare('SELECT * FROM worker_instances ORDER BY instance_id')
    .all() as WorkerInstanceRow[];
}

/**
 * ------------------
 * 操作記録の先行作成
 * ------------------
 * discord_operations へ pending で入れ、新規に作れた場合だけ true を返す。
 * 同じ operation_id が既にあれば何も変えず false になり、二重実行の判定に使える。
 */
export function createOperation(
  ctx: DbContext,
  id: string,
  botId: string,
  operation: string,
): boolean {
  const stamp = ctx.now();
  const result = ctx
    .prepare(
      `INSERT OR IGNORE INTO discord_operations(operation_id, bot_id, operation, status, created_at, updated_at)
       VALUES(?, ?, ?, 'pending', ?, ?)`,
    )
    .run(id, botId, operation, stamp, stamp);
  return result.changes === 1;
}

/**
 * ------------------
 * 操作結果の参照
 * ------------------
 * operation_id・botId・operation の全てが一致する行の status と responseRef を返す。
 * response_ref が null の行は空文字列へ寄せ、行自体が無ければ null を返す。
 */
export function getOperationResult(
  ctx: DbContext,
  id: string,
  botId: string,
  operation: string,
): {status: string; responseRef: string} | null {
  const row = ctx
    .prepare(
      `SELECT status, COALESCE(response_ref, '') AS response_ref FROM discord_operations
       WHERE operation_id = ? AND bot_id = ? AND operation = ?`,
    )
    .get(id, botId, operation) as
    Pick<DiscordOperationRow, 'status' | 'response_ref'> | undefined;
  if (row === undefined) return null;
  return {status: row.status, responseRef: row.response_ref ?? ''};
}

/**
 * ------------------
 * 操作記録行の参照
 * ------------------
 * operation_id だけで discord_operations を引き、無ければ null を返す。
 */
export function getOperation(
  ctx: DbContext,
  operationId: string,
): DiscordOperationRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM discord_operations WHERE operation_id = ?')
      .get(operationId) as DiscordOperationRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 操作記録の結果書き込み
 * ------------------
 * 行が無ければ作り、あれば status・response_ref・error_message を上書きする upsert である。
 * 既存行の botId や operation が違う場合は更新せず、ID の衝突として例外にする。
 */
export function updateOperation(
  ctx: DbContext,
  args: {
    id: string;
    botId: string;
    operation: string;
    status: string;
    responseRef: string;
    errorMessage: string;
  },
): void {
  const stamp = ctx.now();
  const result = ctx
    .prepare(
      `INSERT INTO discord_operations(operation_id, bot_id, operation, status, response_ref, error_message, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(operation_id) DO UPDATE SET status = excluded.status,
         response_ref = excluded.response_ref, error_message = excluded.error_message,
         updated_at = excluded.updated_at
       WHERE discord_operations.bot_id = excluded.bot_id
         AND discord_operations.operation = excluded.operation`,
    )
    .run(
      args.id,
      args.botId,
      args.operation,
      args.status,
      args.responseRef,
      args.errorMessage,
      stamp,
      stamp,
    );

  if (result.changes === 0) {
    throw new Error(
      'operation id is already registered to another bot or operation',
    );
  }
}

/**
 * ------------------
 * 冪等キーの保存
 * ------------------
 * (handler_key, idempotency_key) 主キーで upsert し、再保存では expires_at だけを延ばす。
 * created_at は初回値を保ち、expiresAt が時刻として読めなければ例外にする。
 */
export function putEventIdempotencyKey(
  ctx: DbContext,
  handlerKey: string,
  idempotencyKey: string,
  expiresAt: string,
): void {
  if (Number.isNaN(Date.parse(expiresAt))) {
    throw new Error('expiresAt must be a valid timestamp');
  }
  ctx
    .prepare(
      `INSERT INTO event_idempotency_keys(handler_key, idempotency_key, expires_at, created_at)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(handler_key, idempotency_key) DO UPDATE SET expires_at = excluded.expires_at`,
    )
    .run(handlerKey, idempotencyKey, expiresAt, ctx.now());
}

/**
 * ------------------
 * 冪等キーの有効判定
 * ------------------
 * 期限が現在時刻より先のキーがある場合だけ true になり、期限切れの行は無いものとして扱う。
 */
export function hasEventIdempotencyKey(
  ctx: DbContext,
  handlerKey: string,
  idempotencyKey: string,
): boolean {
  const row = ctx
    .prepare(
      `SELECT COUNT(*) AS count FROM event_idempotency_keys
       WHERE handler_key = ? AND idempotency_key = ? AND expires_at > ?`,
    )
    .get(handlerKey, idempotencyKey, ctx.now()) as {count: number};
  return row.count > 0;
}

/**
 * ------------------
 * 冪等キーの一覧
 * ------------------
 * 期限切れも含め全行を handler_key、idempotency_key の順で返す。
 */
export function listEventIdempotencyKeys(
  ctx: DbContext,
): EventIdempotencyKeyRow[] {
  return ctx
    .prepare(
      'SELECT * FROM event_idempotency_keys ORDER BY handler_key, idempotency_key',
    )
    .all() as EventIdempotencyKeyRow[];
}

/**
 * ------------------
 * 期限切れ冪等キーの削除
 * ------------------
 * expires_at が現在時刻より前の行を消し、消した件数を返す。
 */
export function deleteExpiredEventIdempotencyKeys(ctx: DbContext): number {
  const result = ctx
    .prepare('DELETE FROM event_idempotency_keys WHERE expires_at < ?')
    .run(ctx.now());
  return result.changes;
}
