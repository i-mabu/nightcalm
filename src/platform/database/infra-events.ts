import type {DbContext} from './context.js';
import {formatUtcTimestamp} from './context.js';
import {
  clampLimit,
  requireInteger,
  requireNonEmpty,
  writeTransaction,
} from './shared.js';
import type {
  EventDeadLetterRow,
  EventInboxRow,
  GatewaySessionRow,
} from './rows.js';

/**
 * ------------------
 * Gateway セッションの現在値
 * ------------------
 * 再開用 URL とセッション ID、受信済み最大シーケンス、Bot 自身のユーザー ID の組である。
 * 空文字列は未取得、lastSequence の -1 は未受信を表す。
 */
export interface GatewaySession {
  botId: string;
  sessionId: string;
  resumeGatewayUrl: string;

  lastSequence: number;
  botUserId: string;
}

/**
 * ------------------
 * セッションの読み込み
 * ------------------
 * gateway_sessions の行を GatewaySession 形で返し、未登録の Bot は空値と -1 の初期状態になる。
 * null は返さないため、呼び出し側は空かどうかで初回接続を判断する。
 */
export function loadSession(ctx: DbContext, botId: string): GatewaySession {
  const row = ctx
    .prepare('SELECT * FROM gateway_sessions WHERE bot_id = ?')
    .get(botId) as GatewaySessionRow | undefined;
  if (row === undefined) {
    return {
      botId,
      sessionId: '',
      resumeGatewayUrl: '',
      lastSequence: -1,
      botUserId: '',
    };
  }
  return {
    botId: row.bot_id,
    sessionId: row.session_id,
    resumeGatewayUrl: row.resume_gateway_url,
    lastSequence: row.last_sequence,
    botUserId: row.bot_user_id,
  };
}

/**
 * ------------------
 * セッション行の参照
 * ------------------
 * gateway_sessions の生の行を返し、未登録なら null になる。updated_at が要る場合に使う。
 */
export function getGatewaySessionRow(
  ctx: DbContext,
  botId: string,
): GatewaySessionRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM gateway_sessions WHERE bot_id = ?')
      .get(botId) as GatewaySessionRow | undefined) ?? null
  );
}

/**
 * ------------------
 * セッションの初期化
 * ------------------
 * session_id と resume_gateway_url を空に、last_sequence を -1 へ戻す。行自体は消さない。
 * bot_user_id は残し、対象行が無くても例外にはならない。
 */
export function clearSession(ctx: DbContext, botId: string): void {
  ctx
    .prepare(
      "UPDATE gateway_sessions SET session_id = '', resume_gateway_url = '', last_sequence = -1, updated_at = ? WHERE bot_id = ?",
    )
    .run(ctx.now(), botId);
}

/**
 * ------------------
 * 受信箱へ入れるイベント
 * ------------------
 * eventId が一意キー、orderingKey が同順序グループ、payloadJson が本文の JSON 文字列である。
 * occurredAt は発生時刻で、受信時刻は保存時に別途刻む。
 */
export interface InboxEvent {
  eventId: string;
  correlationId: string;
  botId: string;
  sessionId: string;
  sequence: number;
  eventType: string;
  orderingKey: string;
  occurredAt: string;
  botUserId: string;
  payloadJson: string;
}

/**
 * ------------------
 * セッション更新とイベント受信の記録
 * ------------------
 * 即時取引の中で bots と gateway_sessions を upsert し、event があれば event_inbox へ pending で入れる。
 * 空文字列のセッション項目では既存値を消さず、last_sequence は大きい方を残して後退させない。
 * 同じ eventId の再受信は INSERT OR IGNORE で捨て、event が null ならセッション更新だけを行い、Bot の不一致・payload の JSON 不正・-1 未満のシーケンスは取引前に例外にする。
 */
