import type {ChatInputCommandInteraction} from 'discord.js';
import {logger, getLogLevel} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {buildGuildsReport, isGuildIdLike} from '../../domains/access/owner.js';
import {
  confirmEphemeral,
  replyEphemeral,
  replyOrEditEphemeral,
} from '../shared/reply.js';
import {auditAdminAction} from '../shared/audit.js';

function guildNameOf(deps: GuildDeps, guildId: string): string | null {
  return (
    deps.client.guilds.cache.get(guildId)?.name ??
    deps.state.guildNames.get(guildId) ??
    null
  );
}

function guildLabel(deps: GuildDeps, guildId: string): string {
  const name = guildNameOf(deps, guildId);
  return name ? `「${name}」（${guildId}）` : `ギルド ${guildId}`;
}

function buildStatusReport(deps: GuildDeps): string {
  let dbOk = true;
  try {
    deps.store.ping();
  } catch {
    dbOk = false;
  }
  const allowed = deps.store.listAllowedGuilds().length;
  const blocked = deps.store.listBlockedGuilds().length;
  const known = deps.store.listGuilds().length;
  const uptimeMinutes = Math.floor(process.uptime() / 60);
  const wsPing = deps.client.ws?.ping;
  return [
    'nightcalm 稼働状態（星燈プロセス）:',
    `- 稼働時間: ${uptimeMinutes}分`,
    `- Gateway ping: ${typeof wsPing === 'number' && wsPing >= 0 ? `${Math.round(wsPing)} ms` : '不明'}`,
    `- DB: ${dbOk ? '正常' : '⚠️ 応答なし'}`,
    `- ギルド: 記録 ${known}件 / 許可 ${allowed}件 / ブラックリスト ${blocked}件`,
    `- 運営通報 Webhook: ${deps.opsWebhookUrl ? '設定済み' : '未設定'}`,
    `- ログレベル: ${getLogLevel()}`,
  ].join('\n');
}

/**
 * ------------------
 * オーナー専用コマンドの応答
 * ------------------
 * owner 以外では false、オーナー未設定や別人では拒否文を返す。許可の取り消しと
 * ブラックリスト登録は確認を挟み、設定ファイル由来の許可サーバーはどちらも変更できない。変更は監査ログに残す。
 */
