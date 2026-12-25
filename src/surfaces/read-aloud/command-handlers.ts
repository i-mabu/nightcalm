import {MessageFlags} from 'discord.js';
import type {ChatInputCommandInteraction} from 'discord.js';
import {redactSecretsInText} from '../../platform/logger.js';
import {truncateLines} from '../../platform/text.js';
import type {ReadAloudSettings} from './settings.js';
import type {ReadAloudVoiceService} from './service.js';
import {errorMessage, hasServerAdminPermission} from '../shared/shared.js';
import type {GuildSettings} from '../../platform/guild-settings.js';
import {
  canUseStaffOperation,
  requiredStaffRank,
  staffPermissionMessage,
} from '../shared/staff-roles.js';

/**
 * 🤖 読み上げコマンドの依存
 * 設定・辞書・文字起こしの操作は全て ReadAloudVoiceService 経由にし、
 * ハンドラー側は権限確認と返信文の組み立てだけを持つ。
 */
export interface ReadAloudCommandDeps {
  service: ReadAloudVoiceService;

  settings?: GuildSettings;
}

/**
 * 🤖 コマンド完了の通知口
 * 実行ログへ結果を渡すためのコールバック。error があれば失敗、outcome の denied は
 * 権限不足で断った場合を表し、どちらも無ければ正常終了として記録される。
 */
export interface CommandDone {
  (error?: unknown, outcome?: string): void;
}

/**
 * ⚠️ 利用者に見せるエラー要約
 * 秘密情報を伏せ、空白を畳んで200コードポイントまでに切り詰める。
 * 空になった場合は原因不明として返し、内部の例外文をそのまま晒さない。
 */
export function userErrorSummary(error: unknown): string {
  const cleaned = redactSecretsInText(errorMessage(error))
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(cleaned).slice(0, 200).join('') || '原因不明のエラーです';
}

/**
 * 📌 メンション無効の返信指定
 * parse を空にして凍結した allowedMentions。辞書一覧や話者一覧のように
 * 利用者入力を含む返信で、意図しないメンション通知を防ぐ。
 */
export const NO_MENTIONS = Object.freeze({parse: Object.freeze([] as never[])});

function canUseStaff(
  deps: ReadAloudCommandDeps,
  command: ChatInputCommandInteraction,
  requiredRank: number,
): boolean {
  if (!deps.settings) {
    return hasServerAdminPermission(command.memberPermissions?.bitfield);
  }
  return canUseStaffOperation(
    deps.settings,
    command.guildId ?? '',
    command,
    requiredRank,
  );
}

function formatSettings(
  settings: ReadAloudSettings,
  speakerLabel: string,
): string {
  return [
    `自動読み上げ：${settings.enabled ? '有効' : '無効'}`,
    `話者：${speakerLabel}`,
    `話速：${settings.speed}`,
    `音量：${settings.volume}`,
  ].join('\n');
}

/**
 * ⚙️ 読み上げ設定コマンドの応答
 * サーバー用は表示だけ全員に開き、変更とリセットは近侍・月主の役職を要求する。
 * set は指定された項目だけを差分として渡し、1項目も無ければ変更せずに案内する。
 */
