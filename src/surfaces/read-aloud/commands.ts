import {ChannelType, SlashCommandBuilder} from 'discord.js';
import type {
  RESTPostAPIApplicationCommandsJSONBody,
  SlashCommandSubcommandBuilder,
} from 'discord.js';

const JOIN_COMMAND = new SlashCommandBuilder()
  .setName('join')
  .setDescription('ボイスチャンネルに接続します')
  .addChannelOption(option =>
    option
      .setName('channel')
      .setDescription('接続先のボイスチャンネル')
      .setRequired(true)
      .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice),
  );

const LEAVE_COMMAND = new SlashCommandBuilder()
  .setName('leave')
  .setDescription('接続中のボイスチャンネルから退出します');

const SAY_COMMAND = new SlashCommandBuilder()
  .setName('say')
  .setDescription('入力した文章を読み上げます')
  .addStringOption(option =>
    option
      .setName('text')
      .setDescription('読み上げる文章（1000字まで）')
      .setRequired(true)
      .setMaxLength(1000),
  );

function addSettingsOptions(
  builder: SlashCommandSubcommandBuilder,
): SlashCommandSubcommandBuilder {
  return builder
    .addBooleanOption(option =>
      option
        .setName('enabled')
        .setDescription('自動読み上げを有効にするかどうか'),
    )
    .addIntegerOption(option =>
      option
        .setName('speaker')
        .setDescription('話者（名前で検索できます）')
        .setAutocomplete(true)
        .setMinValue(0)
        .setMaxValue(100000),
    )
    .addNumberOption(option =>
      option
        .setName('speed')
        .setDescription('話速（0.5〜2.0、既定値は1.0）')
        .setMinValue(0.5)
        .setMaxValue(2.0),
    )
    .addNumberOption(option =>
      option
        .setName('volume')
        .setDescription('音量（0.0〜2.0、既定値は1.0）')
        .setMinValue(0.0)
        .setMaxValue(2.0),
    );
}

function settingsCommand(name: string, description: string) {
  return new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .addSubcommand(sub =>
      sub.setName('show').setDescription('現在の読み上げ設定を表示します'),
    )
    .addSubcommand(sub =>
      addSettingsOptions(
        sub
          .setName('set')
          .setDescription('指定した項目だけ読み上げ設定を変更します'),
      ),
    )
    .addSubcommand(sub =>
      sub
        .setName('reset')
        .setDescription('読み上げ設定を削除し、既定値に戻します'),
    );
}

const CONFIG_COMMAND = settingsCommand(
  'config',
  '自分の読み上げ設定を管理します',
);
const GUILD_CONFIG_COMMAND = settingsCommand(
  'guild-config',
  'サーバーの読み上げ設定を管理します（変更にはサーバー管理権限が必要です）',
);

function addTargetOption(
  builder: SlashCommandSubcommandBuilder,
): SlashCommandSubcommandBuilder {
  return builder.addStringOption(option =>
    option
      .setName('target')
      .setDescription(
        '辞書の対象（サーバー用の変更にはサーバー管理権限が必要です）',
      )
      .addChoices(
        {name: '自分用', value: 'user'},
        {name: 'サーバー用', value: 'guild'},
      ),
  );
}

const DICTIONARY_COMMAND = new SlashCommandBuilder()
  .setName('dictionary')
  .setDescription('読み上げ辞書の単語と読みを管理します')
  .addSubcommand(sub =>
    addTargetOption(
      sub
        .setName('add')
        .setDescription('単語の読みを登録します')
        .addStringOption(option =>
          option
            .setName('word')
            .setDescription('登録する単語')
            .setRequired(true)
            .setMaxLength(100),
        )
        .addStringOption(option =>
          option
            .setName('reading')
            .setDescription('単語の読み（かな）')
            .setRequired(true)
            .setMaxLength(100),
        ),
    ),
  )
  .addSubcommand(sub =>
    addTargetOption(
      sub
        .setName('remove')
        .setDescription('単語の読みを削除します')
        .addStringOption(option =>
          option
            .setName('word')
            .setDescription('削除する単語')
            .setRequired(true)
            .setMaxLength(100),
        ),
    ),
  )
  .addSubcommand(sub =>
    addTargetOption(
      sub
        .setName('list')
        .setDescription('登録済みの単語と読みを一覧表示します'),
    ),
  );

const SPEAKERS_COMMAND = new SlashCommandBuilder()
  .setName('speakers')
  .setDescription('利用できる話者（声）の一覧を表示します');

const TRANSCRIBE_COMMAND = new SlashCommandBuilder()
  .setName('transcribe')
  .setDescription('ボイスチャンネルの発言を文字起こしします')
  .addSubcommand(sub =>
    sub
      .setName('start')
      .setDescription('文字起こしを開始します（サーバー管理権限が必要です）')
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('文字起こしの投稿先（省略時はこのチャンネル）')
          .addChannelTypes(ChannelType.GuildText),
      ),
  )
  .addSubcommand(sub =>
    sub
      .setName('stop')
      .setDescription('文字起こしを停止します（サーバー管理権限が必要です）'),
  )
  .addSubcommand(sub =>
    sub.setName('status').setDescription('文字起こしの状態を表示します'),
  );

/**
 * ------------------
 * 読み上げBotのコマンド定義一覧
 * ------------------
 * join・leave・say・config・guild-config・dictionary・speakers・transcribe の8件を
 * 登録用JSONとして凍結する。say は1000字、辞書の単語と読みは各100字までを定義側で制限する。
 */
export const READ_ALOUD_COMMANDS: readonly RESTPostAPIApplicationCommandsJSONBody[] =
  Object.freeze([
    JOIN_COMMAND.toJSON(),
    LEAVE_COMMAND.toJSON(),
    SAY_COMMAND.toJSON(),
    CONFIG_COMMAND.toJSON(),
    GUILD_CONFIG_COMMAND.toJSON(),
    DICTIONARY_COMMAND.toJSON(),
    SPEAKERS_COMMAND.toJSON(),
    TRANSCRIBE_COMMAND.toJSON(),
  ]);
