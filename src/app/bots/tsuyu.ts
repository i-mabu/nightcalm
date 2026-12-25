import {EmbedBuilder, Events, GatewayIntentBits} from 'discord.js';
import type {Config} from '../../platform/config.js';
import {logger} from '../../platform/logger.js';
import {EMBED_COLORS} from '../../platform/embed-style.js';
import {
  SiteNotifyPoller,
  fetchSiteNotifyPage,
  formatSiteNotification,
  shouldNotifySiteItem,
} from '../../surfaces/notify/site-notify.js';
import type {SiteNotifyDeps} from '../../surfaces/notify/site-notify.js';
import {createBotRuntime, installCommandSync, loginBot} from '../runtime.js';
import type {BotHandle} from '../runtime.js';

/**
 * 📨 サイト通知ポーラーを抱える月結の起動
 * コマンドは空一覧で同期して既存登録を消し、Ready後にサイト連携の3設定がそろった場合だけ通知ポーラーを開始する。設定が欠けた場合は理由をログに残し、Bot自体はログインしたままにする。ポーラーの停止はruntimeの停止へ連動させる。
 */
export async function startTsuyuBot(config: Config): Promise<BotHandle> {
  const runtime = createBotRuntime(config, 'tsuyu', {
    intents: [GatewayIntentBits.Guilds],
  });
  try {
    const {store, client} = runtime;

    installCommandSync(client, 'tsuyu', []);

    client.once(Events.ClientReady, readyClient => {
      const {siteApiBaseUrl, siteApiSecret, siteNotifyChannelId} = config;
      if (
        siteApiBaseUrl === null ||
        siteApiSecret === null ||
        siteNotifyChannelId === null
      ) {
        logger.info('site_integration_disabled', {
          bot_id: 'tsuyu',
          reason:
            'サイト連携を開始できませんでした。YANAGI_API_BASE_URL、YANAGI_INTEGRATION_SECRET、NIGHTCALM_TSUYU_NOTIFY_CHANNEL_IDのいずれかが未設定です。',
        });
        return;
      }
      const deps: SiteNotifyDeps = {
        fetchPage: (kind, after) =>
          fetchSiteNotifyPage(siteApiBaseUrl, siteApiSecret, kind, after),
        getCursor: kind => store.getSiteNotifyCursor(kind),
        setCursor: (kind, lastId) => store.setSiteNotifyCursor(kind, lastId),
        notify: async (kind, item) => {
          if (!shouldNotifySiteItem(kind, item)) return;
          const channel = await readyClient.channels.fetch(siteNotifyChannelId);
          if (
            channel === null ||
            !channel.isTextBased() ||
            !('send' in channel)
          ) {
            throw new Error(
              `通知先チャンネルへ送信できませんでした。チャンネルID：${siteNotifyChannelId}。チャンネルと権限を確認してください`,
            );
          }
          const message = formatSiteNotification(kind, item);
          const embed = new EmbedBuilder()
            .setColor(EMBED_COLORS.primary)
            .setTitle(message.title)
            .addFields(message.fields.map(f => ({...f, inline: true})))
            .setTimestamp(new Date());
          await channel.send({embeds: [embed], allowedMentions: {parse: []}});
        },
      };
      const poller = new SiteNotifyPoller(deps, config.sitePollSeconds);

      poller.start();
      runtime.onStop(() => poller.stop());
      logger.info('site_integration_enabled', {
        bot_id: 'tsuyu',
        channel_id: siteNotifyChannelId,
        poll_seconds: config.sitePollSeconds,
      });
    });

    return await loginBot(runtime, config.bots.tsuyu.token);
  } catch (error) {
    await runtime.stop().catch(() => undefined);
    throw error;
  }
}