export function recordDispatch(
  ctx: DbContext,
  session: GatewaySession,
  event: InboxEvent | null,
): void {
  requireNonEmpty(session.botId, 'bot_id');
  requireInteger(session.lastSequence, 'lastSequence');
  if (session.lastSequence < -1)
    throw new Error('lastSequence must be at least -1');
  if (event !== null) {
    requireNonEmpty(event.eventId, 'event_id');
    requireInteger(event.sequence, 'sequence');

    if (event.botId !== session.botId) {
      throw new Error('event bot_id does not match session bot_id');
    }
    try {
      JSON.parse(event.payloadJson);
    } catch {
      throw new Error('event payload must be valid JSON');
    }
  }
  writeTransaction(ctx, () => {
    ctx
      .prepare(
        `INSERT INTO bots(bot_id, display_name, application_id, bot_user_id) VALUES(?, ?, '', ?)
         ON CONFLICT(bot_id) DO UPDATE SET bot_user_id = CASE
           WHEN excluded.bot_user_id <> '' THEN excluded.bot_user_id ELSE bots.bot_user_id END`,
      )
      .run(session.botId, session.botId, session.botUserId);
    ctx
      .prepare(
        `INSERT INTO gateway_sessions(bot_id, session_id, resume_gateway_url, last_sequence, bot_user_id, updated_at)
         VALUES(?, ?, ?, ?, ?, ?)
         ON CONFLICT(bot_id) DO UPDATE SET
           session_id = CASE WHEN excluded.session_id <> '' THEN excluded.session_id ELSE gateway_sessions.session_id END,
           resume_gateway_url = CASE WHEN excluded.resume_gateway_url <> '' THEN excluded.resume_gateway_url ELSE gateway_sessions.resume_gateway_url END,
           last_sequence = MAX(gateway_sessions.last_sequence, excluded.last_sequence),
           bot_user_id = CASE WHEN excluded.bot_user_id <> '' THEN excluded.bot_user_id ELSE gateway_sessions.bot_user_id END,
           updated_at = excluded.updated_at`,
      )
      .run(
        session.botId,
        session.sessionId,
        session.resumeGatewayUrl,
        session.lastSequence,
        session.botUserId,
        ctx.now(),
      );
    if (event !== null) {
      ctx
        .prepare(
          `INSERT OR IGNORE INTO event_inbox(event_id, correlation_id, bot_id, session_id, sequence,
             event_type, ordering_key, occurred_at, received_at, bot_user_id, payload_json, status)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        )
        .run(
          event.eventId,
          event.correlationId,
          event.botId,
          event.sessionId,
          event.sequence,
          event.eventType,
          event.orderingKey,
          event.occurredAt,
          ctx.now(),
          event.botUserId,
          event.payloadJson,
        );
    }
  });
}

/**
 * ------------------
 * 受信イベント行の参照
 * ------------------
 * event_id で event_inbox を1行引き、無ければ null を返す。
 */
export function getEventInboxRow(
  ctx: DbContext,
  eventId: string,
): EventInboxRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM event_inbox WHERE event_id = ?')
      .get(eventId) as EventInboxRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 受信イベントの一覧
 * ------------------
 * 対象 Bot の行を受信時刻の降順に返し、status を渡すとその状態だけへ絞る。
 * 件数は既定100・最大1000へ丸める。
 */
export function listEventInbox(
  ctx: DbContext,
  botId: string,
  status?: string,
  limit = 100,
): EventInboxRow[] {
  if (status !== undefined) {
    return ctx
      .prepare(
        'SELECT * FROM event_inbox WHERE bot_id = ? AND status = ? ORDER BY received_at DESC LIMIT ?',
      )
      .all(botId, status, clampLimit(limit, 100, 1000)) as EventInboxRow[];
  }
  return ctx
    .prepare(
      'SELECT * FROM event_inbox WHERE bot_id = ? ORDER BY received_at DESC LIMIT ?',
    )
    .all(botId, clampLimit(limit, 100, 1000)) as EventInboxRow[];
}

/**
 * ------------------
 * 確保済みイベント
 * ------------------
 * 確保後の行と leaseToken、今回を含めた試行回数の組である。
 * ack / nack にはこの leaseToken が必要で、期限切れ後に再確保されると古いトークンは無効になる。
 */
export interface ClaimedEvent {
  event: EventInboxRow;
  leaseToken: string;
  attempts: number;
}

/**
 * ------------------
 * 処理対象イベントの確保
 * ------------------
 * 即時取引の中で、リース切れかつ試行上限到達の processing 行をデッドレターへ移してから1件を選ぶ。
 * 候補は not_before とリース期限を過ぎ、試行上限未満で、同 orderingKey の先行未完了が無いものに限る。
 * INTERACTION_CREATE を優先し次に受信順で選び、候補が無ければ null を返し、確保時は attempts を1増やして leaseSeconds 後の期限と新しいトークンを刻む。
 */
export function claimEvent(
  ctx: DbContext,
  args: {
    botId: string;
    instanceId: string;
    leaseSeconds: number;
    maxAttempts: number;
  },
): ClaimedEvent | null {
  const {botId, instanceId, leaseSeconds, maxAttempts} = args;
  requireNonEmpty(botId, 'bot_id');
  requireNonEmpty(instanceId, 'instance_id');
  if (!Number.isFinite(leaseSeconds) || leaseSeconds <= 0) {
    throw new Error('leaseSeconds must be positive');
  }
  requireInteger(maxAttempts, 'maxAttempts');
  if (maxAttempts < 1) throw new Error('maxAttempts must be at least 1');
  return writeTransaction(ctx, (): ClaimedEvent | null => {
    const nowDate = ctx.nowDate();
    const nstr = formatUtcTimestamp(nowDate);
    const until = formatUtcTimestamp(
      new Date(nowDate.getTime() + leaseSeconds * 1000),
    );
    ctx
      .prepare(
        `INSERT OR REPLACE INTO event_dead_letters(event_id, bot_id, event_type, reason, attempts, payload_json, created_at)
         SELECT event_id, bot_id, event_type, 'lease expired beyond retry limit', attempts, payload_json, ?
         FROM event_inbox
         WHERE bot_id = ? AND status = 'processing' AND lease_until <= ? AND attempts >= ?`,
      )
      .run(nstr, botId, nstr, maxAttempts);
    ctx
      .prepare(
        `UPDATE event_inbox SET status = 'dead', lease_until = NULL, lease_owner = NULL,
           lease_token = NULL, last_error = 'lease expired beyond retry limit'
         WHERE bot_id = ? AND status = 'processing' AND lease_until <= ? AND attempts >= ?`,
      )
      .run(botId, nstr, maxAttempts);
    const row = ctx
      .prepare(
        `SELECT e.* FROM event_inbox e
         WHERE e.bot_id = ? AND e.status IN ('pending', 'processing')
           AND (e.not_before IS NULL OR e.not_before <= ?)
           AND (e.lease_until IS NULL OR e.lease_until <= ?)
           AND e.attempts < ?
           AND NOT EXISTS (
             SELECT 1 FROM event_inbox p
             WHERE p.bot_id = e.bot_id AND p.ordering_key = e.ordering_key
               AND p.status NOT IN ('acked', 'dead')
               AND (p.received_at < e.received_at
                 OR (p.received_at = e.received_at AND p.event_id < e.event_id)))
         ORDER BY CASE WHEN e.event_type = 'INTERACTION_CREATE' THEN 0 ELSE 1 END,
           e.received_at, e.event_id
         LIMIT 1`,
      )
      .get(botId, nstr, nstr, maxAttempts) as EventInboxRow | undefined;
    if (row === undefined) return null;
    const token = ctx.randomId('lease_');
    ctx
      .prepare(
        `UPDATE event_inbox SET status = 'processing', attempts = attempts + 1,
           lease_until = ?, lease_owner = ?, lease_token = ?, not_before = NULL
         WHERE event_id = ?`,
      )
      .run(until, instanceId, token, row.event_id);
    const claimed = getEventInboxRow(ctx, row.event_id);
    if (claimed === null) throw new Error('claimed event disappeared');
    return {event: claimed, leaseToken: token, attempts: row.attempts + 1};
  });
}

/**
 * ------------------
 * イベント処理完了の記録
 * ------------------
 * leaseToken が一致する processing 行だけを acked へ移し、リース情報を消す。
 * 一致する行が無ければ、期限切れか他ワーカーの確保として例外にする。
 */
export function ackEvent(
  ctx: DbContext,
  botId: string,
  eventId: string,
  token: string,
): void {
  const result = ctx
    .prepare(
      `UPDATE event_inbox SET status = 'acked', lease_until = NULL, lease_owner = NULL,
         lease_token = NULL, last_error = NULL
       WHERE bot_id = ? AND event_id = ? AND status = 'processing' AND lease_token = ?`,
    )
    .run(botId, eventId, token);
  if (result.changes === 0) {
    throw new Error(
      'event lease is missing, expired or owned by another worker',
    );
  }
}

/**
 * ------------------
 * イベント処理失敗の記録
 * ------------------
 * 即時取引の中で leaseToken の一致を確認し、試行上限到達ならデッドレターへ移して dead にする。
 * 上限未満なら pending へ戻し、2の attempts 乗秒（最大256秒）の遅延後に再試行可能にする。
 * トークンが一致しなければ例外にし、行は変更しない。
 */
export function nackEvent(
  ctx: DbContext,
  args: {
    botId: string;
    eventId: string;
    token: string;
    reason: string;
    maxAttempts: number;
  },
): void {
  const {botId, eventId, token, reason, maxAttempts} = args;
  requireInteger(maxAttempts, 'maxAttempts');
  if (maxAttempts < 1) throw new Error('maxAttempts must be at least 1');
  writeTransaction(ctx, () => {
    const row = ctx
      .prepare(
        `SELECT bot_id, event_type, payload_json, attempts FROM event_inbox
         WHERE bot_id = ? AND event_id = ? AND status = 'processing' AND lease_token = ?`,
      )
      .get(botId, eventId, token) as
      | Pick<
          EventInboxRow,
          'bot_id' | 'event_type' | 'payload_json' | 'attempts'
        >
      | undefined;
    if (row === undefined) {
      throw new Error(
        'event lease is missing, expired or owned by another worker',
      );
    }
    if (row.attempts >= maxAttempts) {
      ctx
        .prepare(
          `INSERT OR REPLACE INTO event_dead_letters(event_id, bot_id, event_type, reason, attempts, payload_json, created_at)
           VALUES(?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          row.bot_id,
          row.event_type,
          reason,
          row.attempts,
          row.payload_json,
          ctx.now(),
        );
      ctx
        .prepare(
          `UPDATE event_inbox SET status = 'dead', lease_until = NULL, lease_owner = NULL,
             lease_token = NULL, last_error = ? WHERE bot_id = ? AND event_id = ?`,
        )
        .run(reason, botId, eventId);
    } else {
      const delaySeconds = 2 ** Math.min(row.attempts, 8);
      const notBefore = formatUtcTimestamp(
        new Date(ctx.nowDate().getTime() + delaySeconds * 1000),
      );
      ctx
        .prepare(
          `UPDATE event_inbox SET status = 'pending', not_before = ?, lease_until = NULL,
             lease_owner = NULL, lease_token = NULL, last_error = ?
           WHERE bot_id = ? AND event_id = ?`,
        )
        .run(notBefore, reason, botId, eventId);
    }
  });
}

/**
 * ------------------
 * デッドレター行の参照
 * ------------------
 * event_id で event_dead_letters を1行引き、無ければ null を返す。
 */
export function getEventDeadLetter(
  ctx: DbContext,
  eventId: string,
): EventDeadLetterRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM event_dead_letters WHERE event_id = ?')
      .get(eventId) as EventDeadLetterRow | undefined) ?? null
  );
}

