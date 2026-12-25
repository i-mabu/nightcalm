import {ChannelType, Events, MessageFlags} from 'discord.js';
import type {Guild, GuildMember, Interaction} from 'discord.js';
import {logCommandExecution, logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {errorMessage} from '../shared/shared.js';
import {cleanupStaleTemps} from './vc-auto.js';
import {
  dispatchBackstageCommand,
  dispatchCommand,
} from '../general/dispatcher.js';
import {PRIVATE_BOT_MESSAGE} from '../../domains/access/access.js';
import {handleRolePanelButton} from './admin.js';
import {handleTicketButton} from '../general/tickets.js';
import {
  handleInviteButton,
  handleInvitePanelButton,
} from '../shared/invite-handler.js';
import {InviteTracker} from '../shared/invite-tracker.js';
import {handleGameButton} from '../general/games-handler.js';
import {handleRecruitButton, handleRecruitModal} from '../general/recruit.js';
import {GuildState} from '../shared/state.js';
import {allowed, displayNameOf, guard} from './event-shared.js';
import {
  handleMemberAdd,
  handleMemberRemove,
  handleMemberUpdate,
  handleThreadCreate,
  handleVoiceStateUpdate,
} from './member-events.js';
import {
  backfillMessageCache,
  handleMessageBulkDelete,
  handleMessageCreate,
  handleMessageDelete,
  handleMessageUpdate,
} from './message-events.js';

/**
 * ⚠️ ボタン・モーダル失敗時の汎用案内
 * 例外の詳細はログ側に残し、利用者には本人だけに見える汎用文面を返す。
 * 既に応答済みなら followUp、未応答なら reply を使い、返信自体の失敗は記録だけする。
 */
async function replyGenericInteractionError(
  interaction: Interaction,
): Promise<void> {
  const content =
    '処理を完了できませんでした。時間をおいて、もう一度お試しください。';
  try {
    if (!interaction.isRepliable()) return;
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({
        content,
        flags: MessageFlags.Ephemeral,
      });
    } else {
      await interaction.reply({content, flags: MessageFlags.Ephemeral});
    }
  } catch (replyError) {
    logger.warn('interaction_error_reply_failed', {
      interaction_id: interaction.id,
      error: replyError,
    });
  }
}

