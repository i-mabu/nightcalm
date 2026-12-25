import {Client, Events, Routes} from 'discord.js';
import type {ClientOptions} from 'discord.js';
import type {BotId, Config} from '../platform/config.js';
import {openDatabase} from '../platform/database/index.js';
import type {Store} from '../platform/database/index.js';
import {EventBus} from '../platform/events.js';
import {HealthMonitor} from '../platform/health.js';
import {logger, setLogService} from '../platform/logger.js';
import {PresenceCycle} from '../features/presence/presence.js';
import {GuildSettings} from '../platform/guild-settings.js';
import type {AccessDeps} from '../domains/access/deps.js';
import {installGuildGuard} from '../domains/access/guild-guard.js';
import {isAllowlistEmpty} from '../domains/access/access.js';
import {HeartbeatSender} from '../surfaces/notify/heartbeat.js';

/**
 * 🧹 1体分の実行時依存と停止口
 * Bot1体が共有するDB・Client・プレゼンス・ヘルス監視・イベントバスと、停止時に逆順で呼ばれる後片付けの登録口を束ねる。onStopは停止開始後に登録されると、ためずにその場で実行される。
 */
export interface BotRuntime {
  botId: BotId;
  store: Store;
  client: Client;
  presence: PresenceCycle;
  health: HealthMonitor;
  bus: EventBus;

  accessDeps: AccessDeps;

  onStop: (cleanup: () => void | Promise<void>) => void;

  stop: () => Promise<void>;
}

/**
 * 🤖 起動済みBotの操作ハンドル
 * ログイン完了後にmainへ返す最小の取っ手で、BotIdとClient、元のruntime、停止関数だけを持つ。停止はruntime側と同一の処理で、二重に呼んでも後片付けは1回だけ走る。
 */
export interface BotHandle {
  botId: BotId;
  client: Client;
  runtime: BotRuntime;
  stop: () => Promise<void>;
}

async function runCleanup(
  botId: BotId,
  label: string,
  cleanup: () => void | Promise<void>,
): Promise<void> {
  try {
    await cleanup();
  } catch (error) {
    logger.error('bot_cleanup_failed', {bot_id: botId, cleanup: label, error});
  }
}

/**
 * 🗄️ DB・Client・監視類の組み立て
 * DBを開き、Client・許可ガード・プレゼンス・ヘルス監視を組み立てて返すが、ログインはしない。
 * メンションの既定はメンバーへのメンションだけを許可し、@everyone・@here・ロール通知は展開しない。許可サーバーが1件も無ければ警告を残し、途中で失敗したら生成済みの監視・ガード・Client・DBを片付けて元の例外を投げ直す。
 */
