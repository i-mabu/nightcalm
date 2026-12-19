import {logger} from './logger.js';

/**
 * ------------------
 * ヘルス監視の依存
 * ------------------
 * ping が例外を投げたら失敗とみなし、presence.setFailed で表示状態へ反映する。
 * intervalMs の既定は30秒、failureThreshold の既定は2回で、タイマー関数はテスト用に差し替えられる。
 */
export interface HealthMonitorDeps {
  botId: string;

  ping: () => void;

  presence: {setFailed(failed: boolean): void};

  intervalMs?: number;

  failureThreshold?: number;

  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
}

function positiveFinite(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(
      `HealthMonitorの${name}を読み込めませんでした。正の有限数で指定してください：${value}`,
    );
  }
  return value;
}

/**
 * ------------------
 * 定期 ping による稼働監視
 * ------------------
 * 連続失敗が閾値に達したら failed 状態へ移し、次に ping が成功したら復旧として扱う。
 * start / stop は多重呼び出しに耐え、stop は連続失敗回数を戻すが failed 状態そのものは変えない。
 * presence 更新の失敗はログに残して次回 check で再試行し、状態遷移のログは反映成功後にだけ出す。
 */
export class HealthMonitor {
  private readonly intervalMs: number;
  private readonly failureThreshold: number;
  private readonly setIntervalFn: (fn: () => void, ms: number) => unknown;
  private readonly clearIntervalFn: (handle: unknown) => void;
  private timer: unknown = null;

  private running = false;
  private consecutiveFailures = 0;

  private failed = false;
  private appliedFailed = false;

  constructor(private readonly deps: HealthMonitorDeps) {
    this.intervalMs = positiveFinite(deps.intervalMs, 30_000, 'intervalMs');
    this.failureThreshold = Math.max(
      1,
      Math.floor(positiveFinite(deps.failureThreshold, 2, 'failureThreshold')),
    );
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

  start(): void {
    if (this.running) return;
    this.timer = this.setIntervalFn(() => this.check(), this.intervalMs);
    this.running = true;
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    try {
      this.clearIntervalFn(this.timer);
    } finally {
      this.timer = null;
      this.consecutiveFailures = 0;
    }
  }

  get isFailed(): boolean {
    return this.failed;
  }

  private applyFailedState(error?: unknown): void {
    if (this.appliedFailed === this.failed) return;
    try {
      this.deps.presence.setFailed(this.failed);
    } catch (applyError) {
      logger.error('health_presence_update_failed', {
        bot_id: this.deps.botId,
        failed: this.failed,
        error: applyError,
      });
      return;
    }
    this.appliedFailed = this.failed;
    if (this.failed) {
      logger.error('health_failure_detected', {
        bot_id: this.deps.botId,
        consecutive_failures: this.consecutiveFailures,
        ...(error === undefined ? {} : {error}),
      });
    } else {
      logger.info('health_recovered', {bot_id: this.deps.botId});
    }
  }

  check(): void {
    try {
      this.deps.ping();
    } catch (error) {
      this.consecutiveFailures += 1;

      const fields = {
        bot_id: this.deps.botId,
        consecutive_failures: this.consecutiveFailures,
        error,
      };
      if (this.consecutiveFailures === 1)
        logger.warn('health_check_failed', fields);
      else logger.debug('health_check_failed', fields);
      if (!this.failed && this.consecutiveFailures >= this.failureThreshold) {
        this.failed = true;
      }
      this.applyFailedState(error);
      return;
    }
    this.consecutiveFailures = 0;
    if (this.failed) this.failed = false;
    this.applyFailedState();
  }
}