async function handleInteraction(
  deps: GuildDeps,
  interaction: Interaction,
  dispatch: typeof dispatchCommand = dispatchCommand,
): Promise<void> {
  if (interaction.isAutocomplete()) {
    await interaction.respond([]);
    return;
  }
  if (interaction.isButton()) {
    if (dispatch === dispatchBackstageCommand) return;
    if (!allowed(deps, interaction.guildId)) {
      await interaction.reply({
        content: PRIVATE_BOT_MESSAGE,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const startedAt = performance.now();

    const buttonKind = interaction.customId.split(':')[0] ?? 'button';
    try {
      const handled =
        (await handleGameButton(deps, interaction)) ||
        (await handleTicketButton(deps, interaction)) ||
        (await handleInvitePanelButton(deps, interaction)) ||
        (await handleInviteButton(deps, interaction)) ||
        (await handleRecruitButton(deps, interaction));
      if (!handled && interaction.customId.startsWith('star-role:')) {
        await handleRolePanelButton(deps, interaction);
      }

      logCommandExecution({
        command: buttonKind,
        route: 'button',
        guildId: interaction.guildId ?? undefined,
        channelId: interaction.channelId ?? undefined,
        userId: interaction.user.id,
        interactionId: interaction.id,
        durationMs: performance.now() - startedAt,
        outcome:
          handled || interaction.customId.startsWith('star-role:')
            ? 'ok'
            : 'ignored',
      });
    } catch (error) {
      logCommandExecution({
        command: buttonKind,
        route: 'button',
        guildId: interaction.guildId ?? undefined,
        channelId: interaction.channelId ?? undefined,
        userId: interaction.user.id,
        interactionId: interaction.id,
        durationMs: performance.now() - startedAt,
        error,
      });
      await replyGenericInteractionError(interaction);
    }
    return;
  }
  if (interaction.isModalSubmit()) {
    if (dispatch === dispatchBackstageCommand) return;
    if (!allowed(deps, interaction.guildId)) {
      await interaction.reply({
        content: PRIVATE_BOT_MESSAGE,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const startedAt = performance.now();
    try {
      const handled = await handleRecruitModal(deps, interaction);
      logCommandExecution({
        command: interaction.customId.split(':')[0] ?? 'modal',
        route: 'modal',
        guildId: interaction.guildId ?? undefined,
        channelId: interaction.channelId ?? undefined,
        userId: interaction.user.id,
        interactionId: interaction.id,
        durationMs: performance.now() - startedAt,
        outcome: handled ? 'ok' : 'ignored',
      });
    } catch (error) {
      logCommandExecution({
        command: interaction.customId.split(':')[0] ?? 'modal',
        route: 'modal',
        guildId: interaction.guildId ?? undefined,
        channelId: interaction.channelId ?? undefined,
        userId: interaction.user.id,
        interactionId: interaction.id,
        durationMs: performance.now() - startedAt,
        error,
      });
      await replyGenericInteractionError(interaction);
    }
    return;
  }
  if (!interaction.isChatInputCommand()) return;

  const command = interaction.commandName;
  const userId = interaction.user.id;
  let subcommand: string | undefined;
  try {
    subcommand = interaction.options.getSubcommand(false) ?? undefined;
  } catch {
    // 🤖 サブコマンドが無いコマンド
    // getSubcommand は未定義時に例外を投げるため、ログ上は未指定として扱う。
    subcommand = undefined;
  }
  const startedAt = performance.now();
  const base = {
    command,
    subcommand,
    guildId: interaction.guildId ?? undefined,
    channelId: interaction.channelId,
    userId,
    interactionId: interaction.id,
  };
  try {
    const outcome = await dispatch(deps, interaction);
    logCommandExecution({
      ...base,
      durationMs: performance.now() - startedAt,
      outcome,
    });
  } catch (error) {
    logCommandExecution({
      ...base,
      durationMs: performance.now() - startedAt,
      error,
    });
    logger.error('command_failed', {
      command,
      subcommand,
      guild_id: interaction.guildId ?? undefined,
      user_id: userId,
      interaction_id: interaction.id,
      error,
    });

    try {
      if (interaction.deferred) {
        await interaction.editReply({
          content:
            '処理を完了できませんでした。時間をおいて、もう一度お試しください。',
        });
      } else if (!interaction.replied) {
        await interaction.reply({
          content:
            '処理を完了できませんでした。時間をおいて、もう一度お試しください。',
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (replyError) {
      logger.warn('command_error_reply_failed', {
        command,
        interaction_id: interaction.id,
        error: replyError,
      });
    }
  }
}

async function handleGuildCreate(deps: GuildDeps, guild: Guild): Promise<void> {
  if (!allowed(deps, guild.id)) return;
  const {state} = deps;
  state.guildNames.set(guild.id, guild.name);

  const prefix = `${guild.id}:`;
  for (const map of [
    state.memberNames,
    state.memberRoles,
    state.channelParents,
    state.voiceChannels,
  ]) {
    for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
  }
  for (const channel of guild.channels.cache.values()) {
    if (
      (channel.type === ChannelType.GuildVoice ||
        channel.type === ChannelType.GuildStageVoice) &&
      channel.parentId
    ) {
      state.channelParents.set(
        GuildState.key(guild.id, channel.id),
        channel.parentId,
      );
    }
  }

  let members: Iterable<GuildMember> = guild.members.cache.values();
  try {
    members = (await guild.members.fetch()).values();
  } catch (error) {
    logger.warn('guild_members_fetch_failed', {
      guild_id: guild.id,
      error: errorMessage(error),
    });
  }
  for (const member of members) {
    state.memberRoles.set(
      GuildState.key(guild.id, member.user.id),
      new Set(member.roles.cache.keys()),
    );
    state.setMemberName(guild.id, member.user.id, displayNameOf(member));
  }
  for (const voiceState of guild.voiceStates.cache.values()) {
    if (voiceState.channelId) {
      state.voiceChannels.set(
        GuildState.key(guild.id, voiceState.id),
        voiceState.channelId,
      );
    }
  }

  await cleanupStaleTemps(deps, guild.id);
}

/**
 * 📌 星燈参加時のサーバー登録
 * 許可サーバーへの参加（GuildCreate）でサーバーIDと名前を store へ upsert する。
 * 許可外サーバーでは何も記録しない。
 */
export async function handleGeneralGuildCreate(
  deps: GuildDeps,
  guild: Guild,
): Promise<void> {
  if (!allowed(deps, guild.id)) return;
  deps.store.upsertGuild({guildId: guild.id, name: guild.name});
}

/**
 * 🎯 星燈のイベント登録
 * InteractionCreate を通常コマンド用ディスパッチャへ、
 * GuildCreate をサーバー登録へ接続する。各ハンドラの失敗は guard が記録し、
 * 登録自体は同期で終える。
 */
export function registerGeneralEvents(deps: GuildDeps): void {
  const {client} = deps;

  client.on(Events.InteractionCreate, interaction => {
    guard('INTERACTION_CREATE', () => handleInteraction(deps, interaction));
  });
  client.on(Events.GuildCreate, guild => {
    guard('GUILD_CREATE', () => handleGeneralGuildCreate(deps, guild));
  });
}

/**
 * 🎯 影縫のイベント登録
 * メンバー参加・退出・更新、ボイス状態、スレッド作成、メッセージ作成・編集・削除・
 * 一括削除、招待の作成・削除を各ハンドラへ接続する。GuildCreate と ClientReady では招待ス
 * ナップショット同期とメッセージキャッシュの補完も起動し、
 * GuildDelete ではそのサーバーの状態を消す。
 */
export function registerBackstageEvents(deps: GuildDeps): void {
  const {client, state} = deps;

  const inviteTracker = new InviteTracker(deps);

  client.on(Events.InteractionCreate, interaction => {
    guard('INTERACTION_CREATE', () =>
      handleInteraction(deps, interaction, dispatchBackstageCommand),
    );
  });

  client.on(Events.GuildCreate, guild => {
    guard('GUILD_CREATE', () => handleGuildCreate(deps, guild));
  });

  client.on(Events.GuildCreate, guild => {
    guard('INVITE_SYNC', () => inviteTracker.syncGuild(guild));
  });

  client.on(Events.GuildCreate, guild => {
    guard('MESSAGE_CACHE_BACKFILL', () => backfillMessageCache(deps, guild));
  });

  client.on(Events.ClientReady, readyClient => {
    for (const guild of readyClient.guilds.cache.values()) {
      guard('MESSAGE_CACHE_BACKFILL', () => backfillMessageCache(deps, guild));
    }
  });
  client.on(Events.GuildDelete, guild => {
    state.clearGuild(guild.id);
  });
  const trackChannel = (
    guildId: string,
    channelId: string,
    type: ChannelType,
    parentId: string | null,
  ) => {
    if (!allowed(deps, guildId)) return;
    const key = GuildState.key(guildId, channelId);
    if (
      (type === ChannelType.GuildVoice ||
        type === ChannelType.GuildStageVoice) &&
      parentId
    ) {
      state.channelParents.set(key, parentId);
    } else {
      state.channelParents.delete(key);
    }
  };
  client.on(Events.ChannelCreate, channel => {
    if ('guild' in channel && channel.guild)
      trackChannel(
        channel.guild.id,
        channel.id,
        channel.type,
        channel.parentId,
      );
  });
  client.on(Events.ChannelUpdate, (oldChannel, newChannel) => {
    if ('guild' in newChannel && newChannel.guild) {
      trackChannel(
        newChannel.guild.id,
        newChannel.id,
        newChannel.type,
        newChannel.parentId,
      );
    }
  });
  client.on(Events.ChannelDelete, channel => {
    if ('guild' in channel && channel.guild) {
      state.channelParents.delete(GuildState.key(channel.guild.id, channel.id));
    }
  });
  client.on(Events.GuildMemberAdd, member => {
    guard('GUILD_MEMBER_ADD', () => handleMemberAdd(deps, member));
  });
  client.on(Events.GuildMemberAdd, member => {
    guard('INVITE_MEMBER_ADD', () => inviteTracker.handleMemberAdd(member));
  });
  client.on(Events.GuildMemberRemove, member => {
    guard('GUILD_MEMBER_REMOVE', () => handleMemberRemove(deps, member));
  });
  client.on(Events.GuildMemberRemove, member => {
    guard('INVITE_MEMBER_REMOVE', () =>
      inviteTracker.handleMemberRemove(member),
    );
  });
  client.on(Events.InviteCreate, invite => {
    guard('INVITE_CREATE', () => inviteTracker.handleInviteCreate(invite));
  });
  client.on(Events.InviteDelete, invite => {
    guard('INVITE_DELETE', async () => {
      inviteTracker.handleInviteDelete(invite);
    });
  });
  client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
    guard('GUILD_MEMBER_UPDATE', () => handleMemberUpdate(deps, newMember));
  });
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    guard('VOICE_STATE_UPDATE', () =>
      handleVoiceStateUpdate(deps, oldState, newState),
    );
  });
  client.on(Events.ThreadCreate, (thread, newlyCreated) => {
    guard('THREAD_CREATE', () =>
      handleThreadCreate(deps, thread, newlyCreated),
    );
  });
  client.on(Events.MessageCreate, message => {
    guard('MESSAGE_CREATE', () => handleMessageCreate(deps, message));
  });
  client.on(Events.MessageUpdate, (oldMessage, newMessage) => {
    guard('MESSAGE_UPDATE', () => handleMessageUpdate(deps, newMessage));
  });
  client.on(Events.MessageDelete, message => {
    guard('MESSAGE_DELETE', () => handleMessageDelete(deps, message));
  });
  client.on(Events.MessageBulkDelete, (messages, channel) => {
    guard('MESSAGE_DELETE_BULK', () =>
      handleMessageBulkDelete(
        deps,
        [...messages.keys()],
        channel.id,
        channel.guildId,
      ),
    );
  });
}
