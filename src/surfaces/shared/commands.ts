import {
  ChannelType,
  SlashCommandBuilder,
  SlashCommandSubcommandBuilder,
  type RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';
import {
  autorole,
  blacklist,
  gameConfig,
  gameLogs,
  gamePoints,
  gameStats,
  goodbye,
  logs,
  sticky,
  vcAuto,
  welcome,
} from './commands-backstage.js';

type Sub = SlashCommandSubcommandBuilder;

const rolePanel = new SlashCommandBuilder()
  .setName('role-panel')
  .setDescription(
    'ロール付与パネルを投稿します（近侍・月主の役職、またはサーバー管理権限が必要です）',
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('remove')
      .setDescription('投稿済みのロールパネルを削除します')
      .addStringOption(option =>
        option
          .setName('message_id')
          .setDescription('削除するパネルメッセージのID')
          .setRequired(true)
          .setMaxLength(32),
      )
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('パネルが投稿されているチャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      ),
  )
  .addSubcommand((sub: Sub) => {
    sub
      .setName('create')
      .setDescription('最大5個のロールボタンのパネルを作成します')
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('パネルの投稿先チャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      )
      .addStringOption(option =>
        option
          .setName('title')
          .setDescription('パネルに表示する説明文')
          .setRequired(true)
          .setMaxLength(500),
      );
    for (let index = 1; index <= 5; index++) {
      sub.addRoleOption(option =>
        option
          .setName(`role${index}`)
          .setDescription(`ロール${index}`)
          .setRequired(index === 1),
      );
      sub.addStringOption(option =>
        option
          .setName(`label${index}`)
          .setDescription(`ボタン${index}の表示名`)
          .setMaxLength(80),
      );
    }
    return sub;
  });

const omikuji = new SlashCommandBuilder()
  .setName('omikuji')
  .setDescription('1日1回おみくじを引きます');

const points = new SlashCommandBuilder()
  .setName('points')
  .setDescription('ポイント残高を確認します');

const lottery = new SlashCommandBuilder()
  .setName('lottery')
  .setDescription('ポイントを使って抽選します');

const shop = new SlashCommandBuilder()
  .setName('shop')
  .setDescription('ポイントショップを表示・管理します')
  .addSubcommand((sub: Sub) =>
    sub.setName('list').setDescription('販売中の商品を表示します'),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('add')
      .setDescription(
        'ロール商品を登録します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      )
      .addStringOption(option =>
        option
          .setName('item_id')
          .setDescription('商品ID（英数字とハイフン）')
          .setRequired(true)
          .setMaxLength(50),
      )
      .addStringOption(option =>
        option
          .setName('name')
          .setDescription('商品名')
          .setRequired(true)
          .setMaxLength(100),
      )
      .addIntegerOption(option =>
        option
          .setName('price')
          .setDescription('価格（pt）')
          .setRequired(true)
          .setMinValue(1)
          .setMaxValue(1000000),
      )
      .addRoleOption(option =>
        option
          .setName('role')
          .setDescription('購入時に付与するロール')
          .setRequired(true),
      ),
  );

const buy = new SlashCommandBuilder()
  .setName('buy')
  .setDescription('ポイントショップの商品を購入します')
  .addStringOption(option =>
    option
      .setName('item_id')
      .setDescription('商品ID')
      .setRequired(true)
      .setMaxLength(50),
  );

const ticket = new SlashCommandBuilder()
  .setName('ticket')
  .setDescription('チケット（個別相談）受付を設定します')
  .addSubcommand((sub: Sub) =>
    sub
      .setName('panel')
      .setDescription(
        'チケット受付パネルを投稿します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      )
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('パネルの投稿先チャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      )
      .addChannelOption(option =>
        option
          .setName('category')
          .setDescription('チケットチャンネルの作成先カテゴリー')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildCategory),
      )
      .addRoleOption(option =>
        option
          .setName('staff_role')
          .setDescription('チケットに対応する運営ロール')
          .setRequired(true),
      )
      .addChannelOption(option =>
        option
          .setName('record_channel')
          .setDescription(
            'チケットを閉じたときの記録先フォーラム（省略時は記録しません）',
          )
          .addChannelTypes(ChannelType.GuildForum),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('close')
      .setDescription('このチケット（月隠れ相談を含む）を閉じます'),
  );

const tsukigakure = new SlashCommandBuilder()
  .setName('tsukigakure')
  .setDescription('月隠れ制度（担当のみが扱う非公開相談）を設定・支援します')
  .addSubcommand((sub: Sub) =>
    sub
      .setName('panel')
      .setDescription(
        '月隠れ相談の受付パネルを投稿します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      )
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('パネルの投稿先チャンネル')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildText),
      )
      .addChannelOption(option =>
        option
          .setName('category')
          .setDescription('相談チャンネルの作成先カテゴリー')
          .setRequired(true)
          .addChannelTypes(ChannelType.GuildCategory),
      )
      .addRoleOption(option =>
        option
          .setName('staff_role')
          .setDescription(
            '月隠れ担当ロール（このロールだけが相談を閲覧できます）',
          )
          .setRequired(true),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('room')
      .setDescription(
        '相談者と担当だけが見える限定チャンネルを作成します（夜司以上の役職、またはサーバー管理権限が必要です）',
      )
      .addUserOption(option =>
        option.setName('member').setDescription('相談者').setRequired(true),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('vc')
      .setDescription(
        '特定の相手が接続できない専用VCを作成します（夜司以上の役職、またはサーバー管理権限が必要です）',
      )
      .addUserOption(option =>
        option.setName('member').setDescription('相談者').setRequired(true),
      )
      .addUserOption(option =>
        option
          .setName('block')
          .setDescription('接続を拒否する相手')
          .setRequired(true),
      ),
  );

const game = new SlashCommandBuilder()
  .setName('game')
  .setDescription(
    'ミニゲーム（サイコロ・じゃんけん・スロット・ブラックジャック等）を開きます',
  );

const today = new SlashCommandBuilder()
  .setName('today')
  .setDescription('今日の○○を占います');

const random = new SlashCommandBuilder()
  .setName('random')
  .setDescription('今日のひとことガチャを引きます');

const profile = new SlashCommandBuilder()
  .setName('profile')
  .setDescription('ゲームプロフィールを表示します')
  .addUserOption(option =>
    option.setName('user').setDescription('表示するメンバー（省略時は自分）'),
  );

const ranking = new SlashCommandBuilder()
  .setName('ranking')
  .setDescription('ゲームポイントランキングを表示します');

const ai = new SlashCommandBuilder()
  .setName('ai')
  .setDescription('ローカルAIに質問します（現在は保留中です）')
  .addStringOption(option =>
    option
      .setName('prompt')
      .setDescription('AIへの質問・お題')
      .setRequired(true)
      .setMaxLength(500),
  );

const invite = new SlashCommandBuilder()
  .setName('invite')
  .setDescription('招待リンクを作成し、招待の記録と実績を確認します')
  .addSubcommand((sub: Sub) =>
    sub
      .setName('create')
      .setDescription(
        '自分の招待リンクパネルを開きます（作成・作り直しはボタンで行います）',
      )
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('招待先チャンネル（省略時はこのチャンネル）')
          .addChannelTypes(
            ChannelType.GuildText,
            ChannelType.GuildAnnouncement,
            ChannelType.GuildVoice,
            ChannelType.GuildStageVoice,
          ),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('stats')
      .setDescription('招待の実績を表示します')
      .addUserOption(option =>
        option.setName('user').setDescription('対象メンバー（省略時は自分）'),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('ranking')
      .setDescription('招待ランキング（上位10人）を表示します'),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('recent')
      .setDescription(
        '最近の参加記録を表示します（夜衛以上の役職、またはサーバー管理権限が必要です）',
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('panel')
      .setDescription(
        '招待リンク発行パネルをチャンネルに設置します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      )
      .addChannelOption(option =>
        option
          .setName('channel')
          .setDescription('設置先チャンネル（省略時はこのチャンネル）')
          .addChannelTypes(
            ChannelType.GuildText,
            ChannelType.GuildAnnouncement,
          ),
      ),
  );

const ping = new SlashCommandBuilder()
  .setName('ping')
  .setDescription('星燈の応答状態を確認します');

/**
 * 🤖 オーナー専用コマンド名
 * 星燈に登録する /owner の名前そのもので、コマンド定義と実行時の名前照合で共有する。
 */
export const OWNER_COMMAND_NAME = 'owner';

const owner = new SlashCommandBuilder()
  .setName(OWNER_COMMAND_NAME)
  .setDescription('Botオーナー専用です。許可リストとブラックリストを管理します')
  .addSubcommand((sub: Sub) =>
    sub
      .setName('status')
      .setDescription('稼働状態（DB・参加サーバー数・ログレベル）を表示します'),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('allow-add')
      .setDescription('サーバーを許可リストへ追加します')
      .addStringOption(option =>
        option
          .setName('guild_id')
          .setDescription('対象サーバーのID')
          .setRequired(true)
          .setMaxLength(32),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('allow-remove')
      .setDescription('サーバーを許可リストから削除します（全Botが退出します）')
      .addStringOption(option =>
        option
          .setName('guild_id')
          .setDescription('対象サーバーのID')
          .setRequired(true)
          .setMaxLength(32),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('blacklist-add')
      .setDescription(
        'サーバーをブラックリストへ登録します（全Botが退出します）',
      )
      .addStringOption(option =>
        option
          .setName('guild_id')
          .setDescription('対象サーバーのID')
          .setRequired(true)
          .setMaxLength(32),
      )
      .addStringOption(option =>
        option.setName('reason').setDescription('登録理由').setMaxLength(500),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('blacklist-remove')
      .setDescription('サーバーをブラックリストから解除します')
      .addStringOption(option =>
        option
          .setName('guild_id')
          .setDescription('対象サーバーのID')
          .setRequired(true)
          .setMaxLength(32),
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('guilds')
      .setDescription(
        '許可リスト・ブラックリスト・参加中サーバーの一覧を表示します',
      ),
  );

const recruit = new SlashCommandBuilder()
  .setName('recruit')
  .setDescription('募集を作成します（テンプレート入力・参加ボタン・定員つき）');

const staffRoles = new SlashCommandBuilder()
  .setName('staff-roles')
  .setDescription(
    '運営役職（月主・近侍・月司・宵守・夜司・夜衛）のロールを登録します',
  )
  .addSubcommand((sub: Sub) => {
    sub
      .setName('set')
      .setDescription(
        '指定した役職のロールを登録・更新します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      );
    for (const [name, label] of [
      ['tsukishu', '月主'],
      ['kinji', '近侍'],
      ['tsukiji', '月司'],
      ['yoimori', '宵守'],
      ['yaji', '夜司'],
      ['yaei', '夜衛'],
    ] as const) {
      sub.addRoleOption(option =>
        option.setName(name).setDescription(`${label}のロール`),
      );
    }
    return sub;
  })
  .addSubcommand((sub: Sub) =>
    sub
      .setName('show')
      .setDescription(
        '登録済みの役職ロールを表示します（夜衛以上の役職、またはサーバー管理権限が必要です）',
      ),
  )
  .addSubcommand((sub: Sub) =>
    sub
      .setName('clear')
      .setDescription(
        '役職ロールの登録を削除します（近侍・月主の役職、またはサーバー管理権限が必要です）',
      ),
  );

type CommandBuilder = {toJSON(): RESTPostAPIApplicationCommandsJSONBody};

const frontBuilders: CommandBuilder[] = [
  ping,
  rolePanel,
  omikuji,
  points,
  lottery,
  shop,
  buy,
  ticket,
  tsukigakure,
  game,
  today,
  random,
  profile,
  ranking,
  ai,
  invite,
  recruit,
  staffRoles,
];

// 👥 管理コマンドの既定表示権限は付けない
// 役職ロール保持者にも見えるようにし、実行可否はBot側の役職配分で判定する。

const backstageBuilders: CommandBuilder[] = [
  welcome,
  goodbye,
  autorole,
  blacklist,
  logs,
  sticky,
  gameConfig,
  vcAuto,
  gamePoints,
  gameLogs,
  gameStats,
];

/**
 * 🤖 星燈コマンド名の一覧（owner除く）
 * 通常コマンド18件の名前を定義順に並べる。/owner は含まないため、
 * 登録JSON側（GENERAL_COMMANDS）とは1件ずれる。
 */
export const GENERAL_COMMAND_NAMES: readonly string[] = frontBuilders.map(
  builder => builder.toJSON().name,
);

/**
 * 🤖 星燈コマンド登録JSONの生成
 * 通常コマンド18件に /owner を加えた19件を Discord 登録用JSONへ変換する。
 * 呼び出すたびに変換し直すため、結果は共有されない。
 */
export function buildGeneralCommands(): RESTPostAPIApplicationCommandsJSONBody[] {
  return [...frontBuilders, owner].map(builder => builder.toJSON());
}

/**
 * 🤖 星燈コマンド登録JSON（owner含む）
 * モジュール読み込み時に生成した登録用JSONで、/owner を含む19件とする。
 * 配列自体は固定していないため、書き換えると以後の登録に響く。
 */
export const GENERAL_COMMANDS: RESTPostAPIApplicationCommandsJSONBody[] =
  buildGeneralCommands();

/**
 * 🤖 影縫コマンド登録JSON
 * 影縫の管理コマンド11件（welcome から game-stats まで）を登録用JSONへ変換したものとする。
 * role-panel は星燈側の定義に含まれるため、ここには入らない。
 */
export const BACKSTAGE_COMMANDS: RESTPostAPIApplicationCommandsJSONBody[] =
  backstageBuilders.map(builder => builder.toJSON());

/**
 * 🤖 影縫コマンド名の一覧
 * BACKSTAGE_COMMANDS と同じ11件の名前を定義順に並べる。
 * 登録済みコマンドとの突き合わせに使う。
 */
export const BACKSTAGE_COMMAND_NAMES: readonly string[] = backstageBuilders.map(
  builder => builder.toJSON().name,
);
