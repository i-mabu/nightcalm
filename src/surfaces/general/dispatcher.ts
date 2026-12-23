import {MessageFlags, type ChatInputCommandInteraction} from 'discord.js';
import {isAllowedGuild, type GuildDeps} from '../shared/deps.js';
import {BACKSTAGE_COMMAND_NAMES} from '../shared/commands.js';
import {
  canUseStaffOperation,
  requiredStaffRank,
  staffPermissionMessage,
} from '../shared/staff-roles.js';
import {handleStaffRolesCommand} from './staff-roles-command.js';
import {handleAdminCommand} from '../backstage/admin.js';
import {handlePointsCommand} from './points.js';
import {handleVcAutoCommand} from '../backstage/vc-auto.js';
import {handleTicketCommand} from './tickets.js';
import {handleInviteCommand} from '../shared/invite-handler.js';
import {handleAiCommand} from './ai.js';
import {handleRecruitCommand} from './recruit.js';
import {handleGameCommand} from './games-handler.js';
import {
  GAME_ADMIN_COMMAND_NAMES,
  handleGameAdminCommand,
} from './games-admin.js';
import {replyEphemeral} from '../shared/reply.js';
import {handleOwnerCommand} from './owner.js';
import {PRIVATE_BOT_MESSAGE} from '../../domains/access/access.js';
import {logger} from '../../platform/logger.js';

/**
 * 📌 振り分け結果の区分
 * ok は処理済み、denied は理由を返して拒否、silent は返信せず退出だけした場合、
 * ignored はどのハンドラーも引き受けなかった場合を表す。
 */
export type DispatchOutcome = 'ok' | 'denied' | 'silent' | 'ignored';

async function leaveIfBlocked(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
  guildId: string,
): Promise<boolean> {
  if (deps.store.isConfiguredAllowedGuild(guildId)) return false;
  if (!deps.store.isBlockedGuild(guildId)) return false;
  try {
    const guild =
      interaction.guild ?? (await deps.client.guilds.fetch(guildId));
    await guild.leave();
  } catch (error) {
    logger.warn('blocked_guild_leave_failed', {guild_id: guildId, error});
  }
  return true;
}

async function denyIfNotAllowed(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
  guildId: string,
): Promise<boolean> {
  if (isAllowedGuild(deps, guildId)) return false;
  logger.info('unknown_guild_interaction_denied', {
    guild_id: guildId,
    user_id: interaction.user.id,
    command: interaction.commandName,
  });
  await replyEphemeral(interaction, PRIVATE_BOT_MESSAGE);
  try {
    const guild =
      interaction.guild ?? (await deps.client.guilds.fetch(guildId));
    await guild.leave();
  } catch (error) {
    logger.warn('guild_guard_leave_failed', {guild_id: guildId, error});
  }
  return true;
}

/**
 * 🤖 星燈コマンドの振り分け順序
 * ブロック済みサーバーでは無言で退出し、owner は許可リスト判定より先にオーナー本人かだけを見る。
 * 影縫へ移ったコマンドは案内して断り、管理系コマンドは権限確認を通してから各ハンドラーを順に試す。
 */
