import type {GuildMember, PartialGuildMember} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {isAllowedGuild} from '../../domains/access/deps.js';

/**
 * ------------------
 * イベントハンドラの例外捕捉
 * ------------------
 * Discord イベントから起動した非同期処理を待ち合わせずに走らせ、
 * 失敗は event_handler_failed としてイベント名付きで記録する。
 * 例外を Discord.js のイベント発火元へ伝播させない。
 */
export function guard(eventName: string, run: () => Promise<void>): void {
  void run().catch((error: unknown) => {
    logger.error('event_handler_failed', {handler_event: eventName, error});
  });
}

/**
 * ------------------
 * 許可サーバーの事前判定
 * ------------------
 * guildId が空・null・undefined なら許可リスト照会前に false とし、
 * 値がある場合だけ isAllowedGuild に委ねる。各イベントハンドラの入口で使う。
 */
export function allowed(
  deps: GuildDeps,
  guildId: string | null | undefined,
): boolean {
  return !!guildId && isAllowedGuild(deps, guildId);
}

/**
 * ------------------
 * メンバーの表示名選択
 * ------------------
 * globalName、ニックネーム、username、ユーザーIDの順に最初に得られた値を表示名とする。
 * Partial なメンバーでも user があれば使える。
 */
export function displayNameOf(
  member: GuildMember | PartialGuildMember,
): string {
  const user = member.user;
  return user.globalName || member.nickname || user.username || user.id;
}
