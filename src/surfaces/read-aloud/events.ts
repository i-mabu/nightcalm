import {ChannelType, Events, MessageFlags} from 'discord.js';
import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
  Interaction,
} from 'discord.js';
import type {BotId} from '../../platform/config.js';
import type {GuildSettings} from '../../platform/guild-settings.js';
import {logCommandExecution, logger} from '../../platform/logger.js';
import type {ReadAloudVoiceService} from './service.js';
import {PRIVATE_BOT_MESSAGE} from '../../domains/access/access.js';
import {
  NO_MENTIONS,
  handleDictionaryCommand,
  handleSettingsCommand,
  handleTranscribeCommand,
  userErrorSummary,
} from './command-handlers.js';
import type {CommandDone} from './command-handlers.js';
import {errorMessage} from '../shared/shared.js';

/**
 * 🤖 読み上げBotの配線材料
 * botId はログの識別用、client はイベント購読先、service は接続・読み上げ・
 * 文字起こしの実処理を持つ。settings は役職判定用で、未指定なら従来の管理権限判定に倒す。
 */
export interface ReadAloudDeps {
  botId: BotId;

  client: Client;

  service: ReadAloudVoiceService;

  settings?: GuildSettings;
}

/**
 * 🤖 読み上げBotのイベント購読
 * コマンド・メッセージ・ボイス状態の3種を購読する。Bot自身の移動や切断では退出し、
 * 接続先に人間がいなくなった場合も自動で退出する。処理の例外はログに残すだけで利用者へは返さない。
 */