/**
 * ------------------
 * デッドレターの一覧
 * ------------------
 * 作成時刻の降順に返し、botId を渡すとその Bot の分だけへ絞る。
 * 件数は既定1000・最大10000へ丸める。
 */
export function listEventDeadLetters(
  ctx: DbContext,
  botId?: string,
  limit = 1000,
): EventDeadLetterRow[] {
  const capped = clampLimit(limit, 1000, 10000);
  if (botId !== undefined) {
    return ctx
      .prepare(
        'SELECT * FROM event_dead_letters WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?',
      )
      .all(botId, capped) as EventDeadLetterRow[];
  }
  return ctx
    .prepare(
      'SELECT * FROM event_dead_letters ORDER BY created_at DESC LIMIT ?',
    )
    .all(capped) as EventDeadLetterRow[];
}

/**
 * ------------------
 * デッドレターへの直接投入
 * ------------------
 * event_id 主キーで upsert し、既存行は理由・試行回数・本文ごと置き換える。
 * created_at は呼び出し側でなく保存時刻を刻む。
 */
export function insertEventDeadLetter(
  ctx: DbContext,
  letter: Omit<EventDeadLetterRow, 'created_at'>,
): void {
  ctx
    .prepare(
      `INSERT OR REPLACE INTO event_dead_letters(event_id, bot_id, event_type, reason, attempts, payload_json, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      letter.event_id,
      letter.bot_id,
      letter.event_type,
      letter.reason,
      letter.attempts,
      letter.payload_json,
      ctx.now(),
    );
}

/**
 * ------------------
 * 期限切れイベントの整理
 * ------------------
 * 保持期限を過ぎた event_inbox を500件ずつの即時取引で消し、未完了だった分は先にデッドレターへ退避する。
 * 古いデッドレターの payload_json は空オブジェクトへ潰し、期限切れの冪等キーも消す。
 * 戻り値は event_inbox から消した総件数で、retentionHours が1未満なら例外にする。
 */
export function pruneExpiredEvents(
  ctx: DbContext,
  retentionHours: number,
): number {
  if (!Number.isFinite(retentionHours) || retentionHours < 1) {
    throw new Error('event retention must be at least one hour');
  }
  const cutoff = formatUtcTimestamp(
    new Date(ctx.nowDate().getTime() - retentionHours * 3_600_000),
  );

  const BATCH = 500;
  let totalDeleted = 0;
  for (;;) {
    const deleted = writeTransaction(ctx, (): number => {
      ctx
        .prepare(
          `INSERT OR IGNORE INTO event_dead_letters(event_id, bot_id, event_type, reason, attempts, payload_json, created_at)
           SELECT event_id, bot_id, event_type,
             'event expired before processing/ACK by payload retention policy',
             attempts, payload_json, received_at
           FROM event_inbox
           WHERE status IN ('pending', 'processing')
             AND event_id IN (
               SELECT event_id FROM event_inbox WHERE received_at < ?
               ORDER BY received_at LIMIT ?)`,
        )
        .run(cutoff, BATCH);
      return ctx
        .prepare(
          `DELETE FROM event_inbox WHERE event_id IN (
             SELECT event_id FROM event_inbox WHERE received_at < ?
             ORDER BY received_at LIMIT ?)`,
        )
        .run(cutoff, BATCH).changes;
    });
    totalDeleted += deleted;
    if (deleted < BATCH) break;
  }
  writeTransaction(ctx, () => {
    ctx
      .prepare(
        "UPDATE event_dead_letters SET payload_json = '{}' WHERE created_at < ? AND payload_json <> '{}'",
      )
      .run(cutoff);

    ctx
      .prepare('DELETE FROM event_idempotency_keys WHERE expires_at < ?')
      .run(ctx.now());
  });
  return totalDeleted;
}
