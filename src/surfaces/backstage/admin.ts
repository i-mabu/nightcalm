import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import type {ButtonInteraction, ChatInputCommandInteraction} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {getSetting} from '../../platform/guild-settings.js';
import {errorMessage} from '../shared/shared.js';
import {formatAutoRoleSettings, normalizeAutoRole} from './autorole.js';
import type {AutoRoleSettings} from './autorole.js';
import {voiceLogSettingKey} from './voice-log.js';
import {threadLogSettingKey} from './thread-log.js';
import {moveSticky} from './sticky.js';
import {LOG_COLORS, sendLogEmbed} from './log.js';
import {replyEphemeral} from '../shared/reply.js';
import {auditAdminAction} from '../shared/audit.js';
import {
  addGuildRole,
  deleteChannelMessage,
  isNotFoundError,
  sendChannelEmbed,
} from '../shared/discord-ops.js';
import {EMBED_COLORS} from '../../platform/embed-style.js';
import {truncateWithEllipsis} from '../../platform/text.js';

/**
 * 📨 ロールパネルの埋め込み
 * 作成時に指定された説明文をそのまま説明欄へ移し、題名と色だけを他のパネルとそろえる。
 * 説明文が空の場合は案内文を置き、空の埋め込みにならないようにする。
 */
export function buildRolePanelEmbed(description: string): EmbedBuilder {
  const text = description.trim();
  return new EmbedBuilder()
    .setColor(EMBED_COLORS.primary)
    .setTitle('🎭 ロールパネル')
    .setDescription(
      truncateWithEllipsis(
        text === '' ? '下のボタンからロールを受け取れます。' : text,
        4096,
      ),
    );
}

/**
 * 🤖 影縫管理コマンドの振り分け
 * welcome・goodbye・autorole・blacklist・logs・sticky・
 * role-panel の各コマンドをサブコマンド処理へ渡し、結果を本人だけに見える応答で返す。
 * 対象外のコマンド名では false を返して呼び出し側の次のハンドラへ委ね、
 * サーバー外ではその旨を返して true とする。設定変更は監査ログへ記録し、
 * autorole show の参照だけは記録しない。
 */
export async function handleAdminCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  const name = interaction.commandName;
  if (
    ![
      'welcome',
      'goodbye',
      'autorole',
      'blacklist',
      'logs',
      'sticky',
      'role-panel',
    ].includes(name)
  ) {
    return false;
  }
  const guildId = interaction.guildId;
  if (!guildId) {
    await replyEphemeral(
      interaction,
      'このコマンドはサーバー内でのみ使用できます。',
    );
    return true;
  }
  const sub = interaction.options.getSubcommand();
  let message: string;

  if (name === 'welcome' || name === 'goodbye') {
    message = handleWelcome(deps, guildId, name, sub, interaction);
  } else if (name === 'autorole') {
    const result = await handleAutorole(deps, guildId, sub, interaction);
    if (result === null) return true;
    message = result;
  } else if (name === 'blacklist') {
    message = handleBlacklist(deps, guildId, sub, interaction);
  } else if (name === 'logs') {
    const result = handleLogs(deps, guildId, sub, interaction);
    if (result === null) {
      await replyEphemeral(
        interaction,
        sub === 'disable'
          ? 'ログ送信先の設定を解除できませんでした。対象IDが必要な種別では対象IDの指定が必要です。種別と対象IDを確認して、もう一度お試しください。'
          : 'ログ送信先を設定できませんでした。対象IDが必要な種別では対象IDの指定が必要です。種別と対象IDを確認して、もう一度お試しください。',
      );
      return true;
    }
    message = result;
  } else if (name === 'sticky') {
    message = await handleSticky(deps, guildId, sub, interaction);
  } else {
    await handleRolePanel(deps, guildId, sub, interaction);
    return true;
  }
  if (!(name === 'autorole' && sub === 'show')) {
    auditAdminAction({
      action: `${name}.${sub}`,
      actorId: interaction.user.id,
      guildId,
      targetId: auditTargetOf(interaction),
    });
  }
  await replyEphemeral(interaction, message);
  return true;
}

