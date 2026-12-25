import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {
  RPS_NAMES,
  blackjackResult,
  blackjackTotal,
  gamePoints,
  hitBlackjack,
  numberGuessAnswer,
  pickQuizQuestion,
  pickRandomMessage,
  pickToday,
  playCoin,
  playDice,
  playHighLow,
  playRps,
  playSlots,
  spinRoulette,
  startBlackjack,
  type GameName,
  type GameOutcomeName,
  type RpsChoice,
} from '../../domains/economy/games.js';
import {errorMessage, expectedGameErrorMessage} from '../shared/shared.js';
import {EMBED_COLORS} from '../../platform/embed-style.js';
import {replyEphemeral} from '../shared/reply.js';
import {
  GameSessionStore,
  newSessionBase,
  type GameSession,
} from './games-session.js';
import {
  backRow,
  blackjackPayload,
  menuEmbed,
  menuRows,
  numberGuessRow,
  outcomeText,
  resultEmbed,
} from './games-views.js';

const sessions = new GameSessionStore();

const busyMessages = new Set<string>();

function settle(
  deps: GuildDeps,
  interaction: ButtonInteraction | ChatInputCommandInteraction,
  game: GameName,
  outcome: GameOutcomeName,
): {delta: number; balance: number} | null {
  const delta = gamePoints(game, outcome);
  try {
    const result = deps.store.settleGame({
      guildId: interaction.guildId!,
      userId: interaction.user.id,
      eventId: interaction.id,
      game,
      outcome,
      delta,
    });
    return {delta, balance: result.balance};
  } catch (error) {
    if (expectedGameErrorMessage(error) !== undefined) return null;
    throw error;
  }
}

async function replyInsufficient(
  interaction: ButtonInteraction,
): Promise<void> {
  await interaction.reply({
    content:
      'ゲームをプレイできませんでした。ポイントが足りません。残高を確認して、もう一度お試しください。',
    flags: MessageFlags.Ephemeral,
  });
}

/**
 * 🤖 星燈が引き受けるゲーム関連コマンド名
 * game のほか today・random・profile・ranking を含む5件。
 * この一覧にない名前では handleGameCommand が false を返して次のハンドラーへ回す。
 */
export const GAME_COMMAND_NAMES: readonly string[] = [
  'game',
  'today',
  'random',
  'profile',
  'ranking',
];

/**
 * 🤖 ミニゲーム入口と関連コマンドの応答
 * game は残高付きメニューを出し、返信メッセージIDをキーにセッションを張る。
 * profile は指定がなければ本人、ranking は残高上位10件までを表示する。
 */
export async function handleGameCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  const name = interaction.commandName;
  if (!GAME_COMMAND_NAMES.includes(name)) return false;
  const guildId = interaction.guildId!;

  if (name === 'game') {
    const balance = deps.store.getPointBalance(guildId, interaction.user.id);
    const response = await interaction.reply({
      embeds: [menuEmbed(balance)],
      components: menuRows(),
      withResponse: true,
    });
    const messageId =
      response?.resource?.message?.id ?? (await interaction.fetchReply()).id;
    sessions.put(messageId, {
      kind: 'menu',
      ...newSessionBase(interaction.user.id, guildId),
    });
    return true;
  }

  if (name === 'today') {
    const content = pickToday();
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(content.type)
          .setDescription(content.text)
          .setColor(EMBED_COLORS.primary),
      ],
      allowedMentions: {parse: []},
    });
    return true;
  }

  if (name === 'random') {
    const content = pickRandomMessage();
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(content.type)
          .setDescription(content.text)
          .setColor(EMBED_COLORS.primary),
      ],
      allowedMentions: {parse: []},
    });
    return true;
  }

  if (name === 'profile') {
    const target = interaction.options.getUser('user') ?? interaction.user;
    const profile = deps.store.getGameProfile(guildId, target.id);
    const winRate =
      profile.games > 0
        ? ((profile.wins / profile.games) * 100).toFixed(1)
        : '0.0';
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle(`👤 ${target.username} のゲームプロフィール`)
          .addFields(
            {
              name: '💰 所持ポイント',
              value: `${profile.balance}pt`,
              inline: true,
            },
            {name: '🎮 プレイ回数', value: `${profile.games}回`, inline: true},
            {name: '🏆 勝利回数', value: `${profile.wins}回`, inline: true},
            {name: '💀 敗北回数', value: `${profile.losses}回`, inline: true},
            {name: '📈 勝率', value: `${winRate}%`, inline: true},
          )
          .setColor(EMBED_COLORS.primary),
      ],
      allowedMentions: {parse: []},
    });
    return true;
  }

  const ranking = deps.store.getGameRanking(guildId, 10);
  if (ranking.length === 0) {
    await replyEphemeral(
      interaction,
      '📊 ランキングに表示できる記録はまだありません。',
    );
    return true;
  }
  const medals = ['🥇', '🥈', '🥉'];
  const lines = ranking.map((row, index) => {
    const medal = medals[index] ?? `${index + 1}.`;
    return `${medal} <@${row.userId}> — ${row.balance}pt`;
  });
  await interaction.reply({
    embeds: [
      new EmbedBuilder()
        .setTitle('🏆 ゲームランキング')
        .setDescription(lines.join('\n'))
        .setColor(EMBED_COLORS.warning),
    ],
    allowedMentions: {parse: []},
  });
  return true;
}

