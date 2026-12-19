import {Events} from 'discord.js';
import type {Client, Guild} from 'discord.js';
import type {Store} from '../../platform/database/index.js';
import {logger} from '../../platform/logger.js';
import {notifyOps, snapshotFromGuild} from './ops-notify.js';
import type {OpsNotificationKind} from './ops-notify.js';

/**
 * ------------------
 * 参加サーバーの定期走査間隔
 * ------------------
 * Ready後に参加中サーバーを再点検する間隔（ミリ秒）を表す。参加イベントを取りこぼしても、この周期で未許可サーバーを検知して退出を試みる。
 */
export const GUILD_GUARD_SCAN_MS = 60_000;

/**
 * ------------------
 * サーバーごとのアクセス判定結果
 * ------------------
 * allowedは滞在可、blockedはブラックリスト登録済み、unknownは許可の証跡が無い状態を表す。blockedとunknownはどちらも退出対象だが、運用通知の種別が分かれる。
 */
export type GuildAccessDecision = 'allowed' | 'blocked' | 'unknown';

/**
 * ------------------
 * 設定・ブラックリスト・DB許可の優先判定
 * ------------------
 * 設定値で許可されたサーバーを最優先にallowedとし、次にブラックリストをblocked、最後にDB許可の有無でallowedとunknownを分ける。空文字のIDは判定材料が無いものとしてunknownを返す。
 */
export function decideGuildAccess(
  store: Store,
  guildId: string,
): GuildAccessDecision {
  if (guildId === '') return 'unknown';
  if (store.isConfiguredAllowedGuild(guildId)) return 'allowed';
  if (store.isBlockedGuild(guildId)) return 'blocked';
  return store.isAllowedGuild(guildId) ? 'allowed' : 'unknown';
}

/**
 * ------------------
 * 未許可サーバーの退出ガード設置
 * ------------------
 * 参加イベントとReady後の定期走査で未許可サーバーから退出し、運用通知は参加中の間サーバーごとに1回だけ送る。退出に失敗したサーバーは次回走査で再試行し、返した停止関数で走査タイマーとリスナーを外す。
 */
export function installGuildGuard(args: {
  client: Client;
  store: Store;
  botId: string;
  opsWebhookUrl?: string | null;
  fetchFn?: typeof fetch | undefined;
}): () => void {
  const {client, store, botId} = args;

  const leaveFailures = new Map<string, number>();

  const notified = new Set<string>();

  const inFlight = new Set<string>();
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const leaveIfNotAllowed = async (guild: Guild): Promise<void> => {
    if (stopped || inFlight.has(guild.id)) return;
    inFlight.add(guild.id);
    try {
      const decision = decideGuildAccess(store, guild.id);
      if (decision === 'allowed') {
        leaveFailures.delete(guild.id);
        return;
      }
      const kind: OpsNotificationKind =
        decision === 'blocked' ? 'blocked_guild_left' : 'unknown_guild_left';
      try {
        await guild.leave();
        leaveFailures.delete(guild.id);
        logger.info(kind, {bot_id: botId, guild_id: guild.id});
      } catch (error) {
        const failures = (leaveFailures.get(guild.id) ?? 0) + 1;
        leaveFailures.set(guild.id, failures);
        const fields = {
          bot_id: botId,
          guild_id: guild.id,
          consecutive_failures: failures,
          error,
        };
        if (failures === 1) logger.warn('guild_guard_leave_failed', fields);
        else logger.debug('guild_guard_leave_failed', fields);
      }
      if (!notified.has(guild.id)) {
        notified.add(guild.id);
        await notifyOps({
          webhookUrl: args.opsWebhookUrl ?? null,
          fetchFn: args.fetchFn,
          notification: {...snapshotFromGuild(guild), kind},
        });
      }
    } catch (error) {
      logger.warn('guild_guard_check_failed', {
        bot_id: botId,
        guild_id: guild.id,
        error,
      });
    } finally {
      inFlight.delete(guild.id);
    }
  };

  const scan = (): void => {
    if (stopped) return;
    const joined = new Set<string>();
    for (const guild of client.guilds.cache.values()) {
      joined.add(guild.id);
      void leaveIfNotAllowed(guild);
    }
    for (const guildId of notified) {
      if (!joined.has(guildId) && !inFlight.has(guildId))
        notified.delete(guildId);
    }
    for (const guildId of leaveFailures.keys()) {
      if (!joined.has(guildId) && !inFlight.has(guildId))
        leaveFailures.delete(guildId);
    }
  };

  const onGuildCreate = (guild: Guild): void => {
    void leaveIfNotAllowed(guild);
  };
  const onReady = (): void => {
    if (stopped || timer !== null) return;

    scan();
    timer = setInterval(scan, GUILD_GUARD_SCAN_MS);

    if (typeof timer.unref === 'function') timer.unref();
  };

  client.on(Events.GuildCreate, onGuildCreate);
  client.once(Events.ClientReady, onReady);

  return () => {
    stopped = true;
    if (timer !== null) clearInterval(timer);
    timer = null;

    client.off?.(Events.GuildCreate, onGuildCreate);
    client.off?.(Events.ClientReady, onReady);
  };
}
