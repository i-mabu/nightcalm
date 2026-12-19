import {ChannelType} from 'discord.js';
import type {Guild, Message, PartialMessage} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {errorMessage} from '../shared/shared.js';
import {resolveGameConfig} from '../../domains/economy/game.js';
import {moveSticky} from './sticky.js';
import {sendLogEmbed} from './log.js';
import {
  buildBulkDeleteLogEmbed,
  buildMessageDeleteLogEmbed,
  buildMessageEditLogEmbed,
  flattenAttachments,
  flattenEmbeds,
  shouldLogMessageEdit,
} from './message-cache.js';
import {allowed} from './event-shared.js';

/**
 * ------------------
 * 固定メッセージの再投稿とID更新
 * ------------------
 * 設定が残っていれば moveSticky で最下部へ投稿し直し、新しいメッセージIDを保存する。
 * 設定が無い、または移動できなかった場合は何も更新しない。
 */
export async function repostSticky(
  deps: GuildDeps,
  guildId: string,
  channelId: string,
): Promise<void> {
  const sticky = deps.store.getStickyMessage(guildId, channelId);
  if (!sticky) return;
  const sent = await moveSticky(deps, sticky);

  if (sent) deps.store.updateStickyMessageId(guildId, channelId, '', sent.id);
}

function putMessageToCache(
  deps: GuildDeps,
  guildId: string,
  message: Message,
): void {
  if (!message.author?.id) return;
  deps.state.messageCache.put({
    guildId,
    channelId: message.channelId,
    messageId: message.id,
    authorId: message.author.id,
    authorName:
      message.author.globalName || message.author.username || message.author.id,
    content: message.content ?? '',
    embedsText: flattenEmbeds(message.embeds ?? []),
    attachmentsText: flattenAttachments([
      ...(message.attachments?.values() ?? []),
    ]),
    attachmentCount: message.attachments?.size ?? 0,
  });
}

const BACKFILL_CHANNEL_TYPES: ReadonlySet<ChannelType> = new Set([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
]);
const BACKFILL_PER_CHANNEL = 50;

const BACKFILL_MAX_CHANNELS = 200;
const BACKFILL_CONCURRENCY = 4;

const BACKFILL_MAX_MESSAGES = 4_000;

const backfillInFlight = new Set<string>();

/**
 * ------------------
 * 起動時のメッセージキャッシュ補完
 * ------------------
 * テキスト系チャンネル最大200件から直近50件ずつ、同時4チャンネルまで並行取得し、
 * 全体で新しい4000件までを古い順にキャッシュへ入れる。
 * チャンネル単位の取得失敗（権限不足など）は警告に残して他を続け、
 * 同一サーバーで実行中なら二重に走らせない。
 */
export async function backfillMessageCache(
  deps: GuildDeps,
  guild: Guild,
): Promise<void> {
  if (!allowed(deps, guild.id)) return;
  if (backfillInFlight.has(guild.id)) return;
  backfillInFlight.add(guild.id);
  try {
    const channels = [...guild.channels.cache.values()]
      .filter(channel => BACKFILL_CHANNEL_TYPES.has(channel.type))
      .slice(0, BACKFILL_MAX_CHANNELS);
    const fetched: Message[] = [];
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < channels.length) {
        const channel = channels[cursor++]!;
        try {
          if (!channel.isTextBased()) continue;
          const messages = await channel.messages.fetch({
            limit: BACKFILL_PER_CHANNEL,
          });
          fetched.push(...messages.values());
          if (fetched.length > BACKFILL_MAX_MESSAGES) {
            fetched.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
            fetched.splice(0, fetched.length - BACKFILL_MAX_MESSAGES);
          }
        } catch (error) {
          logger.warn('message_cache_backfill_channel_failed', {
            guild_id: guild.id,
            channel_id: channel.id,
            error: errorMessage(error),
          });
        }
      }
    };
    await Promise.all(
      Array.from(
        {length: Math.min(BACKFILL_CONCURRENCY, channels.length)},
        () => worker(),
      ),
    );

    fetched.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    for (const message of fetched) putMessageToCache(deps, guild.id, message);
    logger.info('message_cache_backfilled', {
      guild_id: guild.id,
      count: fetched.length,
    });
  } finally {
    backfillInFlight.delete(guild.id);
  }
}

/**
 * ------------------
 * 投稿の記録・ポイント付与・固定メッセージ移動
 * ------------------
 * MessageCreate で Bot の投稿も含めて本文を記録し、
 * Bot 以外の投稿にはゲーム設定に応じたポイント付与を試みる。
 * そのチャンネルに固定メッセージがあれば、
 * 投稿したのが固定メッセージ自身でない限り最下部へ移動する。
 */
