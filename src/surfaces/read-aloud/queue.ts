import type {ReadAloudSettings} from './settings.js';

/**
 * ------------------
 * 読み上げ待ち1件分の指定
 * ------------------
 * text は辞書適用前の本文で、userId は再生時にそのメンバーの設定と辞書を引くために持つ。
 * settingsOverride は話者・話速・音量だけをその1件に限って上書きする。
 */
export interface SpeechQueueItem {
  text: string;

  userId?: string;

  settingsOverride?: Partial<ReadAloudSettings>;
}

/**
 * ------------------
 * 読み上げ待ち件数の上限
 * ------------------
 * 50件。再生中の1件は待ち行列から取り出し済みで数に入らないため、
 * 上限に達した状態では再生中と合わせて51件目まで抱えていることになる。
 */
export const SPEECH_QUEUE_LIMIT = 50;

/**
 * ------------------
 * キューの処理口と失敗時の通知先
 * ------------------
 * processItem が1件の合成と再生を受け持ち、onItemError は失敗した1件の通知先、
 * isActive は接続が生きているかの確認に使う。どちらも省略できる。
 */
export interface SpeechQueueOptions {
  processItem: (item: SpeechQueueItem) => Promise<void>;

  onItemError?: (error: unknown, item: SpeechQueueItem) => void;

  isActive?: () => boolean;
}

/**
 * ------------------
 * サーバー単位の読み上げ直列キュー
 * ------------------
 * 投入順に1件ずつ処理し、1件の失敗で後続を止めない。clear は世代を進めて
 * 待ち行列を捨てるが、再生中の1件は最後まで流れる。上限超過の投入は例外で断る。
 */
export class SpeechQueue {
  private readonly items: SpeechQueueItem[] = [];

  private processing = false;

  private generation = 0;

  constructor(private readonly options: SpeechQueueOptions) {}

  get size(): number {
    return this.items.length;
  }

  enqueue(item: SpeechQueueItem): void {
    if (this.items.length >= SPEECH_QUEUE_LIMIT) {
      throw new Error(
        `読み上げキューが上限の${SPEECH_QUEUE_LIMIT}件に達しています`,
      );
    }
    this.items.push(item);
    void this.pump();
  }

  clear(): void {
    this.items.length = 0;
    this.generation += 1;
  }

  private active(): boolean {
    try {
      return this.options.isActive?.() ?? true;
    } catch {
      return false;
    }
  }

  private async pump(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    const generation = this.generation;
    try {
      while (this.items.length > 0 && generation === this.generation) {
        if (!this.active()) break;
        const item = this.items.shift();
        if (!item) continue;
        try {
          await this.options.processItem(item);
        } catch (error) {
          try {
            this.options.onItemError?.(error, item);
          } catch {
            // ------------------
            // 失敗通知先自体の例外で後続の読み上げまで止めない
            // ------------------
          }
          if (!this.active()) break;
        }
      }
    } finally {
      this.processing = false;

      if (this.items.length > 0) void this.pump();
    }
  }
}
