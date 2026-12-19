import type {Store} from '../../platform/database/index.js';

/**
 * ------------------
 * 未許可サーバー向けの拒否文面
 * ------------------
 * 許可されていないサーバーでコマンドを受けた際に利用者へ返す固定文面。サーバー名や拒否理由の詳細は含めない。
 */
export const PRIVATE_BOT_MESSAGE =
  'このBotは非公開のため、このサーバーでは利用できません。';

/**
 * ------------------
 * 設定値リストによる許可判定
 * ------------------
 * 設定済みID一覧に含まれるかだけを見る純粋判定で、DBの許可・ブラックリストは参照しない。空文字のIDは、一覧に含まれていても許可しない。
 */
export function isConfiguredAllowedGuild(
  configuredAllowedGuildIds: readonly string[],
  guildId: string,
): boolean {
  return guildId !== '' && configuredAllowedGuildIds.includes(guildId);
}

/**
 * ------------------
 * 許可リスト全体の空判定
 * ------------------
 * 設定値とDBを合わせた許可サーバー一覧が0件かどうかを返す。trueの間は参加中のどのサーバーも許可されず、退出ガードの対象になる前提。
 */
export function isAllowlistEmpty(store: Store): boolean {
  return store.listAllowedGuilds().length === 0;
}