export async function handleSettingsCommand(
  deps: ReadAloudCommandDeps,
  command: ChatInputCommandInteraction,
  scope: 'guild' | 'user',
  done: CommandDone,
): Promise<void> {
  const {service} = deps;
  const guildId = command.guildId ?? '';
  const userId = command.user.id;
  const sub = command.options.getSubcommand();
  const scopeLabel = scope === 'guild' ? 'サーバー' : 'あなた';

  const requiredRank = requiredStaffRank(
    scope === 'guild' ? 'guild-config' : 'config',
    sub,
  );
  if (requiredRank !== null && !canUseStaff(deps, command, requiredRank)) {
    await command.reply({
      content: `${staffPermissionMessage(requiredRank)}サーバーの読み上げ設定は変更できませんでした。`,
      flags: MessageFlags.Ephemeral,
    });
    done(undefined, 'denied');
    return;
  }

  if (sub === 'show') {
    const settings = service.resolvedSettings(
      guildId,
      scope === 'user' ? userId : undefined,
    );
    const label = await service.speakerLabel(settings.speaker_id);
    await command.reply({
      content: `${scopeLabel}の現在の読み上げ設定です。\n${formatSettings(settings, label)}`,
      flags: MessageFlags.Ephemeral,
    });
    done();
    return;
  }

  if (sub === 'reset') {
    const deleted = service.resetSettings({
      scope,
      guildId,
      userId,
      actor: userId,
    });
    await command.reply({
      content: deleted
        ? `${scopeLabel}の読み上げ設定を削除し、既定値に戻しました。`
        : `${scopeLabel}の読み上げ設定は保存されていなかったため、変更はありません。`,
      flags: MessageFlags.Ephemeral,
    });
    done();
    return;
  }

  const patch: Partial<ReadAloudSettings> = {};
  const enabled = command.options.getBoolean('enabled');
  if (enabled !== null) patch.enabled = enabled;
  const speaker = command.options.getInteger('speaker');
  if (speaker !== null) patch.speaker_id = speaker;
  const speed = command.options.getNumber('speed');
  if (speed !== null) patch.speed = speed;
  const volume = command.options.getNumber('volume');
  if (volume !== null) patch.volume = volume;
  if (Object.keys(patch).length === 0) {
    await command.reply({
      content:
        '読み上げ設定を変更できませんでした。変更する項目を1つ以上指定してください。',
      flags: MessageFlags.Ephemeral,
    });
    done();
    return;
  }
  try {
    const next = service.updateSettings({
      scope,
      guildId,
      userId,
      actor: userId,
      patch,
    });
    const label = await service.speakerLabel(next.speaker_id);
    await command.reply({
      content: `${scopeLabel}の読み上げ設定を更新しました。\n${formatSettings(next, label)}`,
      flags: MessageFlags.Ephemeral,
    });
    done();
  } catch (error) {
    await command.reply({
      content: `読み上げ設定を更新できませんでした。${userErrorSummary(error)}。入力内容を確認して、もう一度お試しください。`,
      flags: MessageFlags.Ephemeral,
    });
    done(error);
  }
}

/**
 * 🤖 読み上げ辞書コマンドの応答
 * 対象の既定は自分用で、サーバー用の登録と削除だけ近侍・月主の役職を要求する。
 * 一覧は1900文字までに切り詰め、登録の失敗は要約した理由とともに本人だけへ返す。
 */
export async function handleDictionaryCommand(
  deps: ReadAloudCommandDeps,
  command: ChatInputCommandInteraction,
  done: CommandDone,
): Promise<void> {
  const {service} = deps;
  const guildId = command.guildId ?? '';
  const userId = command.user.id;
  const sub = command.options.getSubcommand();
  const target = command.options.getString('target') ?? 'user';
  const scope: 'guild' | 'user' = target === 'guild' ? 'guild' : 'user';
  const scopeLabel = scope === 'guild' ? 'サーバー用' : '自分用';

  const requiredRank = requiredStaffRank('dictionary', sub, scope);
  if (requiredRank !== null && !canUseStaff(deps, command, requiredRank)) {
    await command.reply({
      content: `${staffPermissionMessage(requiredRank)}サーバー用辞書は変更できませんでした。`,
      flags: MessageFlags.Ephemeral,
    });
    done(undefined, 'denied');
    return;
  }

  if (sub === 'list') {
    const entries = service.listDictionaryEntries({scope, guildId, userId});
    if (entries.length === 0) {
      await command.reply({
        content: `${scopeLabel}辞書に登録されている単語はありません。`,
        flags: MessageFlags.Ephemeral,
      });
    } else {
      const lines = entries.map(entry => `${entry.word} → ${entry.reading}`);
      await command.reply({
        content: truncateLines(
          lines,
          1900,
          `${scopeLabel}辞書の登録一覧（${entries.length}件）`,
        ),
        flags: MessageFlags.Ephemeral,
        allowedMentions: NO_MENTIONS,
      });
    }
    done();
    return;
  }

  const word = command.options.getString('word') ?? '';
  if (sub === 'add') {
    const reading = command.options.getString('reading') ?? '';
    try {
      service.addDictionaryEntry({
        scope,
        guildId,
        userId,
        word,
        reading,
        actor: userId,
      });
      await command.reply({
        content: `${scopeLabel}辞書に登録しました：「${word}」→「${reading}」`,
        flags: MessageFlags.Ephemeral,
        allowedMentions: NO_MENTIONS,
      });
      done();
    } catch (error) {
      await command.reply({
        content: `辞書に登録できませんでした。${userErrorSummary(error)}。単語と読みを確認して、もう一度お試しください。`,
        flags: MessageFlags.Ephemeral,
      });
      done(error);
    }
    return;
  }

  const removed = service.removeDictionaryEntry({scope, guildId, userId, word});
  await command.reply({
    content: removed
      ? `${scopeLabel}辞書から「${word}」を削除しました。`
      : `${scopeLabel}辞書に「${word}」の登録はありませんでした。変更はありません。`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  });
  done();
}

