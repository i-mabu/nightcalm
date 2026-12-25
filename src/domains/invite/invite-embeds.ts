import {EmbedBuilder} from 'discord.js';
import type {
  InviteJoinRecord,
  InviteLinkRecord,
} from '../../platform/database/invites.js';
import type {InviteStats, RankingEntry} from './invite.js';
import {EMBED_COLORS} from '../../platform/embed-style.js';
import {truncateWithEllipsis} from '../../platform/text.js';

function unixSeconds(ms: number): number {
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

/**
 * 📌 招待コードからのURL組み立て
 * コードをURLエンコードしてdiscord.gg形式にし、表示用リンクとしてそのまま使える形にする。コードの実在確認はしない。
 */
export function inviteUrl(code: string): string {
  return `https://discord.gg/${encodeURIComponent(code)}`;
}

function fitDescription(lines: readonly string[]): string {
  const kept: string[] = [];
  let length = 0;
  for (const line of lines) {
    const next = length === 0 ? line.length : length + 1 + line.length;
    if (next > 4000) break;
    kept.push(line);
    length = next;
  }
  if (kept.length === 0 && lines.length > 0) {
    return truncateWithEllipsis(lines[0]!, 4000);
  }
  return kept.join('\n');
}

function inviteLinkText(code: string): string {
  const label = code.replaceAll(/[[\]\\]/g, '');
  return `[${label || '招待リンク'}](${inviteUrl(code)})`;
}

/**
 * 📝 招待リンク作成ログのEmbed
 * 作成者・リンク・招待先チャンネルを並べ、Bot経由の作成では作成者欄にコマンド名を添える。招待先が不明なら「不明」と出し、コード中の ] はリンク表示を壊さないよう除く。
 */
export function inviteCreatedEmbed(args: {
  userId: string;

  viaBot: boolean;
  code: string;
  channelId: string | null;
  at: number;
}): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(EMBED_COLORS.primary)
    .setTitle('🔗 招待リンクが作成されました')
    .addFields(
      {
        name: '作成者',
        value: args.viaBot
          ? `<@${args.userId}>（\`/invite create\` で作成）`
          : `<@${args.userId}>`,
        inline: true,
      },
      {
        name: '招待リンク',
        value: inviteLinkText(args.code),
        inline: true,
      },
      {
        name: '招待先',
        value: args.channelId ? `<#${args.channelId}>` : '不明',
        inline: true,
      },
    )
    .setTimestamp(new Date(args.at));
}

/**
 * 👤 メンバー参加ログのEmbed
 * 参加メンバー・招待者・使用リンクを並べ、招待者と実績が両方ある場合だけ実績欄を足す。招待者やコードが不明な場合は、その旨を欄に出す。
 */
export function joinEmbed(args: {
  memberId: string;
  inviterId: string | null;
  code: string | null;
  stats: InviteStats | null;
  at: number;
}): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(EMBED_COLORS.success)
    .setTitle('📥 メンバーが参加しました')
    .addFields(
      {name: 'メンバー', value: `<@${args.memberId}>`, inline: true},
      {
        name: '招待者',
        value: args.inviterId ? `<@${args.inviterId}>` : '不明',
        inline: true,
      },
      {
        name: '招待リンク',
        value: args.code
          ? inviteLinkText(args.code)
          : '不明（判定できませんでした）',
        inline: true,
      },
    )
    .setTimestamp(new Date(args.at));
  if (args.inviterId && args.stats) {
    embed.addFields({
      name: '招待者の実績',
      value: `累計 ${args.stats.total} 人 / 在籍中 ${args.stats.active} 人 / 退出 ${args.stats.left} 人`,
    });
  }
  return embed;
}

/**
 * 👤 メンバー退出ログのEmbed
 * 退出メンバーと招待者を並べ、参加日時が記録されている場合だけ絶対・相対の両表記で添える。招待者が不明なら「不明」と出す。
 */
export function leaveEmbed(args: {
  memberId: string;
  inviterId: string | null;
  joinedAt: number | null;
  at: number;
}): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(EMBED_COLORS.danger)
    .setTitle('📤 メンバーが退出しました')
    .addFields(
      {name: 'メンバー', value: `<@${args.memberId}>`, inline: true},
      {
        name: '招待者',
        value: args.inviterId ? `<@${args.inviterId}>` : '不明',
        inline: true,
      },
    )
    .setTimestamp(new Date(args.at));
  if (args.joinedAt !== null) {
    embed.addFields({
      name: '参加した日時',
      value: `<t:${unixSeconds(args.joinedAt)}:F>（<t:${unixSeconds(args.joinedAt)}:R>）`,
    });
  }
  return embed;
}

/**
 * 📌 招待実績の照会結果Embed
 * 累計・在籍中・退出の3件数を並べ、専用招待リンクが登録されている場合だけそのリンク欄を足す。
 */
export function statsEmbed(args: {
  userId: string;
  stats: InviteStats;
  link: InviteLinkRecord | null;
}): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(EMBED_COLORS.primary)
    .setTitle('📊 招待の実績')
    .setTimestamp(new Date())
    .addFields(
      {name: 'メンバー', value: `<@${args.userId}>`, inline: true},
      {name: '累計', value: `${args.stats.total} 人`, inline: true},
      {name: '在籍中', value: `${args.stats.active} 人`, inline: true},
      {name: '退出', value: `${args.stats.left} 人`, inline: true},
    );
  if (args.link) {
    embed.addFields({
      name: '専用招待リンク',
      value: inviteLinkText(args.link.code),
    });
  }
  return embed;
}

/**
 * 📌 招待ランキングのEmbed
 * 渡された順のまま順位を振り、在籍数を主表示にする。記録が無ければ空である旨を説明文に出し、行数が多い場合は説明文の上限に収まる範囲で打ち切る。
 */
export function rankingEmbed(entries: readonly RankingEntry[]): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(EMBED_COLORS.warning)
    .setTitle('🏆 招待ランキング')
    .setTimestamp(new Date());
  if (entries.length === 0) {
    embed.setDescription('まだ招待の記録がありません。');
    return embed;
  }
  const lines = entries.map(
    (entry, i) =>
      `${i + 1}. <@${entry.userId}> — 在籍中 ${entry.active} 人（累計 ${entry.total} 人 / 退出 ${entry.left} 人）`,
  );
  embed.setDescription(fitDescription(lines));
  return embed;
}

/**
 * 📝 最近の参加記録のEmbed
 * 参加したメンバーと招待者を相対時刻付きで並べ、退出済みには印を付ける。記録が0件ならその旨を説明文に置き、行が多すぎる場合は上限を超える分を落とす。
 */
export function recentEmbed(joins: readonly InviteJoinRecord[]): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(EMBED_COLORS.primary)
    .setTitle('🕘 最近の参加記録')
    .setTimestamp(new Date());
  if (joins.length === 0) {
    embed.setDescription('まだ参加の記録がありません。');
    return embed;
  }
  const lines = joins.map(join => {
    const inviter = join.inviterId ? `<@${join.inviterId}>` : '不明';
    const code = join.code ?? '不明';
    const left = join.leftAt !== null ? '（退出済み）' : '';
    return `<t:${unixSeconds(join.joinedAt)}:R> <@${join.memberId}> ← ${inviter}（${code}）${left}`;
  });
  embed.setDescription(fitDescription(lines));
  return embed;
}