export async function dispatchCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<DispatchOutcome> {
  if (!interaction.inGuild() || !interaction.guildId) {
    await replyEphemeral(
      interaction,
      'このコマンドはサーバー内で実行してください。',
    );
    return 'denied';
  }
  const commandName = interaction.commandName;
  const guildId = interaction.guildId;
  const userId = interaction.user.id;

  if (await leaveIfBlocked(deps, interaction, guildId)) return 'silent';

  if (commandName === 'owner') {
    if (!deps.ownerUserId) {
      await replyEphemeral(
        interaction,
        'オーナー用コマンドを実行できませんでした。Botオーナーが設定されていません。設定を確認してください。',
      );
      return 'denied';
    }
    if (userId !== deps.ownerUserId) {
      await replyEphemeral(
        interaction,
        'このコマンドはBotオーナーのみ実行できます。',
      );
      return 'denied';
    }
    await handleOwnerCommand(deps, interaction);
    return 'ok';
  }

  if (await denyIfNotAllowed(deps, interaction, guildId)) return 'denied';

  if (BACKSTAGE_COMMAND_NAMES.includes(commandName)) {
    await replyEphemeral(
      interaction,
      'このコマンドは影縫（裏方Bot）に移りました。影縫で実行してください。',
    );
    return 'denied';
  }

  if (commandName === 'ping') {
    const wsPing = deps.client.ws.ping;
    const uptimeMinutes = Math.floor(process.uptime() / 60);
    await interaction.reply({
      content:
        'Pong! 星燈は正常に稼働しています。' +
        `（Gateway ping: ${wsPing >= 0 ? `${Math.round(wsPing)} ms` : '未計測'} / 稼働時間: ${uptimeMinutes}分）`,
      flags: MessageFlags.Ephemeral,
    });
    return 'ok';
  }

  let subcommandName = '';
  try {
    subcommandName = interaction.options.getSubcommand();
  } catch {
    // ⚠️ サブコマンド無しは例外になるため空文字で代替する
    // 管理系判定 isAdminCommand はサブコマンド名も見るため、取得できない場合は
    // コマンド名だけで判定できるよう空文字に倒す。
    subcommandName = '';
  }
  const requiredRank = requiredStaffRank(commandName, subcommandName);
  if (
    requiredRank !== null &&
    !canUseStaffOperation(deps.settings, guildId, interaction, requiredRank)
  ) {
    await replyEphemeral(interaction, staffPermissionMessage(requiredRank));
    return 'denied';
  }

  if (await handleStaffRolesCommand(deps, interaction)) return 'ok';
  if (await handleAdminCommand(deps, interaction)) return 'ok';
  if (await handlePointsCommand(deps, interaction)) return 'ok';
  if (await handleVcAutoCommand(deps, interaction)) return 'ok';
  if (await handleTicketCommand(deps, interaction)) return 'ok';
  if (await handleInviteCommand(deps, interaction)) return 'ok';
  if (await handleGameCommand(deps, interaction)) return 'ok';
  if (await handleAiCommand(deps, interaction)) return 'ok';
  if (await handleRecruitCommand(deps, interaction)) return 'ok';

  await replyEphemeral(
    interaction,
    'コマンドを実行できませんでした。このコマンドには対応していません。コマンド一覧から選び直してください。',
  );
  return 'ignored';
}

/**
 * 🤖 影縫コマンドの振り分け順序
 * 裏方コマンドとゲーム管理コマンド以外は受け付けず、役職配分の格付けで実行可否を判定する。
 * game-config は points 側、vc-auto は vc-auto 側のハンドラーへ名前で直接振り分ける。
 */
export async function dispatchBackstageCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<DispatchOutcome> {
  if (!interaction.inGuild() || !interaction.guildId) {
    await replyEphemeral(
      interaction,
      'このコマンドはサーバー内で実行してください。',
    );
    return 'denied';
  }
  const commandName = interaction.commandName;
  const guildId = interaction.guildId;

  if (await leaveIfBlocked(deps, interaction, guildId)) return 'silent';
  if (await denyIfNotAllowed(deps, interaction, guildId)) return 'denied';
  if (
    !BACKSTAGE_COMMAND_NAMES.includes(commandName) &&
    !GAME_ADMIN_COMMAND_NAMES.includes(commandName)
  ) {
    await replyEphemeral(
      interaction,
      'コマンドを実行できませんでした。このコマンドには対応していません。コマンド一覧から選び直してください。',
    );
    return 'ignored';
  }
  let backstageSubcommand = '';
  try {
    backstageSubcommand = interaction.options.getSubcommand();
  } catch {
    // ⚠️ サブコマンド無しは空文字で代替する
    backstageSubcommand = '';
  }
  const backstageRank =
    requiredStaffRank(commandName, backstageSubcommand) ?? 4;
  if (
    !canUseStaffOperation(deps.settings, guildId, interaction, backstageRank)
  ) {
    await replyEphemeral(interaction, staffPermissionMessage(backstageRank));
    return 'denied';
  }

  if (
    ['welcome', 'goodbye', 'autorole', 'blacklist', 'logs', 'sticky'].includes(
      commandName,
    ) &&
    (await handleAdminCommand(deps, interaction))
  ) {
    return 'ok';
  }
  if (
    commandName === 'game-config' &&
    (await handlePointsCommand(deps, interaction))
  )
    return 'ok';
  if (
    commandName === 'vc-auto' &&
    (await handleVcAutoCommand(deps, interaction))
  )
    return 'ok';
  if (await handleGameAdminCommand(deps, interaction)) return 'ok';

  await replyEphemeral(
    interaction,
    'コマンドを実行できませんでした。このコマンドには対応していません。コマンド一覧から選び直してください。',
  );
  return 'ignored';
}