/**
 * 🤖 文字起こしコマンドの応答
 * status・開始・停止ともメンバー全員が使える。投稿先の指定が無ければ
 * 実行したチャンネルを使い、開始は接続待ちがあるため先に defer してから結果を書き換える。
 */
export async function handleTranscribeCommand(
  deps: ReadAloudCommandDeps,
  command: ChatInputCommandInteraction,
  done: CommandDone,
): Promise<void> {
  const {service} = deps;
  const guildId = command.guildId ?? '';
  const userId = command.user.id;
  const sub = command.options.getSubcommand();

  if (sub === 'status') {
    const config = service.transcriptionConfig(guildId);
    const active = service.transcriptionActive(guildId);
    await command.reply({
      content: [
        `文字起こし：${config.enabled ? '有効' : '無効'}`,
        `投稿先：${config.channelId ? `<#${config.channelId}>` : '未設定'}`,
        `受信状態：${active ? '発言を受信しています' : '停止しています'}`,
      ].join('\n'),
      flags: MessageFlags.Ephemeral,
    });
    done();
    return;
  }

  const requiredRank = requiredStaffRank('transcribe', sub);
  if (requiredRank !== null && !canUseStaff(deps, command, requiredRank)) {
    await command.reply({
      content: `${staffPermissionMessage(requiredRank)}文字起こしの開始と停止はできませんでした。`,
      flags: MessageFlags.Ephemeral,
    });
    done(undefined, 'denied');
    return;
  }

  if (sub === 'stop') {
    const wasActive =
      service.transcriptionActive(guildId) ||
      service.transcriptionConfig(guildId).enabled;
    service.stopTranscription(guildId, userId);
    await command.reply({
      content: wasActive
        ? '文字起こしを停止しました。'
        : '文字起こしは開始されていませんでした。変更はありません。',
      flags: MessageFlags.Ephemeral,
    });
    done();
    return;
  }

  const channel = command.options.getChannel('channel');
  const textChannelId = channel?.id ?? command.channelId;
  await command.deferReply({flags: MessageFlags.Ephemeral});
  try {
    const guild = command.guild;
    if (!guild) throw new Error('サーバーとチャンネルの情報が不足しています');
    await service.startTranscription({
      guildId,
      textChannelId,
      actor: userId,
      adapterCreator: guild.voiceAdapterCreator,
    });
    await command.editReply({
      content: `文字起こしを開始しました。発言の文字起こしは <#${textChannelId}> に投稿されます。`,
    });
    done();
  } catch (error) {
    await command.editReply({
      content: `文字起こしを開始できませんでした。${userErrorSummary(error)}。接続状態を確認して、もう一度お試しください。`,
    });
    done(error);
  }
}
