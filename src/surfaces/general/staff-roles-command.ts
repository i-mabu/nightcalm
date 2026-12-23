import type {ChatInputCommandInteraction} from 'discord.js';
import type {GuildDeps} from '../shared/deps.js';
import {replyEphemeral} from '../shared/reply.js';
import {auditAdminAction} from '../shared/audit.js';
import {
  STAFF_ROLE_DEFS,
  saveStaffRoleConfig,
  staffRoleConfigOf,
  type StaffRoleConfig,
} from '../shared/staff-roles.js';

/**
 * 👥 役職ロール登録コマンドの応答
 * set は指定された役職だけを差分更新し、show は現在の登録を一覧表示、
 * clear は登録を消して従来の ManageGuild 基準へ戻す。
 * 実行可否の判定はディスパッチャ側の配分表で行う前提。
 */
export async function handleStaffRolesCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  if (interaction.commandName !== 'staff-roles') return false;
  const guildId = interaction.guildId!;
  const sub = interaction.options.getSubcommand();
  let message: string;

  if (sub === 'show') {
    const config = staffRoleConfigOf(deps.settings, guildId);
    if (config === null) {
      message =
        '役職ロールは未登録です。管理コマンドは従来どおり「管理者」／「サーバー管理」権限で判定しています。`/staff-roles set` で月主・近侍・月司・宵守・夜司・夜衛のロールを登録してください。';
    } else {
      const lines = STAFF_ROLE_DEFS.map(
        def =>
          `${def.label}：${config[def.key] ? `<@&${config[def.key]}>` : '未登録'}`,
      );
      message = `登録済みの役職ロールです。\n${lines.join('\n')}`;
    }
  } else if (sub === 'clear') {
    saveStaffRoleConfig(deps.settings, guildId, {});
    auditAdminAction({
      action: 'staff-roles.clear',
      actorId: interaction.user.id,
      guildId,
    });
    message =
      '役職ロールの登録を削除しました。管理コマンドは「管理者」／「サーバー管理」権限での判定に戻ります。';
  } else {
    const next: StaffRoleConfig = {
      ...(staffRoleConfigOf(deps.settings, guildId) ?? {}),
    };
    const changed: string[] = [];
    for (const def of STAFF_ROLE_DEFS) {
      const role = interaction.options.getRole(def.key);
      if (role) {
        next[def.key] = role.id;
        changed.push(`${def.label}：<@&${role.id}>`);
      }
    }
    if (changed.length === 0) {
      message =
        '役職ロールを登録できませんでした。登録する役職のロールを1つ以上指定してください。';
      await replyEphemeral(interaction, message);
      return true;
    }
    saveStaffRoleConfig(deps.settings, guildId, next);
    auditAdminAction({
      action: 'staff-roles.set',
      actorId: interaction.user.id,
      guildId,
      fields: {...next},
    });
    const missing = STAFF_ROLE_DEFS.filter(def => !next[def.key]).map(
      def => def.label,
    );
    message =
      `役職ロールを登録しました。\n${changed.join('\n')}` +
      (missing.length > 0
        ? `\n未登録の役職：${missing.join('、')}（未登録の役職では管理コマンドを実行できません）`
        : '\n全役職の登録がそろいました。管理コマンドは役職の配分で判定します。');
  }
  await replyEphemeral(interaction, message);
  return true;
}