function auditTargetOf(
  interaction: ChatInputCommandInteraction,
): string | undefined {
  try {
    return (
      interaction.options.getChannel('channel')?.id ??
      interaction.options.getUser('user')?.id ??
      interaction.options.getString('message_id') ??
      undefined
    );
  } catch {
    // 📌 監査対象IDが取れない場合
    // オプション定義に無い項目を読むと例外になるため、対象不明として記録を続ける。
    return undefined;
  }
}

function handleWelcome(
  deps: GuildDeps,
  guildId: string,
  name: 'welcome' | 'goodbye',
  sub: string,
  interaction: ChatInputCommandInteraction,
): string {
  const key = name === 'welcome' ? 'member_join' : 'member_leave';
  const label = name === 'welcome' ? '参加' : '退出';
  if (sub === 'disable') {
    const existed =
      getSetting(deps.settings.getAll(guildId), key, null) !== null;
    deps.settings.set(guildId, key, null);
    return existed
      ? `${label}メッセージの設定を解除しました。`
      : `${label}メッセージは設定されていませんでした。変更はありません。`;
  }
  const channel = interaction.options.getChannel('channel', true);
  const message = interaction.options.getString('message', true);
  deps.settings.set(guildId, key, {channel_id: channel.id, message});
  return `${label}メッセージを <#${channel.id}> に設定しました。`;
}

async function handleAutorole(
  deps: GuildDeps,
  guildId: string,
  sub: string,
  interaction: ChatInputCommandInteraction,
): Promise<string | null> {
  const settings = deps.settings.getAll(guildId);
  if (sub === 'show') {
    return `現在の自動ロール設定：${formatAutoRoleSettings(settings)}`;
  }
  if (sub === 'disable') {
    const target = interaction.options.getString('target') ?? 'all';
    if (target === 'all') {
      deps.settings.set(guildId, 'autorole', null);
      return 'ユーザー用とBot用の自動ロールを解除しました。';
    }
    const current = normalizeAutoRole(
      getSetting<AutoRoleSettings | null>(settings, 'autorole', null),
    );
    if (target === 'user') delete current.user_role_id;
    else if (target === 'bot') delete current.bot_role_id;
    if (!current.user_role_id && !current.bot_role_id) {
      deps.settings.set(guildId, 'autorole', null);
    } else {
      deps.settings.set(guildId, 'autorole', current);
    }
    const refreshed = new Map(settings);
    refreshed.set(
      'autorole',
      current.user_role_id || current.bot_role_id ? current : null,
    );
    return `${target === 'user' ? 'ユーザー用' : 'Bot用'}の自動ロールを解除しました。現在の設定：${formatAutoRoleSettings(refreshed)}`;
  }

  const userRole = interaction.options.getRole('user_role');
  const botRole = interaction.options.getRole('bot_role');
  for (const role of [userRole, botRole]) {
    if (!role) continue;

    if (role.id === guildId || ('managed' in role && role.managed)) {
      await replyEphemeral(
        interaction,
        '自動ロールを設定できませんでした。@everyoneと連携管理ロールは対象外です。別のロールを指定してください。',
      );
      return null;
    }
  }
  if (!userRole && !botRole) {
    await replyEphemeral(
      interaction,
      '自動ロールを設定できませんでした。user_roleとbot_roleのどちらか、または両方を指定してください。',
    );
    return null;
  }
  const next = normalizeAutoRole(
    getSetting<AutoRoleSettings | null>(settings, 'autorole', null),
  );
  if (userRole) next.user_role_id = userRole.id;
  if (botRole) next.bot_role_id = botRole.id;
  deps.settings.set(guildId, 'autorole', next);
  const refreshed = new Map(settings);
  refreshed.set('autorole', next);
  return `自動ロールを設定しました。現在の設定：${formatAutoRoleSettings(refreshed)}`;
}

function handleBlacklist(
  deps: GuildDeps,
  guildId: string,
  sub: string,
  interaction: ChatInputCommandInteraction,
): string {
  const target = interaction.options.getUser('user', true);
  if (sub === 'add') {
    deps.store.addGuildBlacklist(
      guildId,
      target.id,
      interaction.options.getString('reason') ?? '',
    );
    return '対象ユーザーをブラックリストに追加しました。自動ロールの付与とロールパネルの操作ができなくなります。';
  }
  const existed = deps.store.isGuildBlacklisted(guildId, target.id);
  deps.store.removeGuildBlacklist(guildId, target.id);
  return existed
    ? '対象ユーザーをブラックリストから削除しました。'
    : '対象ユーザーはブラックリストに登録されていませんでした。変更はありません。';
}

