import type {
  BlackjackState,
  QuizQuestion,
} from '../../domains/economy/games.js';

/**
 * ------------------
 * ゲームセッションの寿命
 * ------------------
 * 120,000ミリ秒（2分）。ボタン操作のたびに touch でこの長さだけ期限が延びるため、
 * 放置したメニューや対戦途中だけが期限切れになる。
 */
export const SESSION_TTL_MS = 120_000;

/**
 * ------------------
 * 同時保持セッション数の上限
 * ------------------
 * 1,000件。超えた場合は最も古く登録されたセッションから追い出すため、
 * 追い出された側のボタンは期限切れと同じ案内になる。
 */
export const SESSION_CAP = 1000;

/**
 * ------------------
 * 進行中ゲームの状態区分
 * ------------------
 * menu は選択待ち、blackjack・quiz・numberguess は対戦に必要な手札・問題・答えと試行回数を抱える。
 * roulette は色選択待ちで追加状態を持たない。全区分とも操作者・サーバー・期限を持つ。
 */
export type GameSession =
  | {kind: 'menu'; userId: string; guildId: string; expiresAt: number}
  | {
      kind: 'blackjack';
      userId: string;
      guildId: string;
      expiresAt: number;
      state: BlackjackState;
    }
  | {kind: 'roulette'; userId: string; guildId: string; expiresAt: number}
  | {
      kind: 'quiz';
      userId: string;
      guildId: string;
      expiresAt: number;
      question: QuizQuestion;
    }
  | {
      kind: 'numberguess';
      userId: string;
      guildId: string;
      expiresAt: number;
      answer: number;
      tries: number;
    };

/**
 * ------------------
 * セッション共通項目の初期化
 * ------------------
 * 操作者とサーバーに、now から SESSION_TTL_MS 先の期限を付けた土台を返す。
 * now を渡せるのはテストで期限を固定するため。
 */
export function newSessionBase(
  userId: string,
  guildId: string,
  now: number = Date.now(),
): {userId: string; guildId: string; expiresAt: number} {
  return {userId, guildId, expiresAt: now + SESSION_TTL_MS};
}

interface Entry {
  session: GameSession;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * ------------------
 * 期限付きセッション保持
 * ------------------
 * メッセージIDをキーに保持し、タイマーと取得時の期限確認の両方で失効させる。
 * タイマーは unref するためプロセス終了を妨げず、差し替え後の古いタイマーが新しいセッションを消すこともない。
 */
export class GameSessionStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly cap: number = SESSION_CAP) {}

  get size(): number {
    return this.entries.size;
  }

  put(messageId: string, session: GameSession): void {
    this.delete(messageId);
    while (this.entries.size >= this.cap) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
    const timer = setTimeout(
      () => {
        if (this.entries.get(messageId)?.session === session)
          this.entries.delete(messageId);
      },
      Math.max(0, session.expiresAt - Date.now()),
    );
    timer.unref?.();
    this.entries.set(messageId, {session, timer});
  }

  get(messageId: string, touch = false): GameSession | null {
    const entry = this.entries.get(messageId);
    if (!entry) return null;
    if (Date.now() > entry.session.expiresAt) {
      this.delete(messageId);
      return null;
    }
    if (touch) {
      entry.session.expiresAt = Date.now() + SESSION_TTL_MS;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        if (this.entries.get(messageId)?.session === entry.session) {
          this.entries.delete(messageId);
        }
      }, SESSION_TTL_MS);
      entry.timer.unref?.();
    }
    return entry.session;
  }

  delete(messageId: string): void {
    const entry = this.entries.get(messageId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.entries.delete(messageId);
  }
}
