import {ActivityType} from 'discord.js';
import {logger} from '../../platform/logger.js';

/**
 * ------------------
 * 分境界の手前で送る先行幅
 * ------------------
 * 次の分の境界より何ミリ秒早くプレゼンスを送るかを表す。境界ちょうどではなく少し前に送ることで、表示の切り替わり遅れを抑える。
 */
export const PRESENCE_SEND_LEAD_MS = 200;

/**
 * ------------------
 * 障害時に固定する表示文面
 * ------------------
 * 失敗状態の間、通常の時刻・稼働時間表示の代わりに出す文面。アクティビティ種別もWatchingへ切り替わる。
 */
export const PRESENCE_FAILURE_TEXT = '障害対応中：応答を確認できません';

/**
 * ------------------
 * Discordへ送るアクティビティ1件
 * ------------------
 * 表示名とActivityTypeの組を表す。送信直前に、名前は128コードポイントへ切り詰められる。
 */
export interface PresenceActivity {
  name: string;

  type: ActivityType;
}

/**
 * ------------------
 * 稼働時間の分単位表示
 * ------------------
 * ミリ秒を分へ切り捨て、1時間未満は「N分」、以上は「H時間MM分」とする。負や非有限の値は0分として扱う。
 */
export function formatElapsedMinutes(ms: number): string {
  const totalMinutes = Number.isFinite(ms)
    ? Math.max(0, Math.floor(ms / 60_000))
    : 0;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0
    ? `${hours}時間${String(minutes).padStart(2, '0')}分`
    : `${minutes}分`;
}

/**
 * ------------------
 * 分の偶奇による表示フェーズ
 * ------------------
 * 時刻の分が偶数なら0、奇数なら1を返し、表示内容を1分ごとに切り替える基準にする。非有限の時刻は0に落とす。
 */
export function presencePhase(atMs: number): 0 | 1 {
  if (!Number.isFinite(atMs)) return 0;

  return (((Math.floor(atMs / 60_000) % 2) + 2) % 2) as 0 | 1;
}

/**
 * ------------------
 * フェーズで切り替わる表示文面
 * ------------------
 * 奇数分は現在時刻（JST）、偶数分は見守り文言と稼働時間を、Bot表示名の後ろに付ける。開始時刻がnullなら経過0分として扱う。
 */
export function presenceCycleText(
  displayName: string,
  watching: string,
  startedAtMs: number | null,
  atMs: number,
): string {
  if (presencePhase(atMs) === 1) {
    const jst = new Date(atMs + 9 * 3_600_000);
    const hh = String(jst.getUTCHours()).padStart(2, '0');
    const mm = String(jst.getUTCMinutes()).padStart(2, '0');
    return `${displayName} | 現在時刻 ${hh}:${mm} JST`;
  }
  const start = startedAtMs ?? atMs;
  return `${displayName} | ${watching} ${formatElapsedMinutes(atMs - start)}`;
}

/**
 * ------------------
 * 次回送信時刻と対象境界の計算
 * ------------------
 * 次の分境界の手前（PRESENCE_SEND_LEAD_MS分）へ送信時刻を置き、その時刻を既に過ぎていれば1分先の境界へ送る。boundaryは、表示文面を評価する基準時刻として一緒に返す。
 */
export function nextPresenceSend(nowMs: number): {
  sendAt: number;
  boundary: number;
} {
  const now = Number.isFinite(nowMs) ? nowMs : 0;
  let boundary = Math.floor(now / 60_000) * 60_000 + 60_000;
  let sendAt = boundary - PRESENCE_SEND_LEAD_MS;
  if (sendAt <= now) {
    boundary += 60_000;
    sendAt = boundary - PRESENCE_SEND_LEAD_MS;
  }
  return {sendAt, boundary};
}

/**
 * ------------------
 * 差し替え可能な時計とタイマー
 * ------------------
 * 現在時刻の取得とタイマー登録・解除を束ね、テストでは手動で進める時計へ差し替える。本番用の実装はタイマーをunrefし、プロセス終了を妨げない。
 */
export interface PresenceClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const REAL_CLOCK: PresenceClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return timer;
  },
  clearTimeout: handle => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/**
 * ------------------
 * PresenceCycleの生成引数
 * ------------------
 * 表示名と見守り文言、送信先コールバックを必須とし、時計は省略時に実時計を使う。sendが例外を投げても、PresenceCycle側でログに残して続ける。
 */
export interface PresenceCycleOptions {
  displayName: string;

  watching: string;

  send: (activity: PresenceActivity) => void;

  clock?: PresenceClock;
}

/**
 * ------------------
 * 1分周期で表示を切り替えるプレゼンス制御
 * ------------------
 * Ready・再接続で稼働時間の起点と送信周期を始め、切断で起点とタイマーを捨てる。失敗状態では障害文面を固定表示して周期送信を止め、回復で通常周期へ戻す。送信失敗はログに残すだけで、例外を外へ出さない。
 */
export class PresenceCycle {
  private readonly displayName: string;
  private readonly watching: string;
  private readonly send: (activity: PresenceActivity) => void;
  private readonly clock: PresenceClock;

  private startedAtMs: number | null = null;

  private connected = false;

  private failed = false;

  private timer: unknown = null;

  constructor(options: PresenceCycleOptions) {
    this.displayName = options.displayName;
    this.watching = options.watching;
    this.send = options.send;
    this.clock = options.clock ?? REAL_CLOCK;
  }

  currentActivity(atMs: number = this.clock.now()): PresenceActivity {
    if (this.failed) {
      return {name: PRESENCE_FAILURE_TEXT, type: ActivityType.Watching};
    }
    return {
      name: presenceCycleText(
        this.displayName,
        this.watching,
        this.startedAtMs,
        atMs,
      ),
      type: ActivityType.Playing,
    };
  }

  markReady(): void {
    this.startedAtMs = this.clock.now();
    this.connected = true;
    this.applyNow();
    this.schedule();
  }

  markResumed(): void {
    if (this.startedAtMs === null) this.startedAtMs = this.clock.now();
    this.connected = true;
    this.applyNow();
    this.schedule();
  }

  markDisconnected(): void {
    this.startedAtMs = null;
    this.connected = false;
    this.clearTimer();
  }

  setFailed(failed: boolean): void {
    if (this.failed === failed) return;
    this.failed = failed;
    if (!this.connected) return;
    this.applyNow();
    if (failed) {
      this.clearTimer();
    } else {
      this.schedule();
    }
  }

  stop(): void {
    this.connected = false;
    this.clearTimer();
  }

  private applyNow(): void {
    this.deliver(this.currentActivity());
  }

  private applyAt(boundaryMs: number): void {
    this.deliver(this.currentActivity(boundaryMs));
  }

  private deliver(activity: PresenceActivity): void {
    const name = Array.from(activity.name).slice(0, 128).join('');
    const trimmed: PresenceActivity =
      name === activity.name ? activity : {...activity, name};
    try {
      this.send(trimmed);

      logger.debug('presence_update_sent', {
        activity: trimmed.name,
        activity_type: trimmed.type,
      });
    } catch (error) {
      logger.error('presence_update_failed', {
        activity: trimmed.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private schedule(): void {
    this.clearTimer();
    if (!this.connected || this.failed) return;
    const {sendAt, boundary} = nextPresenceSend(this.clock.now());
    this.timer = this.clock.setTimeout(
      () => {
        this.timer = null;

        if (!this.connected || this.failed) return;

        this.applyAt(boundary);
        this.schedule();
      },
      Math.max(0, sendAt - this.clock.now()),
    );
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