function handleLogs(
  deps: GuildDeps,
  guildId: string,
  sub: string,
  interaction: ChatInputCommandInteraction,
): string | null {
  const eventType = interaction.options.getString('event', true);
  const targetId = (interaction.options.getString('target_id') ?? '').trim();
  if (targetId && !/^[0-9]{17,20}$/.test(targetId)) {
    return sub === 'disable'
      ? 'ログ送信先の設定を解除できませんでした。対象IDはDiscordのID（17〜20桁の数字）で指定してください。'
      : 'ログ送信先を設定できませんでした。対象IDはDiscordのID（17〜20桁の数字）で指定してください。';
  }
  const key = eventType.startsWith('thread')
    ? threadLogSettingKey(eventType, targetId)
    : voiceLogSettingKey(eventType, targetId);
  if (key === '') return null;
  if (sub === 'disable') {
    const existed =
      getSetting(deps.settings.getAll(guildId), `log.${key}`, null) !== null;
    deps.settings.set(guildId, `log.${key}`, null);
    return existed
      ? 'ログ送信先の設定を解除しました。'
      : 'そのログ送信先は設定されていませんでした。変更はありません。';
  }
  const channel = interaction.options.getChannel('channel', true);
  deps.settings.set(guildId, `log.${key}`, channel.id);
  if (eventType.startsWith('thread')) {
    return `ログ送信先を <#${channel.id}> に設定しました。スレッド作成ログでは、カテゴリー別設定が全体設定より優先されます。`;
  }
  if (eventType.startsWith('voice')) {
    return `ログ送信先を <#${channel.id}> に設定しました。ボイスチャンネルのログでは、チャンネル別設定がカテゴリー別設定や全体設定より優先されます。`;
  }
  return `ログ送信先を <#${channel.id}> に設定しました。`;
}

async function handleSticky(
  deps: GuildDeps,
  guildId: string,
  sub: string,
  interaction: ChatInputCommandInteraction,
): Promise<string> {
  const channel = interaction.options.getChannel('channel', true);
  if (sub === 'remove') {
    const current = deps.store.getStickyMessage(guildId, channel.id);
    deps.store.removeStickyMessage(guildId, channel.id);
    if (current?.messageId) {
      try {
        await deleteChannelMessage(deps.client, channel.id, current.messageId);
      } catch (error) {
        if (!isNotFoundError(error)) throw error;
      }
    }
    return current
      ? '固定メッセージの設定を解除しました。'
      : '固定メッセージは設定されていませんでした。変更はありません。';
  }
  const content = interaction.options.getString('message', true);
  const current = deps.store.getStickyMessage(guildId, channel.id);

  deps.store.setStickyMessage({
    guildId,
    channelId: channel.id,
    messageId: current?.messageId ?? '',
    content,
  });
  const sent = await moveSticky(deps, {
    guildId,
    channelId: channel.id,
    messageId: current?.messageId ?? '',
    content,
  });
  if (!sent) {
    return '固定メッセージを投稿できませんでした。設定が変更または解除された可能性があります。もう一度設定してください。';
  }
  deps.store.updateStickyMessageId(guildId, channel.id, '', sent.id);
  return '固定メッセージを設定しました。このチャンネルでメンバーが投稿するたびに、最下部へ再投稿します。';
}