export function registerReadAloudEvents(deps: ReadAloudDeps): void {
  const {client, service} = deps;

  client.on(Events.InteractionCreate, interaction => {
    void handleInteraction(deps, interaction).catch((error: unknown) => {
      logger.error('read_aloud_interaction_failed', {
        bot_id: deps.botId,
        error: errorMessage(error),
      });
    });
  });

  client.on(Events.MessageCreate, message => {
    if (message.author.bot || !message.guildId || !message.content) return;
    void service
      .maybeReadMessage(message.guildId, message.author.id, message.content)
      .catch((error: unknown) => {
        logger.warn('message_read_failed', {
          bot_id: deps.botId,
          guild_id: message.guildId ?? undefined,
          error: errorMessage(error),
        });
      });
  });

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guildId = newState.guild.id;
    const channelId = service.sessionChannelId(guildId);
    if (!channelId) return;

    if (client.user && newState.id === client.user.id) {
      if (newState.channelId !== channelId) {
        void service.leave(guildId).catch((error: unknown) => {
          logger.warn('voice_self_move_leave_failed', {
            bot_id: deps.botId,
            guild_id: guildId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
      return;
    }
    if (oldState.channelId !== channelId && newState.channelId !== channelId)
      return;
    const channel = newState.guild.channels.cache.get(channelId);
    if (!channel || !channel.isVoiceBased()) return;
    const nonBotMembers = channel.members.filter(
      member => !member.user.bot,
    ).size;
    void service
      .leaveIfAlone(guildId, nonBotMembers)
      .catch((error: unknown) => {
        logger.warn('voice_auto_leave_failed', {
          bot_id: deps.botId,
          guild_id: guildId,
          error: errorMessage(error),
        });
      });
  });
}

async function handleInteraction(
  deps: ReadAloudDeps,
  interaction: Interaction,
): Promise<void> {
  const {service} = deps;

  if (interaction.isAutocomplete()) {
    await handleAutocomplete(service, interaction);
    return;
  }
  if (!interaction.isChatInputCommand()) return;

  const command: ChatInputCommandInteraction = interaction;
  const name = command.commandName;
  const guildId = command.guildId ?? '';
  const userId = command.user.id;
  const startedAt = performance.now();
  let subcommand: string | undefined;
  try {
    subcommand = command.options.getSubcommand(false) ?? undefined;
  } catch {
    subcommand = undefined;
  }
  const done: CommandDone = (error, outcome) => {
    logCommandExecution({
      command: name,
      subcommand,
      guildId: guildId || undefined,
      channelId: command.channelId,
      userId,
      interactionId: command.id,
      botId: deps.botId,
      durationMs: performance.now() - startedAt,
      outcome,
      error,
    });
  };

  if (guildId !== '' && !service.isAllowedGuild(guildId)) {
    logger.info('unknown_guild_interaction_denied', {
      bot_id: deps.botId,
      guild_id: guildId,
      user_id: userId,
      command: name,
    });
    await command.reply({
      content: PRIVATE_BOT_MESSAGE,
      flags: MessageFlags.Ephemeral,
    });
    done(undefined, 'denied');
    try {
      await command.guild?.leave();
    } catch (error) {
      logger.warn('guild_guard_leave_failed', {guild_id: guildId, error});
    }
    return;
  }

  if (guildId === '') {
    await command.reply({
      content: 'このコマンドはサーバー内でのみ使用できます。',
      flags: MessageFlags.Ephemeral,
    });
    done(undefined, 'denied');
    return;
  }

  if (name === 'join') {
    const channel = command.options.getChannel('channel');
    if (
      !channel ||
      (channel.type !== ChannelType.GuildVoice &&
        channel.type !== ChannelType.GuildStageVoice)
    ) {
      await command.reply({
        content:
          'ボイスチャンネルに接続できませんでした。接続先のボイスチャンネルを指定してください。',
        flags: MessageFlags.Ephemeral,
      });
      done();
      return;
    }
    await command.deferReply({flags: MessageFlags.Ephemeral});
    try {
      const guild = command.guild;
      if (!guild) throw new Error('サーバーとチャンネルの情報が不足しています');
      await service.join(guildId, channel.id, guild.voiceAdapterCreator);
      await command.editReply({
        content:
          'ボイスチャンネルへの接続を開始しました。接続が完了するまで少しお待ちください。',
      });
      done();
    } catch (error) {
      await command.editReply({
        content: `ボイスチャンネルに接続できませんでした。${userErrorSummary(error)}。チャンネルと権限を確認して、もう一度お試しください。`,
      });
      done(error);
    }
    return;
  }

  if (name === 'leave') {
    const wasConnected = service.sessionChannelId(guildId) !== null;
    try {
      await service.leave(guildId);
      await command.reply({
        content: wasConnected
          ? 'ボイスチャンネルから退出しました。'
          : 'ボイスチャンネルには接続していませんでした。変更はありません。',
        flags: MessageFlags.Ephemeral,
      });
      done();
    } catch (error) {
      done(error);
      if (!command.replied && !command.deferred) {
        await command.reply({
          content: `ボイスチャンネルから退出できませんでした。${userErrorSummary(error)}。時間をおいて、もう一度お試しください。`,
          flags: MessageFlags.Ephemeral,
        });
      }
    }
    return;
  }

  if (name === 'say') {
    const text = command.options.getString('text') ?? '';
    if (!text.trim()) {
      await command.reply({
        content: '読み上げできませんでした。読み上げる文章を入力してください。',
        flags: MessageFlags.Ephemeral,
      });
      done();
      return;
    }
    await command.deferReply({flags: MessageFlags.Ephemeral});
    try {
      await service.speak(guildId, text, userId);
      await command.editReply({content: '読み上げキューに追加しました。'});
      done();
    } catch (error) {
      await command.editReply({
        content: `読み上げを受け付けできませんでした。${userErrorSummary(error)}。接続状態を確認して、もう一度お試しください。`,
      });
      done(error);
    }
    return;
  }

  if (name === 'transcribe') {
    await handleTranscribeCommand(deps, command, done);
    return;
  }

  if (name === 'config' || name === 'guild-config') {
    await handleSettingsCommand(
      deps,
      command,
      name === 'guild-config' ? 'guild' : 'user',
      done,
    );
    return;
  }

  if (name === 'dictionary') {
    await handleDictionaryCommand(deps, command, done);
    return;
  }

  if (name === 'speakers') {
    await command.deferReply({flags: MessageFlags.Ephemeral});
    try {
      const speakers = await service.listSpeakers();
      const lines = speakers.map(
        speaker => `${speaker.id}：${speaker.character}（${speaker.style}）`,
      );

      const chunks: string[] = [];
      let current =
        '利用できる話者の一覧です（ID：キャラクター（スタイル））。';
      for (const rawLine of lines) {
        const line = Array.from(rawLine).slice(0, 1900).join('');
        if (current.length + line.length + 1 > 1900) {
          chunks.push(current);
          current = line;
        } else {
          current += `\n${line}`;
        }
      }
      chunks.push(current);
      await command.editReply({
        content:
          lines.length === 0
            ? '利用できる話者が見つかりませんでした。'
            : (chunks[0] ?? ''),
        allowedMentions: NO_MENTIONS,
      });
      for (const chunk of chunks.slice(1)) {
        await command.followUp({
          content: chunk,
          flags: MessageFlags.Ephemeral,
          allowedMentions: NO_MENTIONS,
        });
      }
      done();
    } catch (error) {
      await command.editReply({
        content: `話者一覧を取得できませんでした。${userErrorSummary(error)}。時間をおいて、もう一度お試しください。`,
      });
      done(error);
    }
    return;
  }

  await command.reply({
    content: `このコマンドは利用できません：${name}`,
    flags: MessageFlags.Ephemeral,
  });
  done();
}

async function handleAutocomplete(
  service: ReadAloudVoiceService,
  interaction: AutocompleteInteraction,
): Promise<void> {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== 'speaker') {
    await interaction.respond([]);
    return;
  }
  try {
    const query = String(focused.value).toLowerCase();
    const speakers = await service.listSpeakers();
    const choices = speakers
      .filter(
        speaker =>
          !query ||
          speaker.character.toLowerCase().includes(query) ||
          speaker.style.toLowerCase().includes(query) ||
          String(speaker.id) === query,
      )
      .slice(0, 25)
      .map(speaker => ({
        name: Array.from(`${speaker.character}（${speaker.style}）`)
          .slice(0, 100)
          .join(''),
        value: speaker.id,
      }));
    await interaction.respond(choices);
  } catch {
    await interaction.respond([]);
  }
}
