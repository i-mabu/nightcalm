import {logger} from '../../platform/logger.js';
import type {StickyMessage} from '../../platform/database/index.js';
import {truncateToCodePoints} from '../../platform/text.js';
import {
  deleteChannelMessage,
  isNotFoundError,
  sendChannelMessage,
} from '../shared/discord-ops.js';
import {errorMessage} from '../shared/shared.js';
import type {GuildDeps} from '../shared/deps.js';

const stickyChains = new Map<string, Promise<unknown>>();

function serializeSticky<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = stickyChains.get(key) ?? Promise.resolve();
  const current = previous.then(run, run);
  stickyChains.set(key, current);
  void current
    .catch(() => undefined)
    .finally(() => {
      if (stickyChains.get(key) === current) stickyChains.delete(key);
    });
  return current;
}

/**
 * ------------------
 * 固定メッセージの最下部への移動
 * ------------------
 * 同一サーバー・チャンネルの移動を直列化し、
 * 現在の設定を読み直してから旧メッセージのIDを先に空へ差し替えて二重移動を防ぐ。
 * ID差し替えに失敗したら投稿せず null を返し、
 * 旧メッセージ削除の失敗は既に消えている場合を除いて警告に残すが再投稿は続ける。
 * 本文が空なら投稿せず、メンション抑制で送った新しいメッセージIDを返す。
 */
export async function moveSticky(
  deps: GuildDeps,
  sticky: StickyMessage,
): Promise<{id: string} | null> {
  const key = `${sticky.guildId}:${sticky.channelId}`;
  return serializeSticky(key, async () => {
    const current = deps.store.getStickyMessage(
      sticky.guildId,
      sticky.channelId,
    );
    if (!current) return null;
    const oldMessageId = current.messageId;
    if (oldMessageId) {
      try {
        deps.store.updateStickyMessageId(
          current.guildId,
          current.channelId,
          oldMessageId,
          '',
        );
      } catch (error) {
        logger.warn('sticky_claim_failed', {
          guild_id: current.guildId,
          channel_id: current.channelId,
          error: errorMessage(error),
        });
        return null;
      }
      try {
        await deleteChannelMessage(
          deps.client,
          current.channelId,
          oldMessageId,
        );
      } catch (error) {
        if (!isNotFoundError(error)) {
          logger.warn('sticky_previous_message_delete_failed', {
            guild_id: current.guildId,
            channel_id: current.channelId,
            error: errorMessage(error),
          });
        }
      }
    }

    const content = truncateToCodePoints(current.content, 2000);
    if (!content) return null;
    const sent = await sendChannelMessage(
      deps.client,
      current.channelId,
      content,
      {
        suppressMentions: true,
      },
    );
    return {id: sent.id};
  });
}
