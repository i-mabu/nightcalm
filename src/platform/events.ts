import {logger} from './logger.js';

/**
 * ------------------
 * 内部イベントとペイロードの対応
 * ------------------
 * Bot 起動、サーバーの許可状態変化、ポイント増減、ショップ購入、ヘルス状態の遷移をキーとし、各ペイロードの形を固定する。
 * points.changed の delta は増減量、balance は適用後の残高である。
 */
export interface NightcalmEventMap {
  'bot.ready': {botId: string};

  'guild.accessChanged': {guildId: string; allowed: boolean};

  'guild.blocked': {guildId: string};

  'points.changed': {
    guildId: string;
    userId: string;
    delta: number;
    balance: number;
    reason: string;
  };

  'shop.purchased': {guildId: string; userId: string; itemId: string};

  'health.failed': {botId: string};

  'health.recovered': {botId: string};
}

/**
 * ------------------
 * 内部イベント名
 * ------------------
 * NightcalmEventMap のキー集合そのもので、未定義イベントの購読や発行を型で防ぐ。
 */
export type NightcalmEventName = keyof NightcalmEventMap;
/**
 * ------------------
 * イベント購読ハンドラ
 * ------------------
 * 対応するペイロードを1つ受け取り、同期・非同期のどちらでもよい。
 * 例外を投げても発行側へは伝播せず、EventBus がログに残して次のハンドラへ進む。
 */
export interface EventHandler<K extends NightcalmEventName> {
  (payload: NightcalmEventMap[K]): void | Promise<void>;
}

/**
 * ------------------
 * プロセス内イベントバス
 * ------------------
 * 同一ハンドラの多重登録を回数で数え、解除は登録1回分ずつ取り消す。
 * emit は登録順に直列で待ち、発行中に解除された分は呼ばず、追加された分も今回の対象に含めない。
 * ハンドラの失敗は event_handler_failed として記録し、残りのハンドラは実行を続ける。
 */
export class EventBus {
  private readonly handlers = new Map<
    NightcalmEventName,
    Map<EventHandler<never>, number>
  >();

  on<K extends NightcalmEventName>(
    name: K,
    handler: EventHandler<K>,
  ): () => void {
    let registrations = this.handlers.get(name);
    if (!registrations) {
      registrations = new Map();
      this.handlers.set(name, registrations);
    }
    const key = handler as EventHandler<never>;
    registrations.set(key, (registrations.get(key) ?? 0) + 1);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.off(name, handler);
    };
  }

  off<K extends NightcalmEventName>(name: K, handler: EventHandler<K>): void {
    const registrations = this.handlers.get(name);
    if (!registrations) return;
    const key = handler as EventHandler<never>;
    const count = registrations.get(key) ?? 0;
    if (count <= 1) registrations.delete(key);
    else registrations.set(key, count - 1);
    if (registrations.size === 0) this.handlers.delete(name);
  }

  clear(name?: NightcalmEventName): void {
    if (name === undefined) this.handlers.clear();
    else this.handlers.delete(name);
  }

  async emit<K extends NightcalmEventName>(
    name: K,
    payload: NightcalmEventMap[K],
  ): Promise<void> {
    const registrations = this.handlers.get(name);
    if (!registrations) return;

    const snapshot: Array<EventHandler<never>> = [];
    for (const [handler, count] of registrations) {
      for (let i = 0; i < count; i += 1) snapshot.push(handler);
    }
    const called = new Map<EventHandler<never>, number>();
    for (const handler of snapshot) {
      const alreadyCalled = called.get(handler) ?? 0;
      const stillRegistered = this.handlers.get(name)?.get(handler) ?? 0;
      if (alreadyCalled >= stillRegistered) continue;
      called.set(handler, alreadyCalled + 1);
      try {
        await (handler as EventHandler<K>)(payload);
      } catch (error) {
        logger.error('event_handler_failed', {handler_event: name, error});
      }
    }
  }

  listenerCount(name: NightcalmEventName): number {
    const registrations = this.handlers.get(name);
    if (!registrations) return 0;
    let total = 0;
    for (const count of registrations.values()) total += count;
    return total;
  }
}

/**
 * ------------------
 * 共有イベントバス
 * ------------------
 * モジュール横断で使う単一インスタンスで、テストでは new EventBus() で隔離できる。
 */
export const defaultEventBus = new EventBus();
