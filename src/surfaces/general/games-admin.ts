import {
  EmbedBuilder,
  MessageFlags,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type {GuildDeps} from '../shared/deps.js';
import {
  GAME_DISPLAY_NAMES,
  type GameName,
} from '../../domains/economy/games.js';
import {expectedGameErrorMessage} from '../shared/shared.js';
import {
  canUseStaffOperation,
  requiredStaffRank,
  staffPermissionMessage,
} from '../shared/staff-roles.js';
import {replyEphemeral} from '../shared/reply.js';
import {auditAdminAction} from '../shared/audit.js';
import {truncateLines, truncateWithEllipsis} from '../../platform/text.js';
import {EMBED_COLORS} from '../../platform/embed-style.js';

/**
 * 🤖 影縫が引き受けるゲーム管理コマンド名
 * dispatchBackstageCommand が裏方コマンドと並べて許可判定に使う3件。
 * 星燈側ではこの名前を受け付けない。
 */
export const GAME_ADMIN_COMMAND_NAMES: readonly string[] = [
  'game-points',
  'game-logs',
  'game-stats',
];

const DISPLAY_WITH_ICON: Record<string, string> = {
  dice: '🎲 サイコロ',
  coin: '🪙 コイントス',
  rps: '✊ じゃんけん',
  highlow: '🎯 HIGH & LOW',
  slots: '🎰 スロット',
  blackjack: '🃏 ブラックジャック',
  roulette: '🎯 ルーレット',
  quiz: '❓ クイズ',
  numberguess: '🔢 数字当て',
  system: '⚙️ システム',
};

function signed(points: number): string {
  return points > 0 ? `+${points}pt` : `${points}pt`;
}

const OUTCOME_LABELS: Readonly<Record<string, string>> = {
  win: '勝ち',
  lose: '負け',
  draw: '引き分け',
  jackpot: 'ジャックポット',
  admin_adjustment: 'ポイント調整',
};

/**
 * 🤖 影縫のゲーム管理コマンド応答
 * game-points の増減は interaction.id を冪等キーに記録し、監査ログにも残す。
 * game-logs は直近20件まで、game-stats は全体とゲーム別の集計を本人のみに見せる。想定内の失敗は文面で返し、それ以外は投げ直す。
 */
export async function handleGameAdminCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  const name = interaction.commandName;
  if (!GAME_ADMIN_COMMAND_NAMES.includes(name)) return false;
  const guildId = interaction.guildId!;

  const requiredRank = requiredStaffRank(name, '') ?? 4;
  if (
    !canUseStaffOperation(deps.settings, guildId, interaction, requiredRank)
  ) {
    await replyEphemeral(interaction, staffPermissionMessage(requiredRank));
    return true;
  }

  if (name === 'game-points') {
    const target = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    const reason = interaction.options.getString('reason', true);
    try {
      const result = deps.store.adjustGamePoints({
        guildId,
        userId: target.id,
        eventId: interaction.id,
        amount,
        reason,
      });
      auditAdminAction({
        action: 'game-points.adjust',
        actorId: interaction.user.id,
        guildId,
        targetId: target.id,
        fields: {amount, balance: result.balance},
      });
      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle('💰 ポイント変更')
            .addFields(
              {name: '対象メンバー', value: `<@${target.id}>`, inline: true},
              {name: '変更前', value: `${result.before}pt`, inline: true},
              {name: '変更量', value: signed(amount), inline: true},
              {name: '変更後', value: `${result.balance}pt`, inline: true},
              {name: '理由', value: truncateWithEllipsis(reason, 1024)},
              {name: '実行者', value: `<@${interaction.user.id}>`},
            )
            .setColor(
              amount > 0
                ? EMBED_COLORS.success
                : amount < 0
                  ? EMBED_COLORS.danger
                  : EMBED_COLORS.muted,
            ),
        ],
        flags: MessageFlags.Ephemeral,
        allowedMentions: {parse: []},
      });
    } catch (error) {
      const message = expectedGameErrorMessage(error);
      if (message === undefined) throw error;
      await replyEphemeral(interaction, message);
    }
    return true;
  }

  if (name === 'game-logs') {
    const user = interaction.options.getUser('user');
    const game = interaction.options.getString('game');
    const entries = deps.store.listGameLedger(guildId, {
      userId: user?.id,
      game: game ?? undefined,
      limit: 20,
    });
    if (entries.length === 0) {
      await replyEphemeral(
        interaction,
        '🔎 該当するゲーム履歴はありませんでした。',
      );
      return true;
    }
    const lines = entries.map(entry => {
      const label =
        entry.game === 'system'
          ? `⚙️ システム（${truncateWithEllipsis(entry.adminReason ?? '', 60)}）`
          : (DISPLAY_WITH_ICON[entry.game ?? ''] ?? entry.game ?? '不明');
      return `\`${entry.createdAt}\` ${label} <@${entry.userId}> ${OUTCOME_LABELS[entry.outcome ?? ''] ?? '不明'} ${signed(entry.delta)}`;
    });
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle('🔎 ゲーム履歴')
          .setDescription(truncateLines(lines, 4000))
          .setColor(EMBED_COLORS.primary),
      ],
      flags: MessageFlags.Ephemeral,
      allowedMentions: {parse: []},
    });
    return true;
  }

  const stats = deps.store.getGameStats(guildId);
  const embed = new EmbedBuilder()
    .setTitle('📊 ゲーム統計')
    .addFields({
      name: '🌐 全体',
      value:
        `プレイ回数: **${stats.total.games}回**\n` +
        `参加した人数: **${stats.total.users}人**\n` +
        `総ポイント変動: **${signed(stats.total.points)}**`,
    })
    .setColor(EMBED_COLORS.primary);
  if (stats.byGame.length > 0) {
    embed.addFields({
      name: '🎮 ゲーム別',
      value: truncateLines(
        stats.byGame.map(
          stat =>
            `**${GAME_DISPLAY_NAMES[stat.game as GameName] ?? stat.game}** ` +
            `プレイ: ${stat.games}回 / 勝利: ${stat.wins}回 / 敗北: ${stat.losses}回 / ポイント変動: ${signed(stat.points)}`,
        ),
        1024,
      ),
    });
  } else {
    embed.addFields({
      name: '🎮 ゲーム別',
      value: 'まだゲーム履歴がありません。',
    });
  }
  await interaction.reply({
    embeds: [embed],
    flags: MessageFlags.Ephemeral,
    allowedMentions: {parse: []},
  });
  return true;
}