const GAME_BUTTON_PREFIXES = ['game_', 'gameplus:', 'rps_'] as const;

/**
 * 📌 ゲーム用ボタン判定
 * customId が game_ / gameplus: / rps_ のいずれかで始まるかだけを見る。
 * セッションの有無や操作者まではここでは確認しない。
 */
export function isGameButton(customId: string): boolean {
  return GAME_BUTTON_PREFIXES.some(prefix => customId.startsWith(prefix));
}

/**
 * 🧪 ゲームボタン操作の直列化と本人確認
 * セッション取得時に期限を延ばしてから、開始した本人かつ同じサーバーかを確認する。
 * 同じメッセージへの連打は処理中として断り、ポイント精算は interaction.id を冪等キーにする。期限切れは /game からの再開を案内する。
 */
export async function handleGameButton(
  deps: GuildDeps,
  interaction: ButtonInteraction,
): Promise<boolean> {
  if (!isGameButton(interaction.customId)) return false;
  const session = sessions.get(interaction.message.id, /* touch= */ true);
  if (!session) {
    await interaction.reply({
      content:
        'このゲームは操作できません。セッションが終了しているか、有効期限が切れています。`/game` から新しく始めてください。',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }
  if (
    interaction.user.id !== session.userId ||
    interaction.guildId !== session.guildId
  ) {
    await interaction.reply({
      content:
        'このゲームは操作できません。開始したメンバー以外は操作できません。`/game` から自分のゲームを始めてください。',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const messageId = interaction.message.id;
  if (busyMessages.has(messageId)) {
    await interaction.reply({
      content: 'ゲームを処理しています。完了まで少しお待ちください。',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }
  busyMessages.add(messageId);
  try {
    if (session.kind === 'menu')
      return await handleMenuButton(deps, interaction);
    return await handleExtendedButton(deps, interaction, session);
  } catch (error) {
    logger.error('game_button_failed', {error: errorMessage(error)});
    if (!interaction.replied && !interaction.deferred) {
      await interaction
        .reply({
          content:
            'ゲームを処理できませんでした。処理中に問題が発生しました。`/game` からもう一度お試しください。',
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => undefined);
    }
    return true;
  } finally {
    busyMessages.delete(messageId);
  }
}

async function replyInvalidButton(
  interaction: ButtonInteraction,
): Promise<boolean> {
  await interaction.reply({
    content:
      'この操作は実行できません。ボタンが無効です。`/game` からもう一度お試しください。',
    flags: MessageFlags.Ephemeral,
  });
  return true;
}

async function handleMenuButton(
  deps: GuildDeps,
  interaction: ButtonInteraction,
): Promise<boolean> {
  const customId = interaction.customId;
  const guildId = interaction.guildId!;

  if (customId === 'game_back') {
    const balance = deps.store.getPointBalance(guildId, interaction.user.id);
    await interaction.update({
      embeds: [menuEmbed(balance)],
      components: menuRows(),
    });
    return true;
  }

  if (customId.startsWith('game_extended_')) {
    const game = customId.replace('game_extended_', '');
    if (!['blackjack', 'roulette', 'quiz', 'numberguess'].includes(game)) {
      return replyInvalidButton(interaction);
    }
    return startExtended(deps, interaction, game as GameName);
  }

  if (customId === 'game_dice') {
    const played = playDice();
    const settled = settle(deps, interaction, 'dice', played.result);
    if (!settled) {
      await replyInsufficient(interaction);
      return true;
    }
    await interaction.update({
      embeds: [
        resultEmbed({
          title: '🎲 サイコロ',
          description: outcomeText(played.result),
          outcome: played.result,
          ...settled,
          fields: [
            {name: 'あなた', value: `🎲 ${played.player}`, inline: true},
            {name: 'Bot', value: `🎲 ${played.bot}`, inline: true},
          ],
        }),
      ],
      components: [backRow()],
    });
    return true;
  }

  if (customId === 'game_coin') {
    const flipped = playCoin();
    const settled = settle(deps, interaction, 'coin', 'draw');
    if (!settled) {
      await replyInsufficient(interaction);
      return true;
    }
    await interaction.update({
      embeds: [
        resultEmbed({
          title: '🪙 コイントス',
          description: `コインの結果は **${flipped}** です。`,
          outcome: 'draw',
          ...settled,
        }),
      ],
      components: [backRow()],
    });
    return true;
  }

  if (customId === 'game_rps') {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      (['rock', 'paper', 'scissors'] as const).map(choice =>
        new ButtonBuilder()
          .setCustomId(`rps_${choice}`)
          .setLabel(RPS_NAMES[choice].replace(/^\S+ /, ''))
          .setEmoji(RPS_NAMES[choice].split(' ')[0]!)
          .setStyle(ButtonStyle.Primary),
      ),
    );
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle('✊ じゃんけん')
          .setDescription('出す手を選んでください。')
          .setColor(EMBED_COLORS.primary),
      ],
      components: [row],
    });
    return true;
  }

  if (customId.startsWith('rps_')) {
    const rawChoice = customId.replace('rps_', '');
    if (!['rock', 'paper', 'scissors'].includes(rawChoice)) {
      return replyInvalidButton(interaction);
    }
    const choice = rawChoice as RpsChoice;
    const played = playRps(choice);
    const settled = settle(deps, interaction, 'rps', played.result);
    if (!settled) {
      await replyInsufficient(interaction);
      return true;
    }
    await interaction.update({
      embeds: [
        resultEmbed({
          title: '✊ じゃんけん結果',
          description: outcomeText(played.result),
          outcome: played.result,
          ...settled,
          fields: [
            {name: 'あなた', value: RPS_NAMES[played.player], inline: true},
            {name: 'Bot', value: RPS_NAMES[played.bot], inline: true},
          ],
        }),
      ],
      components: [backRow()],
    });
    return true;
  }

  if (customId === 'game_high' || customId === 'game_low') {
    const choice = customId === 'game_high' ? 'high' : 'low';
    const played = playHighLow(choice);
    const settled = settle(deps, interaction, 'highlow', played.result);
    if (!settled) {
      await replyInsufficient(interaction);
      return true;
    }
    await interaction.update({
      embeds: [
        resultEmbed({
          title: '🎯 HIGH & LOW',
          description:
            played.result === 'win'
              ? '🎉 予想が当たりました。'
              : played.result === 'lose'
                ? '😢 予想が外れました。'
                : '🤝 同じ数字でした。',
          outcome: played.result,
          ...settled,
          fields: [
            {name: '最初のカード', value: `🃏 ${played.first}`, inline: true},
            {
              name: 'あなたの予想',
              value: choice === 'high' ? '⬆️ HIGH' : '⬇️ LOW',
              inline: true,
            },
            {name: '次のカード', value: `🃏 ${played.second}`, inline: true},
          ],
        }),
      ],
      components: [backRow()],
    });
    return true;
  }

  if (customId === 'game_slots') {
    const played = playSlots();
    const settled = settle(deps, interaction, 'slots', played.outcome);
    if (!settled) {
      await replyInsufficient(interaction);
      return true;
    }
    await interaction.update({
      embeds: [
        resultEmbed({
          title: '🎰 スロット',
          description: `# ${played.reels.join(' | ')}\n\n${played.outcome === 'lose' ? '😢 外れでした。' : outcomeText(played.outcome)}`,
          outcome: played.outcome,
          ...settled,
        }),
      ],
      components: [backRow()],
    });
    return true;
  }

  return replyInvalidButton(interaction);
}

async function startExtended(
  deps: GuildDeps,
  interaction: ButtonInteraction,
  game: GameName,
): Promise<boolean> {
  const base = newSessionBase(interaction.user.id, interaction.guildId!);
  const messageId = interaction.message.id;
  if (game === 'blackjack') {
    const session: GameSession = {
      kind: 'blackjack',
      ...base,
      state: startBlackjack(),
    };
    sessions.put(messageId, session);
    await interaction.update(blackjackPayload(session.state));
    return true;
  }
  if (game === 'roulette') {
    sessions.put(messageId, {kind: 'roulette', ...base});
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle('🎯 ルーレット')
          .setDescription('色を選んでください。選んだ色が出れば勝ちです。')
          .setColor(EMBED_COLORS.primary),
      ],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId('gameplus:red')
            .setLabel('赤')
            .setEmoji('🔴')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId('gameplus:black')
            .setLabel('黒')
            .setEmoji('⚫')
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId('gameplus:green')
            .setLabel('緑')
            .setEmoji('🟢')
            .setStyle(ButtonStyle.Success),
        ),
      ],
    });
    return true;
  }
  if (game === 'quiz') {
    const question = pickQuizQuestion();
    sessions.put(messageId, {kind: 'quiz', ...base, question});
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle('❓ クイズ')
          .setDescription(`❓ ${question.q}`)
          .setColor(EMBED_COLORS.primary),
      ],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          question.a.map((answer, index) =>
            new ButtonBuilder()
              .setCustomId(`gameplus:${index}`)
              .setLabel(Array.from(answer).slice(0, 80).join(''))
              .setStyle(ButtonStyle.Primary),
          ),
        ),
      ],
    });
    return true;
  }
  if (game === 'numberguess') {
    sessions.put(messageId, {
      kind: 'numberguess',
      ...base,
      answer: numberGuessAnswer(),
      tries: 0,
    });
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle('🔢 数字当て')
          .setDescription('1から6までの数字を選んでください。残りは3回です。')
          .setColor(EMBED_COLORS.primary),
      ],
      components: [numberGuessRow()],
    });
    return true;
  }
  return replyInvalidButton(interaction);
}