export function createBotRuntime(
  config: Config,
  botId: BotId,
  clientOptions: ClientOptions,
): BotRuntime {
  setLogService(botId);
  const store = openDatabase({
    path: config.dbPath,
    allowedGuildIds: config.allowedGuildIds,
  });
  let client: Client | null = null;
  let stopGuildGuard: (() => void) | null = null;
  let presence: PresenceCycle | null = null;
  let health: HealthMonitor | null = null;
  let heartbeat: HeartbeatSender | null = null;
  try {
    client = new Client({
      ...clientOptions,
      allowedMentions: clientOptions.allowedMentions ?? {
        parse: ['users'],
        repliedUser: false,
      },
    });

    client.token = null;
    const bus = new EventBus();
    const accessDeps: AccessDeps = {
      store,
      settings: new GuildSettings(store),
      ownerUserId: config.ownerUserId,
      opsWebhookUrl: config.opsWebhookUrl,
    };

    if (isAllowlistEmpty(store)) {
      logger.warn('allowlist_empty', {
        bot_id: botId,
        hint: '許可サーバーが設定されていません（NIGHTCALM_ALLOWED_GUILD_IDS／旧名：NIGHTCALM_TRUSTED_GUILD_IDSとDBの許可リストが空です）。Botはすべてのサーバーから退出します。',
      });
    }
    stopGuildGuard = installGuildGuard({
      client,
      store,
      botId,
      opsWebhookUrl: config.opsWebhookUrl,
    });

    const bot = config.bots[botId];
    const readyClient = client;
    presence = new PresenceCycle({
      displayName: bot.displayName,
      watching: bot.watching,
      send: activity => {
        readyClient.user?.setActivity(activity.name, {type: activity.type});
      },
    });
    const presenceCycle = presence;
    client.on(Events.ShardReady, () => presenceCycle.markReady());
    client.on(Events.ShardResume, () => presenceCycle.markResumed());
    client.on(Events.ShardDisconnect, () => presenceCycle.markDisconnected());

    health = new HealthMonitor({
      botId,
      ping: () => store.ping(),
      presence: presenceCycle,
    });
    health.start();

    let shardConnected = false;
    heartbeat = new HeartbeatSender({
      botId,
      baseUrl: config.siteApiBaseUrl,
      secret: config.siteHeartbeatSecret,
      isReady: () => shardConnected && readyClient.isReady(),
    });
    const heartbeatSender = heartbeat;
    client.on(Events.ShardReady, () => {
      shardConnected = true;
      heartbeatSender.start();
    });
    client.on(Events.ShardResume, () => {
      shardConnected = true;
    });
    client.on(Events.ShardDisconnect, () => {
      shardConnected = false;
    });
    if (heartbeatSender.enabled) {
      logger.info('heartbeat_enabled', {bot_id: botId});
    }

    client.once(Events.ClientReady, ready => {
      logger.info('bot_ready', {bot_id: botId, user: ready.user.tag});
      void bus.emit('bot.ready', {botId});
    });

    const cleanups: Array<() => void | Promise<void>> = [];
    let stopPromise: Promise<void> | null = null;
    const runtimeClient = client;
    const runtimeHealth = health;
    const runtimeHeartbeat = heartbeat;
    const runtimeStopGuildGuard = stopGuildGuard;
    const stop = (): Promise<void> => {
      stopPromise ??= (async () => {
        await runCleanup(botId, 'heartbeat', () => runtimeHeartbeat?.stop());
        await runCleanup(botId, 'health', () => runtimeHealth.stop());
        await runCleanup(botId, 'presence', () => presenceCycle.stop());
        await runCleanup(botId, 'guild_guard', runtimeStopGuildGuard);

        for (const cleanup of cleanups.splice(0).reverse()) {
          await runCleanup(botId, 'registered', cleanup);
        }
        bus.clear();
        await runCleanup(botId, 'client_destroy', () =>
          runtimeClient.destroy(),
        );
        await runCleanup(botId, 'store_close', () => store.close());
        logger.info('bot_stopped', {bot_id: botId});
      })();
      return stopPromise;
    };

    return {
      botId,
      store,
      client,
      presence: presenceCycle,
      health: runtimeHealth,
      bus,
      accessDeps,
      onStop: cleanup => {
        if (stopPromise !== null) {
          void runCleanup(botId, 'late_registered', cleanup);
          return;
        }
        cleanups.push(cleanup);
      },
      stop,
    };
  } catch (error) {
    for (const teardown of [
      () => heartbeat?.stop(),
      () => health?.stop(),
      () => presence?.stop(),
      stopGuildGuard,
    ]) {
      try {
        teardown?.();
      } catch {
        // ⚠️ 個別の後片付けの失敗で残りを止めないため無視する
      }
    }
    if (client !== null) {
      void client.destroy().catch(() => undefined);
    }
    try {
      store.close();
    } catch {
      // ⚠️ 元の起動失敗を優先し、DBを閉じる失敗で上書きしない
    }
    throw error;
  }
}

/**
 * 🤖 Ready時のスラッシュコマンド一括登録
 * ClientReadyを1回だけ待ち、アプリケーションコマンド全体を渡された一覧で置き換える。空配列を渡すと既存コマンドを消すことになり、登録失敗はログに残すだけでBotの稼働は止めない。
 */
export function installCommandSync(
  client: Client,
  botId: BotId,
  commands: readonly unknown[],
): void {
  client.once(Events.ClientReady, readyClient => {
    void (async () => {
      try {
        await readyClient.rest.put(
          Routes.applicationCommands(readyClient.application.id),
          {
            body: [...commands],
          },
        );
        logger.info('application_commands_synced', {
          bot_id: botId,
          count: commands.length,
        });
      } catch (error) {
        logger.error('command_registration_failed', {bot_id: botId, error});
      }
    })();
  });
}

/**
 * 🔐 トークン検証とログイン
 * nullや空白だけのトークンはログイン前に例外にし、ログイン失敗時もruntimeを止めてから例外を投げ直す。成功した場合だけBotHandleを返す。
 */
export async function loginBot(
  runtime: BotRuntime,
  token: string | null,
): Promise<BotHandle> {
  try {
    if (token === null || token.trim() === '') {
      throw new Error(
        `Bot ${runtime.botId} を起動できませんでした。トークンが未設定です。環境変数を確認してください`,
      );
    }
    await runtime.client.login(token);
  } catch (error) {
    await runtime.stop().catch(() => undefined);
    throw error;
  }
  return {
    botId: runtime.botId,
    client: runtime.client,
    runtime,
    stop: runtime.stop,
  };
}
