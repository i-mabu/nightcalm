import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import {
  blackjackTotal,
  formatGamePoints,
  type BlackjackState,
  type GameOutcomeName,
} from '../../domains/economy/games.js';
import {EMBED_COLORS} from '../../platform/embed-style.js';
import {truncateWithEllipsis} from '../../platform/text.js';

/**
 * 🎨 ゲームメニューの表示内容
 * 現在の残高と各ゲームの勝敗ポイントを表示する。ポイント表記は表示専用の固定文で、
 * 実際の増減は精算側の gamePoints が決めるため、変更時は両方をそろえる必要がある。
 */
export function menuEmbed(balance: number): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle('🎮 ミニゲーム')
    .setDescription(
      `遊びたいゲームを選んでください。\n\n💰 所持ポイント: **${balance}pt**`,
    )
    .addFields({
      name: '🎲 ゲーム一覧',
      value:
        '🎲 サイコロ　勝ち +10pt / 負け -5pt\n' +
        '🪙 コイントス　±0pt\n' +
        '✊ じゃんけん　勝ち +15pt / 負け -5pt\n' +
        '🎯 HIGH & LOW　勝ち +20pt / 負け -5pt\n' +
        '🎰 スロット　勝ち +15pt / 負け -5pt（ジャックポット +50pt）\n' +
        '🃏 ブラックジャック　勝ち +25pt / 負け -10pt\n' +
        '🎯 ルーレット　勝ち +20pt / 負け -10pt\n' +
        '❓ クイズ　勝ち +15pt / 負け -5pt\n' +
        '🔢 数字当て　勝ち +20pt / 負け -5pt',
    })
    .setColor(EMBED_COLORS.primary);
}

/**
 * 📌 ゲーム選択ボタンの配置
 * 即時決着の6種を game_ 系、対戦状態を持つ4種を game_extended_ 系の customId で並べる。
 * HIGH と LOW は別ボタンに分け、選んだ予想を customId で伝える。
 */
export function menuRows(): ActionRowBuilder<ButtonBuilder>[] {
  function button(
    customId: string,
    label: string,
    emoji: string,
    style: ButtonStyle,
  ): ButtonBuilder {
    return new ButtonBuilder()
      .setCustomId(customId)
      .setLabel(label)
      .setEmoji(emoji)
      .setStyle(style);
  }
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      button('game_dice', 'サイコロ', '🎲', ButtonStyle.Primary),
      button('game_coin', 'コイントス', '🪙', ButtonStyle.Primary),
      button('game_rps', 'じゃんけん', '✊', ButtonStyle.Success),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      button('game_high', 'HIGH', '⬆️', ButtonStyle.Secondary),
      button('game_low', 'LOW', '⬇️', ButtonStyle.Secondary),
      button('game_slots', 'スロット', '🎰', ButtonStyle.Danger),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      button(
        'game_extended_blackjack',
        'ブラックジャック',
        '🃏',
        ButtonStyle.Primary,
      ),
      button('game_extended_roulette', 'ルーレット', '🎯', ButtonStyle.Danger),
      button('game_extended_quiz', 'クイズ', '❓', ButtonStyle.Success),
      button(
        'game_extended_numberguess',
        '数字当て',
        '🔢',
        ButtonStyle.Secondary,
      ),
    ),
  ];
}

/**
 * 📌 メニューへ戻るボタン
 * 即時決着ゲームの結果画面に付ける game_back ボタン1個の行。
 * セッションは menu のまま残るため、戻った先で続けて遊べる。
 */
export function backRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('game_back')
      .setLabel('ゲーム一覧に戻る')
      .setEmoji('🎮')
      .setStyle(ButtonStyle.Secondary),
  );
}

/**
 * 📌 決着結果Embedの組み立て
 * 勝ちは緑、ジャックポットと引き分けは黄、負けは赤で色分けし、
 * 末尾にポイント変動と精算後の残高を必ず付ける。
 */
export function resultEmbed(args: {
  title: string;
  description: string;
  outcome: GameOutcomeName;
  delta: number;
  balance: number;
  fields?: Array<{name: string; value: string; inline?: boolean}>;
}): EmbedBuilder {
  const color =
    args.outcome === 'win'
      ? EMBED_COLORS.success
      : args.outcome === 'jackpot'
        ? EMBED_COLORS.warning
        : args.outcome === 'lose'
          ? EMBED_COLORS.danger
          : EMBED_COLORS.warning;
  const embed = new EmbedBuilder()
    .setTitle(truncateWithEllipsis(args.title, 256))
    .setDescription(truncateWithEllipsis(args.description, 4096))
    .setColor(color);
  if (args.fields) {
    embed.addFields(
      args.fields.slice(0, 23).map(field => ({
        name: truncateWithEllipsis(field.name || '（項目）', 256),
        value: truncateWithEllipsis(field.value || '（なし）', 1024),
        inline: field.inline ?? false,
      })),
    );
  }
  embed.addFields(
    {name: 'ポイント変動', value: formatGamePoints(args.delta), inline: true},
    {name: '所持ポイント', value: `${args.balance}pt`, inline: true},
  );
  return embed;
}

/**
 * 🎨 勝敗の定型表示文
 * win・jackpot・lose・draw の4区分を絵文字付きの1文にする。
 * 出目や手札などの詳細は呼び出し側が別フィールドで添える。
 */
export function outcomeText(outcome: GameOutcomeName): string {
  return outcome === 'win'
    ? '🎉 あなたの勝ちです。'
    : outcome === 'jackpot'
      ? '🎉 ジャックポットです。'
      : outcome === 'lose'
        ? '😢 あなたの負けでした。'
        : '🤝 引き分けです。';
}

/**
 * 🎨 ブラックジャック対戦中の画面
 * プレイヤーの手札と合計は全て見せ、ディーラーは1枚目だけを公開する。
 * ヒットとスタンドの2ボタンで次の操作を受け付ける。
 */
export function blackjackPayload(state: BlackjackState): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  return {
    embeds: [
      new EmbedBuilder()
        .setTitle('🃏 ブラックジャック')
        .setDescription(
          `あなた: **${state.player.join(' / ')}**（合計 **${blackjackTotal(state.player)}**）\n` +
            `ディーラー: **${state.dealer[0]} / ?**\n\n「ヒット」でカードをもう1枚引き、「スタンド」でこの手札で勝負します。`,
        )
        .setColor(EMBED_COLORS.primary),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('gameplus:hit')
          .setLabel('ヒット')
          .setEmoji('🃏')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId('gameplus:stand')
          .setLabel('スタンド')
          .setEmoji('✋')
          .setStyle(ButtonStyle.Success),
      ),
    ],
  };
}

/**
 * 📌 数字当ての選択ボタン
 * 1から6までのボタンを gameplus:数字 の customId で1行に並べる。
 * 残り試行回数の表示は呼び出し側の Embed が担う。
 */
export function numberGuessRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    [1, 2, 3, 4, 5, 6].map(n =>
      new ButtonBuilder()
        .setCustomId(`gameplus:${n}`)
        .setLabel(String(n))
        .setStyle(ButtonStyle.Secondary),
    ),
  );
}