async function handleRolePanel(
  deps: GuildDeps,
  guildId: string,
  sub: string,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (sub === 'remove') {
    const messageId = interaction.options.getString('message_id', true);
    const channel = interaction.options.getChannel('channel', true);

    if (
      getSetting(
        deps.settings.getAll(guildId),
        `role-panel:${messageId}`,
        null,
      ) === null
    ) {
      await replyEphemeral(
        interaction,
        'ロールパネルを削除できませんでした。指定したメッセージは登録済みのロールパネルではありません。message_idを確認してください。',
      );
      return;
    }
    try {
      await deleteChannelMessage(deps.client, channel.id, messageId);
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }
    deps.settings.set(guildId, `role-panel:${messageId}`, null);
    auditAdminAction({
      action: 'role-panel.remove',
      actorId: interaction.user.id,
      guildId,
      targetId: messageId,
    });
    await replyEphemeral(interaction, 'ロールパネルを削除しました。');
    return;
  }
  const channel = interaction.options.getChannel('channel', true);
  const title = interaction.options.getString('title', true);
  const buttons: ButtonBuilder[] = [];
  const roleIds: string[] = [];
  for (let index = 1; index <= 5; index++) {
    const role = interaction.options.getRole(`role${index}`);
    if (!role) continue;

    if (roleIds.includes(role.id)) continue;
    if (role.id === guildId || ('managed' in role && role.managed)) {
      await replyEphemeral(
        interaction,
        'ロールパネルを投稿できませんでした。@everyoneと連携管理ロールは対象外です。別のロールを指定してください。',
      );
      return;
    }
    roleIds.push(role.id);
    const label =
      interaction.options.getString(`label${index}`) || `ロール ${index}`;
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`star-role:${role.id}`)
        .setStyle(ButtonStyle.Secondary)
        .setLabel(Array.from(label).slice(0, 80).join('')),
    );
  }
  if (buttons.length === 0) {
    await replyEphemeral(
      interaction,
      'ロールパネルを投稿できませんでした。登録するロールを1つ以上指定してください。',
    );
    return;
  }
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
  const sent = await sendChannelEmbed(
    deps.client,
    channel.id,
    buildRolePanelEmbed(title),
    {components: [row]},
  );
  deps.settings.set(guildId, `role-panel:${sent.id}`, roleIds);
  auditAdminAction({
    action: 'role-panel.create',
    actorId: interaction.user.id,
    guildId,
    targetId: sent.id,
    fields: {role_count: roleIds.length},
  });
  await replyEphemeral(interaction, 'ロールパネルを投稿しました。');
}

/**
 * 📌 ロールパネルボタンの付与
 * star-role:<roleId> ボタンを受け、
 * パネル登録済みロールかとブラックリスト対象でないかを確認してからロールを付与する。
 * 拒否時は本人だけに見える応答を返し、ブラックリスト拒否は autorole_refused ログにも残す。
 * 付与失敗（権限・ロール順序など）はエラーログに残し、
 * 利用者には管理者への問い合わせを促す。
 */
export async function handleRolePanelButton(
  deps: GuildDeps,
  interaction: ButtonInteraction,
): Promise<void> {
  const guildId = interaction.guildId ?? '';
  const userId = interaction.user.id;
  const messageId = interaction.message?.id ?? '';
  const match = /^star-role:(\d+)$/.exec(interaction.customId);
  if (!guildId || !userId || !messageId || !match) {
    await interaction.reply({
      content:
        'このロールパネルは使用できません。管理者にお問い合わせください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const settings = deps.settings.getAll(guildId);
  const allowedRoles = getSetting<unknown>(
    settings,
    `role-panel:${messageId}`,
    [],
  );
  const roleId = match[1]!;
  if (!Array.isArray(allowedRoles) || !allowedRoles.includes(roleId)) {
    await interaction.reply({
      content:
        'ロールを付与できませんでした。このロールはパネルに登録されていません。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (deps.store.isGuildBlacklisted(guildId, userId)) {
    logger.warn('role_panel_denied_by_blacklist', {
      guild_id: guildId,
      user_id: userId,
      event_id: interaction.id,
    });
    await sendLogEmbed(deps, settings, 'autorole_refused', {
      title: 'ロールパネル操作の拒否',
      color: LOG_COLORS.red,
      description: `ブラックリスト対象のため、ロールパネル操作を拒否しました：<@${userId}>（\`${userId}\`）`,
    });
    await interaction.reply({
      content: 'ロールを付与できませんでした。管理者にお問い合わせください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await interaction.deferUpdate();
  try {
    await addGuildRole(deps.client, guildId, userId, roleId);
    auditAdminAction({
      action: 'role-panel.grant',
      actorId: userId,
      guildId,
      targetId: roleId,
    });
    await interaction.followUp({
      content: 'ロールを付与しました。',
      flags: MessageFlags.Ephemeral,
    });
  } catch (error) {
    logger.error('role_panel_grant_failed', {
      guild_id: guildId,
      user_id: userId,
      role_id: roleId,
      error: errorMessage(error),
    });
    await interaction.followUp({
      content:
        'ロールを付与できませんでした。権限やロールの順序を確認するよう、管理者にお問い合わせください。',
      flags: MessageFlags.Ephemeral,
    });
  }
}
