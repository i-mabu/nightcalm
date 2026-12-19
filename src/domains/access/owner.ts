import type {Store} from '../../platform/database/index.js';
import {truncateLines, truncateWithEllipsis} from '../../platform/text.js';

/**
 * ------------------
 * サーバーIDらしい文字列の形式判定
 * ------------------
 * 17〜20桁の数字だけをID候補として受け付ける。実在確認や許可判定はせず、コマンド引数の取り違えを早めに弾くための形式チェック。
 */
export function isGuildIdLike(value: string): boolean {
  return /^[0-9]{17,20}$/.test(value);
}

function displayName(name: string | undefined): string | null {
  if (name === undefined) return null;
  // ------------------
  // 制御文字そのものを検出・除去する正規表現のため無効化する
  // ------------------
  // eslint-disable-next-line no-control-regex
  const flattened = name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return flattened.length === 0 ? null : truncateWithEllipsis(flattened, 100);
}

/**
 * ------------------
 * 許可・ブラックリスト・退出待ちの一覧整形
 * ------------------
 * 設定値由来には[設定]、DB由来には[DB]と付け、参加中だが未許可のサーバーも退出待ちとして並べる。全体は1900コードポイントを上限に切り詰め、名前が引けないサーバーはIDだけで出す。
 */
export function buildGuildsReport(
  store: Store,
  joinedGuildIds: readonly string[] = [],
): string {
  const names = new Map(
    store.listGuilds().map(guild => [guild.guild_id, guild.name] as const),
  );
  const label = (guildId: string): string => {
    const name = displayName(names.get(guildId));
    return name ? `${name}（${guildId}）` : guildId;
  };

  const allowed = store.listAllowedGuilds();
  const blocked = store.listBlockedGuilds();
  const allowedIds = new Set(allowed.map(entry => entry.guild_id));
  const joinedNotAllowed = [...new Set(joinedGuildIds)].filter(
    guildId => guildId !== '' && !allowedIds.has(guildId),
  );

  const lines: string[] = [];
  lines.push(`許可ギルド（${allowed.length}件）:`);
  if (allowed.length === 0) {
    lines.push('- なし（Botはすべてのサーバーから退出します）');
  }
  for (const entry of allowed) {
    lines.push(
      `- ${label(entry.guild_id)}${entry.is_configured ? ' [設定]' : ' [DB]'}`,
    );
  }
  lines.push(`ブラックリスト（${blocked.length}件）:`);
  if (blocked.length === 0) lines.push('- なし');
  for (const entry of blocked) {
    lines.push(`- ${label(entry.guild_id)}`);
  }
  lines.push(
    `参加中だが許可されていないギルド（${joinedNotAllowed.length}件、退出待ち）:`,
  );
  if (joinedNotAllowed.length === 0) lines.push('- なし');
  for (const guildId of joinedNotAllowed) {
    lines.push(`- ${label(guildId)}`);
  }
  return truncateLines(lines, 1900);
}