async function handleExtendedButton(
  deps: GuildDeps,
  interaction: ButtonInteraction,
  session: GameSession,
): Promise<boolean> {
  const action = interaction.customId.replace(/^gameplus:/, '');
  const messageId = interaction.message.id;

  if (session.kind === 'blackjack') {
    if (action === 'hit') {
      hitBlackjack(session.state);
      if (blackjackTotal(session.state.player) > 21) {
        const settled = settle(deps, interaction, 'blackjack', 'lose');
        sessions.delete(messageId);
        if (!settled) {
          await replyInsufficient(interaction);
          return true;
        }
        await interaction.update({
          embeds: [
            resultEmbed({
              title: '🃏 ブラックジャック',
              description: `💥 バーストしました。合計は **${blackjackTotal(session.state.player)}** です。`,
              outcome: 'lose',
              ...settled,
            }),
          ],
          components: [],
        });
        return true;
      }
      await interaction.update(blackjackPayload(session.state));
      return true;
    }
    if (action === 'stand') {
      const outcome = blackjackResult(session.state);
      const settled = settle(deps, interaction, 'blackjack', outcome);
      sessions.delete(messageId);
      if (!settled) {
        await replyInsufficient(interaction);
        return true;
      }
      await interaction.update({
        embeds: [
          resultEmbed({
            title: '🃏 ブラックジャック',
            description:
              `結果: あなた **${blackjackTotal(session.state.player)}** / ` +
              `ディーラー **${blackjackTotal(session.state.dealer)}**`,
            outcome,
            ...settled,
          }),
        ],
        components: [],
      });
      return true;
    }
    return replyInvalidButton(interaction);
  }

  if (session.kind === 'roulette') {
    if (!['red', 'black', 'green'].includes(action))
      return replyInvalidButton(interaction);
    const spin = spinRoulette();
    const outcome: GameOutcomeName = spin.color === action ? 'win' : 'lose';
    const settled = settle(deps, interaction, 'roulette', outcome);
    sessions.delete(messageId);
    if (!settled) {
      await replyInsufficient(interaction);
      return true;
    }
    await interaction.update({
      embeds: [
        resultEmbed({
          title: '🎯 ルーレット',
          description: `出目: **${spin.number}（${spin.color === 'red' ? '赤' : spin.color === 'black' ? '黒' : '緑'}）**\nあなたの選択: **${action === 'red' ? '赤' : action === 'black' ? '黒' : '緑'}**`,
          outcome,
          ...settled,
        }),
      ],
      components: [],
    });
    return true;
  }

  if (session.kind === 'quiz') {
    const index = Number(action);
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= session.question.a.length
    ) {
      return replyInvalidButton(interaction);
    }
    const correct = index === session.question.correct;
    const outcome: GameOutcomeName = correct ? 'win' : 'lose';
    const settled = settle(deps, interaction, 'quiz', outcome);
    sessions.delete(messageId);
    if (!settled) {
      await replyInsufficient(interaction);
      return true;
    }
    await interaction.update({
      embeds: [
        resultEmbed({
          title: '❓ クイズ',
          description: `${correct ? '🎉 正解です。' : '❌ 不正解でした。'}\n正解は **${session.question.a[session.question.correct]}** です。`,
          outcome,
          ...settled,
        }),
      ],
      components: [],
    });
    return true;
  }

  if (session.kind === 'numberguess') {
    const number = Number(action);
    if (![1, 2, 3, 4, 5, 6].includes(number))
      return replyInvalidButton(interaction);
    session.tries++;
    if (number === session.answer) {
      const settled = settle(deps, interaction, 'numberguess', 'win');
      sessions.delete(messageId);
      if (!settled) {
        await replyInsufficient(interaction);
        return true;
      }
      await interaction.update({
        embeds: [
          resultEmbed({
            title: '🔢 数字当て',
            description: `🎯 正解です。答えは **${session.answer}** でした。`,
            outcome: 'win',
            ...settled,
          }),
        ],
        components: [],
      });
      return true;
    }
    if (session.tries >= 3) {
      const settled = settle(deps, interaction, 'numberguess', 'lose');
      sessions.delete(messageId);
      if (!settled) {
        await replyInsufficient(interaction);
        return true;
      }
      await interaction.update({
        embeds: [
          resultEmbed({
            title: '🔢 数字当て',
            description: `💥 3回とも外れました。答えは **${session.answer}** でした。`,
            outcome: 'lose',
            ...settled,
          }),
        ],
        components: [],
      });
      return true;
    }
    const hint =
      number < session.answer
        ? '⬆️ 答えはもっと大きい数字です。'
        : '⬇️ 答えはもっと小さい数字です。';
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle('🔢 数字当て')
          .setDescription(`${hint}\n残りは **${3 - session.tries}回** です。`)
          .setColor(EMBED_COLORS.primary),
      ],
      components: [numberGuessRow()],
    });
    return true;
  }

  return replyInvalidButton(interaction);
}
