import {
  ChannelType,
  SlashCommandBuilder,
  type SlashCommandSubcommandBuilder,
} from 'discord.js';

type Sub = SlashCommandSubcommandBuilder;

/**
 * ⚙️ 参加時メッセージ設定コマンド定義
 * /welcome set は送信先テキストチャンネルと本文（最大1000字、{user} 等のプレースホルダ可）
 * 、disable は設定解除を受け付ける。実行できる権限は登録側でサーバー管理に絞る。
 */
export const welcome = new SlashCommandBuilder()
  .setName('welcome')
  .setDescription(
    '参加時メッセージを設定します（近侍・月主の役職、またはサーバー管理権限が必要です）',
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('set')
      .setDescription('参加時に送るメッセージを設定します')
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('送信先チャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      )
      .addStringOption(option =>
        option
          .setName('message')
          .setDescription(
            '本文（{user}、{user_id}、{username}、{server}を使用できます）',
          )
          .setRequired(true)
          .setMaxLength(1000),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub.setName('disable').setDescription('参加時メッセージを無効化します'),
  );

/**
 * ⚙️ 退出時メッセージ設定コマンド定義
 * /goodbye set は退出メッセージの送信先と本文（最大1000字）、disable は解除を受け付ける。
 * 本文のプレースホルダは参加時メッセージと共通とする。
 */
export const goodbye = new SlashCommandBuilder()
  .setName('goodbye')
  .setDescription(
    '退出時メッセージを設定します（近侍・月主の役職、またはサーバー管理権限が必要です）',
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('set')
      .setDescription('退出時に送るメッセージを設定します')
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('送信先チャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      )
      .addStringOption(option =>
        option
          .setName('message')
          .setDescription(
            '本文（{user}、{user_id}、{username}、{server}を使用できます）',
          )
          .setRequired(true)
          .setMaxLength(1000),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub.setName('disable').setDescription('退出時メッセージを無効化します'),
  );

/**
 * ⚙️ 自動ロール設定コマンド定義
 * /autorole set は通常メンバー用と Bot 用のロールを任意に受け、
 * disable は対象区分（すべて・ユーザー用・Bot用）を選んで解除し、
 * show は現在の設定を表示する。
 */
export const autorole = new SlashCommandBuilder()
  .setName('autorole')
  .setDescription('参加時に自動で付与するロールを設定します')
  .addSubcommand((sub: Sub) =>
    sub
      .setName('set')
      .setDescription(
        '自動付与するロールを設定します（ユーザー用とBot用のどちらか、または両方を指定してください）',
      )
      .addRoleOption(option =>
        option
          .setName('user_role')
          .setDescription('Botではないメンバーに付与するロール'),
      )
      .addRoleOption(option =>
        option.setName('bot_role').setDescription('Botに付与するロール'),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('disable')
      .setDescription(
        '自動ロールの付与を無効化します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      )
      .addStringOption(option =>
        option
          .setName('target')
          .setDescription('無効化する対象（省略した場合はすべて）')
          .addChoices(
            {name: 'すべて', value: 'all'},
            {name: 'ユーザー用のみ', value: 'user'},
            {name: 'Bot用のみ', value: 'bot'},
          ),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('show')
      .setDescription(
        '現在の自動ロール設定を表示します（夜衛以上の役職、またはサーバー管理権限が必要です）',
      ),
  );

/**
 * 🤖 自動ロール除外リスト管理コマンド定義
 * /blacklist add は対象メンバーと任意の理由（最大500字）、
 * remove は対象メンバーを受け付ける。
 * 登録者は自動ロール付与とロールパネル操作の対象外になる。
 */
export const blacklist = new SlashCommandBuilder()
  .setName('blacklist')
  .setDescription(
    '自動ロールを付与しないメンバーを管理します（夜衛以上の役職、またはサーバー管理権限が必要です）',
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('add')
      .setDescription('メンバーをブラックリストに追加します')
      .addUserOption(option =>
        option.setName('user').setDescription('対象メンバー').setRequired(true),
      )
      .addStringOption(option =>
        option
          .setName('reason')
          .setDescription('追加する理由')
          .setMaxLength(500),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('remove')
      .setDescription('メンバーをブラックリストから削除します')
      .addUserOption(option =>
        option.setName('user').setDescription('対象メンバー').setRequired(true),
      ),
  );

const logEventChoices = [
  {name: 'メッセージ編集', value: 'message_edit'},
  {name: 'メッセージ削除', value: 'message_delete'},
  {name: 'メンバー参加', value: 'member_join'},
  {name: 'メンバー退出', value: 'member_leave'},
  {name: 'ロール変更', value: 'role_update'},
  {name: '自動ロール付与の拒否', value: 'autorole_refused'},
  {name: 'VCログ（共通）', value: 'voice'},
  {name: 'VCログ（全体・入室のみ）', value: 'voice_join'},
  {name: 'VCログ（全体・退出のみ）', value: 'voice_leave'},
  {name: 'VCカテゴリー別', value: 'voice_category'},
  {name: 'VCカテゴリー別（入室）', value: 'voice_category_join'},
  {name: 'VCカテゴリー別（退出）', value: 'voice_category_leave'},
  {name: 'VCチャンネル別', value: 'voice_channel'},
  {name: 'スレッド作成（全体）', value: 'thread'},
  {name: 'スレッド作成（カテゴリー別）', value: 'thread_category'},
  {name: '招待経由の参加', value: 'invite_join'},
  {name: '招待経由の退出', value: 'invite_leave'},
  {name: '招待リンク作成', value: 'invite_create'},
] as const;

/**
 * ⚙️ イベントログ送信先設定コマンド定義
 * /logs set・disable はログ種別（メッセージ・メンバー・VC・スレッド・招待など18種）と、
 * VC・スレッド種別で使う対象IDを受け付ける。set では送信先テキストチャンネルも必須とする。
 */
export const logs = new SlashCommandBuilder()
  .setName('logs')
  .setDescription(
    'イベントログの送信先を設定します（近侍・月主の役職、またはサーバー管理権限が必要です）',
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('set')
      .setDescription('ログの送信先を設定します')
      .addStringOption(option =>
        option
          .setName('event')
          .setDescription('ログの種別')
          .setRequired(true)
          .addChoices(...logEventChoices),
      )
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('ログを送るチャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      )
      .addStringOption(option =>
        option
          .setName('target_id')
          .setDescription(
            '対象のカテゴリーIDまたはチャンネルID（VC・スレッドの種別で指定）',
          ),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('disable')
      .setDescription('ログの送信先設定を解除します')
      .addStringOption(option =>
        option
          .setName('event')
          .setDescription('ログの種別')
          .setRequired(true)
          .addChoices(...logEventChoices),
      )
      .addStringOption(option =>
        option
          .setName('target_id')
          .setDescription(
            '対象のカテゴリーIDまたはチャンネルID（VC・スレッドの種別で指定）',
          ),
      ),
  );

/**
 * ⚙️ 固定メッセージ設定コマンド定義
 * /sticky set は対象テキストチャンネルと本文（最大2000字）、
 * remove は対象チャンネルを受け付ける。本文は投稿のたびに最下部へ再投稿される。
 */
export const sticky = new SlashCommandBuilder()
  .setName('sticky')
  .setDescription(
    'チャンネルの下部に固定メッセージを表示します（夜衛以上の役職、またはサーバー管理権限が必要です）',
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('set')
      .setDescription('固定メッセージを設定します')
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('対象チャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      )
      .addStringOption(option =>
        option
          .setName('message')
          .setDescription('固定する本文')
          .setRequired(true)
          .setMaxLength(2000),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('remove')
      .setDescription('固定メッセージを解除します')
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('対象チャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      ),
  );

/**
 * ⚙️ ゲームルール設定コマンド定義
 * /game-config はサブコマンドを持たず、投稿ポイント・クールダウン秒数・1日の上限・
 * 抽選費用・賞金・当選確率の6項目をすべて任意で受け付ける。各項目に下限・上限を付け、
 * 範囲外は Discord 側で弾く。
 */
export const gameConfig = new SlashCommandBuilder()
  .setName('game-config')
  .setDescription(
    'ポイントの獲得と抽選のルールを設定します（近侍・月主の役職、またはサーバー管理権限が必要です）',
  )
  .addIntegerOption(option =>
    option
      .setName('points_per_message')
      .setDescription('メッセージ1回で獲得するポイント（pt）')
      .setMinValue(1)
      .setMaxValue(1000),
  )
  .addIntegerOption(option =>
    option
      .setName('cooldown_seconds')
      .setDescription('ポイント獲得のクールダウン（秒）')
      .setMinValue(0)
      .setMaxValue(86400),
  )
  .addIntegerOption(option =>
    option
      .setName('daily_limit')
      .setDescription('1日に獲得できるポイントの上限（pt）')
      .setMinValue(1)
      .setMaxValue(100000),
  )
  .addIntegerOption(option =>
    option
      .setName('lottery_cost')
      .setDescription('抽選に必要なポイント（pt）')
      .setMinValue(1)
      .setMaxValue(100000),
  )
  .addIntegerOption(option =>
    option
      .setName('lottery_prize')
      .setDescription('当選時に追加で獲得するポイント（pt）')
      .setMinValue(0)
      .setMaxValue(1000000),
  )
  .addIntegerOption(option =>
    option
      .setName('lottery_chance')
      .setDescription('当選確率（%）')
      .setMinValue(0)
      .setMaxValue(100),
  );

/**
 * ⚙️ 一時VC自動生成設定コマンド定義
 * /vc-auto set はロビーのボイス・ステージチャンネル、生成先カテゴリー、
 * 命名方式（ユーザー名・採番）、採番の基礎名を受け、remove はロビー解除、
 * list は登録と使用中一時VCの表示を受け付ける。
 */
export const vcAuto = new SlashCommandBuilder()
  .setName('vc-auto')
  .setDescription('ロビーへの参加で専用VCを作成する機能を設定します')
  .addSubcommand((sub: Sub) =>
    sub
      .setName('set')
      .setDescription(
        'ロビーVCと一時VCの生成先カテゴリーを登録します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      )
      .addChannelOption(option =>
        option
          .setName('lobby')
          .setDescription('ロビーにするボイスチャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice),
      )
      .addChannelOption(option =>
        option
          .setName('category')
          .setDescription(
            '一時VCを作成するカテゴリー（省略時はロビーの親カテゴリー）',
          )
          .setRequired(false)
          .addChannelTypes(ChannelType.GuildCategory),
      )
      .addStringOption(option =>
        option
          .setName('mode')
          .setDescription('一時VCの命名方式（省略時はユーザー名方式）')
          .setRequired(false)
          .addChoices(
            {name: 'ユーザー名方式（従来）', value: 'username'},
            {name: '採番方式（〇〇の宴・壱…）', value: 'numbered'},
          ),
      )
      .addStringOption(option =>
        option
          .setName('base')
          .setDescription(
            '採番方式で使うベース名（ロビー名が「〇〇の門」でない場合に指定）',
          )
          .setRequired(false),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('remove')
      .setDescription(
        'ロビーVCの登録を解除します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      )
      .addChannelOption(option =>
        option
          .setName('lobby')
          .setDescription('登録を解除するロビーVC')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('list')
      .setDescription(
        '登録済みのロビーVCと生成中の一時VCを表示します（夜衛以上の役職、またはサーバー管理権限が必要です）',
      ),
  );

/**
 * 🤖 ゲームポイント変更コマンド定義
 * /game-points は対象メンバー、増減量（-100万〜100万 pt）、理由（最大200字）
 * をすべて必須で受け付ける。
 */
export const gamePoints = new SlashCommandBuilder()
  .setName('game-points')
  .setDescription(
    'メンバーのゲームポイントを変更します（宵守・月司以上の役職、またはサーバー管理権限が必要です）',
  )
  .addUserOption(option =>
    option.setName('user').setDescription('対象メンバー').setRequired(true),
  )
  .addIntegerOption(option =>
    option
      .setName('amount')
      .setDescription('変更するポイント（pt、マイナスも指定できます）')
      .setRequired(true)
      .setMinValue(-1000000)
      .setMaxValue(1000000),
  )
  .addStringOption(option =>
    option
      .setName('reason')
      .setDescription('変更する理由')
      .setRequired(true)
      .setMaxLength(200),
  );

/**
 * 🤖 ゲームポイント変更履歴コマンド定義
 * /game-logs は対象メンバーとゲーム種別（サイコロからシステムまでの10種）を任意で受け、
 * 省略時は全員・全ゲームを対象とする。
 */
export const gameLogs = new SlashCommandBuilder()
  .setName('game-logs')
  .setDescription(
    'ゲームポイントの変更履歴を確認します（夜衛以上の役職、またはサーバー管理権限が必要です）',
  )
  .addUserOption(option =>
    option.setName('user').setDescription('調査対象のメンバー（省略時は全員）'),
  )
  .addStringOption(option =>
    option
      .setName('game')
      .setDescription('絞り込むゲーム（省略時はすべて）')
      .addChoices(
        {name: '🎲 サイコロ', value: 'dice'},
        {name: '🪙 コイントス', value: 'coin'},
        {name: '✊ じゃんけん', value: 'rps'},
        {name: '🎯 HIGH & LOW', value: 'highlow'},
        {name: '🎰 スロット', value: 'slots'},
        {name: '🃏 ブラックジャック', value: 'blackjack'},
        {name: '🎯 ルーレット', value: 'roulette'},
        {name: '❓ クイズ', value: 'quiz'},
        {name: '🔢 数字当て', value: 'numberguess'},
        {name: '⚙️ システム', value: 'system'},
      ),
  );

/**
 * 🤖 ミニゲーム統計コマンド定義
 * /game-stats はオプションを持たず、統計表示の起点としてだけ使う。
 */
export const gameStats = new SlashCommandBuilder()
  .setName('game-stats')
  .setDescription(
    'ミニゲームの統計を表示します（夜衛以上の役職、またはサーバー管理権限が必要です）',
  );