export async function handleMessageCreate(
  deps: GuildDeps,
  message: Message,
): Promise<void> {
  const guildId = message.guildId;
  if (!allowed(deps, guildId)) return;
  if (!guildId || !message.author?.id) return;
  putMessageToCache(deps, guildId, message);
  if (message.author.bot) return;

  const game = resolveGameConfig(deps.settings.get(guildId, 'game', null));
  deps.store.earnPoints({
    guildId,
    userId: message.author.id,
    eventId: message.id,
    points: game.points_per_message,
    cooldownSeconds: game.cooldown_seconds,
    dailyLimit: game.daily_limit,
  });

  const sticky = deps.store.getStickyMessage(guildId, message.channelId);
  if (sticky && sticky.messageId !== message.id) {
    const sent = await moveSticky(deps, sticky);
    if (sent)
      deps.store.updateStickyMessageId(guildId, message.channelId, '', sent.id);
  }
}

/**
 * ------------------
 * メッセージ編集のログと記録更新
 * ------------------
 * MessageUpdate で編集前の記録と比べ、実質的な編集なら message_edit ログへ変更前後を送る。
 * Partial で本文も Embed も取れない場合は記録を触らず、取れた場合は既存記録を更新するか、
 * 無ければ投稿者情報がある場合だけ新規記録する。
 */
export async function handleMessageUpdate(
  deps: GuildDeps,
  newMessage: Message | PartialMessage,
): Promise<void> {
  const guildId = newMessage.guildId;
  if (!allowed(deps, guildId)) return;
  if (!guildId) return;
  const cache = deps.state.messageCache;
  const before = cache.get(guildId, newMessage.channelId, newMessage.id);
  const afterContent =
    typeof newMessage.content === 'string' ? newMessage.content : null;
  const afterEmbedsText = Array.isArray(newMessage.embeds)
    ? flattenEmbeds(newMessage.embeds)
    : null;

  const after =
    afterContent === null && afterEmbedsText === null
      ? null
      : {
          content: afterContent ?? before?.content ?? '',
          embedsText: afterEmbedsText ?? before?.embedsText ?? '',
        };

  if (shouldLogMessageEdit(before, after, newMessage.editedTimestamp ?? null)) {
    await sendLogEmbed(deps, guildId, 'message_edit', () =>
      buildMessageEditLogEmbed(before, after, {
        channelId: newMessage.channelId,
        messageId: newMessage.id,
      }),
    );
  }

  if (after !== null) {
    if (before) {
      cache.updateContent(
        guildId,
        newMessage.channelId,
        newMessage.id,
        after.content,
        after.embedsText,
      );
    } else if (newMessage.author?.id) {
      cache.put({
        guildId,
        channelId: newMessage.channelId,
        messageId: newMessage.id,
        authorId: newMessage.author.id,
        authorName:
          newMessage.author.globalName ||
          newMessage.author.username ||
          newMessage.author.id,
        content: after.content,
        embedsText: after.embedsText,
        attachmentsText: flattenAttachments([
          ...(newMessage.attachments?.values() ?? []),
        ]),
        attachmentCount: newMessage.attachments?.size ?? 0,
      });
    }
  }
}

/**
 * ------------------
 * メッセージ削除のログ・記録破棄・固定復旧
 * ------------------
 * MessageDelete で記録から削除ログを送ってから記録を消す。
 * 消えたのが固定メッセージ自身なら再投稿して新しいIDを保存する。
 */
export async function handleMessageDelete(
  deps: GuildDeps,
  message: Message | PartialMessage,
): Promise<void> {
  const guildId = message.guildId;
  if (!allowed(deps, guildId)) return;
  if (!guildId) return;
  const cache = deps.state.messageCache;
  const entry = cache.get(guildId, message.channelId, message.id);
  await sendLogEmbed(deps, guildId, 'message_delete', () =>
    buildMessageDeleteLogEmbed(entry, {
      channelId: message.channelId,
      messageId: message.id,
    }),
  );
  cache.remove(guildId, message.channelId, message.id);
  const sticky = deps.store.getStickyMessage(guildId, message.channelId);
  if (sticky && sticky.messageId === message.id) {
    await repostSticky(deps, guildId, message.channelId);
  }
}

/**
 * ------------------
 * メッセージ一括削除のログと後始末
 * ------------------
 * MessageBulkDelete のID群について記録が残る分を集めて一括削除ログを送り、
 * 対象IDの記録をすべて消す。固定メッセージが含まれていれば再投稿する。
 */
export async function handleMessageBulkDelete(
  deps: GuildDeps,
  messageIds: string[],
  channelId: string,
  guildId: string,
): Promise<void> {
  if (!allowed(deps, guildId)) return;
  const cache = deps.state.messageCache;
  const cached = cache.listByIds(guildId, channelId, messageIds);
  await sendLogEmbed(deps, guildId, 'message_delete', () =>
    buildBulkDeleteLogEmbed(cached, {channelId, total: messageIds.length}),
  );
  for (const id of messageIds) cache.remove(guildId, channelId, id);
  const sticky = deps.store.getStickyMessage(guildId, channelId);
  if (sticky && messageIds.includes(sticky.messageId)) {
    await repostSticky(deps, guildId, channelId);
  }
}
