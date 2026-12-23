import {logger} from '../../platform/logger.js';

/**
 * 💓 heartbeat 送信間隔
 * サイト側の判定閾値（最終受信から3分）に対して十分短い60秒とする。
 */
export const HEARTBEAT_INTERVAL_MS = 60_000;

const FETCH_TIMEOUT_MS = 15_000;

/**
 * 💓 heartbeat 送信の依存口
 * baseUrl か secret が null なら送信しない。isReady は Discord へ接続できて
 * いる間だけ true を返し、切断中は送信を止める。fetchFn とタイマーは
 * テスト用に差し替えられる。
 */
export interface HeartbeatDeps {
  botId: string;

  baseUrl: string | null;

  secret: string | null;

  isReady: () => boolean;

  fetchFn?: typeof fetch;

  intervalMs?: number;

  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
}

/**
 * 💓 heartbeat 1回の送信
 * ベースURL配下 /api/integration/heartbeat へ Bot 識別子を Bearer 認証で
 * POST する。リダイレクトは追わず、15秒で打ち切り、2xx 以外は例外にする。
 */
export async function sendHeartbeat(
  baseUrl: string,
  secret: string,
  botId: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error('サイト連携APIのベースURLが不正です');
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    throw new Error('サイト連携APIのベースURLが不正です');
  }
  const url = new URL(
    `${base.pathname.replace(/\/+$/, '')}/api/integration/heartbeat`,
    base.origin,
  );
  const res = await fetchFn(url.toString(), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${secret}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({bot: botId}),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'error',
  });
  if (!res.ok) {
    throw new Error(
      `heartbeat送信先がエラー（HTTP ${res.status}）を返しました`,
    );
  }
}

/**
 * 💓 heartbeat の定期送信
 * start は即時1回送ってから間隔実行へ移り、二重開始は無視する。
 * 未設定（baseUrl / secret のどちらかが null）なら何もしない。
 * 切断中（isReady が false）はその回を送らず、失敗は連続回数つきで
 * 記録するだけにして Bot を落とさない。タイマーは unref する。
 */
export class HeartbeatSender {
  private timer: unknown = null;
  private running = false;
  private stopped = false;
  private consecutiveFailures = 0;
  private readonly intervalMs: number;
  private readonly setIntervalFn: (fn: () => void, ms: number) => unknown;
  private readonly clearIntervalFn: (handle: unknown) => void;

  constructor(private readonly deps: HeartbeatDeps) {
    const interval = deps.intervalMs;
    this.intervalMs =
      interval !== undefined && Number.isFinite(interval) && interval >= 1000
        ? interval
        : HEARTBEAT_INTERVAL_MS;
    this.setIntervalFn =
      deps.setIntervalFn ??
      ((fn, ms) => {
        const timer = setInterval(fn, ms);
        timer.unref?.();
        return timer;
      });
    this.clearIntervalFn =
      deps.clearIntervalFn ??
      (handle => clearInterval(handle as ReturnType<typeof setInterval>));
  }

  get enabled(): boolean {
    return this.deps.baseUrl !== null && this.deps.secret !== null;
  }

  start(): void {
    if (this.timer !== null || !this.enabled) return;
    this.stopped = false;
    void this.tick();
    this.timer = this.setIntervalFn(() => void this.tick(), this.intervalMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.running || this.stopped || !this.enabled) return;
    if (!this.deps.isReady()) return;
    this.running = true;
    try {
      await sendHeartbeat(
        this.deps.baseUrl!,
        this.deps.secret!,
        this.deps.botId,
        this.deps.fetchFn,
      );
      if (this.consecutiveFailures > 0) {
        logger.info('heartbeat_recovered', {
          bot_id: this.deps.botId,
          consecutive_failures: this.consecutiveFailures,
        });
        this.consecutiveFailures = 0;
      }
    } catch (error) {
      this.consecutiveFailures += 1;
      const fields = {
        bot_id: this.deps.botId,
        consecutive_failures: this.consecutiveFailures,
        error,
      };
      if (this.consecutiveFailures === 1) {
        logger.warn('heartbeat_failed', fields);
      } else {
        logger.debug('heartbeat_failed', fields);
      }
    } finally {
      this.running = false;
    }
  }
}