export async function handleOwnerCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  if (interaction.commandName !== 'owner') return false;
  const actor = interaction.user.id;
  if (!deps.ownerUserId || actor !== deps.ownerUserId) {
    await replyEphemeral(
      interaction,
      'このコマンドはBotオーナーのみ実行できます。',
    );
    return true;
  }
  const sub = interaction.options.getSubcommand();

  if (sub === 'status') {
    await replyEphemeral(interaction, buildStatusReport(deps));
    return true;
  }
  if (sub === 'guilds') {
    const joined = [...deps.client.guilds.cache.keys()];
    await replyEphemeral(interaction, buildGuildsReport(deps.store, joined));
    return true;
  }

  const guildId = (
    interaction.options.getString('guild_id', true) ?? ''
  ).trim();
  if (!isGuildIdLike(guildId)) {
    await replyEphemeral(
      interaction,
      `操作を実行できませんでした。ギルドIDの形式が正しくありません: ${guildId}。IDを確認して、もう一度お試しください。`,
    );
    return true;
  }

  if (sub === 'allow-add') {
    if (
      deps.store.isBlockedGuild(guildId) &&
      !deps.store.isConfiguredAllowedGuild(guildId)
    ) {
      await replyEphemeral(
        interaction,
        `${guildLabel(deps, guildId)} はブラックリストに登録されています。先に \`/owner blacklist-remove\` で解除してください。`,
      );
      return true;
    }
    const added = deps.store.addAllowedGuild(guildId, actor);
    auditAdminAction({
      action: 'owner.allow_add',
      actorId: actor,
      targetId: guildId,
      result: added ? 'ok' : 'noop',
    });
    await replyEphemeral(
      interaction,
      added
        ? `${guildLabel(deps, guildId)} を許可リストへ追加しました。`
        : `${guildLabel(deps, guildId)} はすでに許可されています。`,
    );
    return true;
  }

  if (sub === 'allow-remove') {
    if (deps.store.isConfiguredAllowedGuild(guildId)) {
      await replyEphemeral(
        interaction,
        `${guildLabel(deps, guildId)} は設定の許可ギルドのため、許可リストからは外せません。`,
      );
      return true;
    }
    const confirmed = await confirmEphemeral(
      interaction,
      `${guildLabel(deps, guildId)} を許可リストから外しますか？\n各Botはこのギルドから退出し、再追加されてもすぐに退出します。`,
      '許可を外す',
    );
    if (!confirmed) {
      auditAdminAction({
        action: 'owner.allow_remove',
        actorId: actor,
        targetId: guildId,
        result: 'cancelled',
      });
      await replyOrEditEphemeral(interaction, 'キャンセルしました。');
      return true;
    }
    const removed = deps.store.removeAllowedGuild(guildId);

    let left = false;
    if (removed && guildId !== interaction.guildId) {
      try {
        const guild = await deps.client.guilds.fetch(guildId);
        await guild.leave();
        left = true;
      } catch (error) {
        logger.debug('owner_allow_remove_leave_skipped', {
          guild_id: guildId,
          error,
        });
      }
    }
    auditAdminAction({
      action: 'owner.allow_remove',
      actorId: actor,
      targetId: guildId,
      result: removed ? 'ok' : 'noop',
      fields: {left_guild: left},
    });
    await replyOrEditEphemeral(
      interaction,
      removed
        ? `${guildLabel(deps, guildId)} を許可リストから外しました。${left ? '星燈は退出しました。' : ''}各Botはこのギルドから退出します。`
        : `${guildLabel(deps, guildId)} は許可リストにありません。`,
    );
    if (removed && guildId === interaction.guildId) {
      try {
        const guild =
          interaction.guild ?? (await deps.client.guilds.fetch(guildId));
        await guild.leave();
      } catch (error) {
        logger.debug('owner_allow_remove_leave_skipped', {
          guild_id: guildId,
          error,
        });
      }
    }
    return true;
  }

  if (sub === 'blacklist-add') {
    if (deps.store.isConfiguredAllowedGuild(guildId)) {
      await replyEphemeral(
        interaction,
        `${guildLabel(deps, guildId)} は設定の許可ギルドのため、ブラックリストへは登録できません。`,
      );
      return true;
    }
    const confirmed = await confirmEphemeral(
      interaction,
      `${guildLabel(deps, guildId)} をブラックリストへ登録しますか？\n各Botはこのギルドから退出し、再追加されてもすぐに退出します。`,
      '登録して退出',
    );
    if (!confirmed) {
      auditAdminAction({
        action: 'owner.blacklist_add',
        actorId: actor,
        targetId: guildId,
        result: 'cancelled',
      });
      await replyOrEditEphemeral(interaction, 'キャンセルしました。');
      return true;
    }
    const reason = interaction.options.getString('reason') ?? '';
    deps.store.blockGuild(guildId, reason, actor);

    let left = false;
    if (guildId !== interaction.guildId) {
      try {
        const guild = await deps.client.guilds.fetch(guildId);
        await guild.leave();
        left = true;
      } catch (error) {
        logger.debug('owner_blacklist_leave_skipped', {
          guild_id: guildId,
          error,
        });
      }
    }
    auditAdminAction({
      action: 'owner.blacklist_add',
      actorId: actor,
      targetId: guildId,
      fields: {left_guild: left, has_reason: reason.length > 0},
    });
    await replyOrEditEphemeral(
      interaction,
      `${guildLabel(deps, guildId)} をブラックリストへ登録しました。${left ? '星燈は退出しました。' : ''}再追加されても各Botはすぐに退出します。`,
    );
    if (guildId === interaction.guildId) {
      try {
        const guild =
          interaction.guild ?? (await deps.client.guilds.fetch(guildId));
        await guild.leave();
      } catch (error) {
        logger.debug('owner_blacklist_leave_skipped', {
          guild_id: guildId,
          error,
        });
      }
    }
    return true;
  }

  if (sub === 'blacklist-remove') {
    const removed = deps.store.unblockGuild(guildId);
    auditAdminAction({
      action: 'owner.blacklist_remove',
      actorId: actor,
      targetId: guildId,
      result: removed ? 'ok' : 'noop',
    });
    await replyEphemeral(
      interaction,
      removed
        ? `${guildLabel(deps, guildId)} をブラックリストから解除しました。許可されている場合は、再追加すると利用できます。`
        : `${guildLabel(deps, guildId)} はブラックリストにありません。`,
    );
    return true;
  }

  await replyEphemeral(
    interaction,
    'コマンドを実行できませんでした。このコマンドには対応していません。コマンド一覧から選び直してください。',
  );
  return true;
}
