import {Events, GatewayIntentBits} from 'discord.js';
import type {Config} from '../../platform/config.js';
import {logger} from '../../platform/logger.js';
import {GuildState} from '../../surfaces/shared/state.js';
import type {GuildDeps} from '../../surfaces/shared/deps.js';
import {buildGeneralCommands} from '../../surfaces/shared/commands.js';
import {
  handleGeneralGuildCreate,
  registerGeneralEvents,
} from '../../surfaces/general/events.js';
import {errorMessage} from '../../surfaces/shared/shared.js';
import {isAllowedGuild} from '../../surfaces/shared/deps.js';
import {
  fetchSiteContactsPage,
  postSiteContactTicket,
} from '../../surfaces/notify/site-notify.js';
import {
  CONTACT_INTAKE_CURSOR_KIND,
  ContactIntakePoller,
  formatContactTicketMessages,
} from '../../surfaces/general/contact-intake.js';
import {openTicketChannel} from '../../surfaces/general/tickets.js';
import {sendChannelMessage} from '../../surfaces/shared/discord-ops.js';
import {createBotRuntime, installCommandSync, loginBot} from '../runtime.js';
import type {BotHandle} from '../runtime.js';

/**
 * 📝 星燈（general）の組み立てとログイン
 * Guildsだけの最小Intentでruntimeを作り、星燈用イベントとコマンド一覧を登録してからログインする。Ready時点では参加中の全サーバーへ初期処理を回し、サーバーごとの失敗はログに残して他へ進む。
 */
export async function startGeneralBot(config: Config): Promise<BotHandle> {
  const runtime = createBotRuntime(config, 'general', {
    intents: [GatewayIntentBits.Guilds],
  });
  try {
    const {client} = runtime;
    const deps: GuildDeps = {
      ...runtime.accessDeps,
      state: new GuildState(),
      client,
      llamaBaseUrl: config.llamaBaseUrl,
    };
    registerGeneralEvents(deps);

    installCommandSync(client, 'general', buildGeneralCommands());

    client.once(Events.ClientReady, readyClient => {
      const {siteApiBaseUrl, siteApiSecret, siteNotifyChannelId} = config;
      if (siteApiBaseUrl === null || siteApiSecret === null) {
        logger.info('contact_intake_disabled', {
          bot_id: 'general',
          reason:
            'サイト問い合わせ取り込みを開始できませんでした。YANAGI_API_BASE_URL、YANAGI_INTEGRATION_SECRETのいずれかが未設定です。',
        });
      } else {
        const guild = [...readyClient.guilds.cache.values()].find(candidate =>
          isAllowedGuild(deps, candidate.id),
        );
        if (!guild) {
          logger.warn('contact_intake_no_allowed_guild', {bot_id: 'general'});
        } else {
          const guildId = guild.id;
          const poller = new ContactIntakePoller(
            {
              fetchPage: after =>
                fetchSiteContactsPage(siteApiBaseUrl, siteApiSecret, after),
              getCursor: () =>
                runtime.store.getSiteNotifyCursor(CONTACT_INTAKE_CURSOR_KIND),
              setCursor: lastId =>
                runtime.store.setSiteNotifyCursor(
                  CONTACT_INTAKE_CURSOR_KIND,
                  lastId,
                ),
              openTicket: async contact => {
                const result = await openTicketChannel(
                  deps,
                  guildId,
                  contact.discordId!,
                  'general',
                  `contact-${contact.id}`,
                  contact.displayName,
                );
                if (!result.channelId) {
                  throw new Error(
                    result.error ??
                      'チケットを開けませんでした。ticket.configを確認してください。',
                  );
                }
                return result.channelId;
              },
              postToTicket: async (channelId, contact) => {
                const messages = formatContactTicketMessages(contact);
                for (const [index, content] of messages.entries()) {
                  await sendChannelMessage(client, channelId, content, {
                    suppressMentions: index > 0,
                    ...(index === 0 && contact.discordId
                      ? {mentionUserIds: [contact.discordId]}
                      : {}),
                  });
                }
              },
              writeBack: (contactId, channelId) =>
                postSiteContactTicket(
                  siteApiBaseUrl,
                  siteApiSecret,
                  contactId,
                  channelId,
                ),
              alert: async contact => {
                if (siteNotifyChannelId === null) return;
                await sendChannelMessage(
                  client,
                  siteNotifyChannelId,
                  `⚠️ サイトのお問い合わせ（受付番号 ${contact.number}）をチケットへ取り込めませんでした。ticket.configと星燈の権限を確認してください。問い合わせ自体はサイト管理画面に残っています。`,
                  {suppressMentions: true},
                );
              },
            },
            config.sitePollSeconds,
          );
          poller.start();
          runtime.onStop(() => poller.stop());
          logger.info('contact_intake_enabled', {
            bot_id: 'general',
            guild_id: guildId,
            poll_seconds: config.sitePollSeconds,
          });
        }
      }
      for (const guild of readyClient.guilds.cache.values()) {
        void handleGeneralGuildCreate(deps, guild).catch((error: unknown) => {
          logger.error('guild_ready_record_failed', {
            bot_id: 'general',
            guild_id: guild.id,
            error: errorMessage(error),
          });
        });
      }
    });

    return await loginBot(runtime, config.bots.general.token);
  } catch (error) {
    await runtime.stop().catch(() => undefined);
    throw error;
  }
}
