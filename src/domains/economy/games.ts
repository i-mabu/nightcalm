/**
 * ------------------
 * ポイント精算対象のミニゲーム名
 * ------------------
 * GAME_POINT_RULESとGAME_DISPLAY_NAMESのキーとして使う識別子で、表示名とは分ける。ここに無いゲームは精算表にも載らない。
 */
export type GameName =
  | 'dice'
  | 'coin'
  | 'rps'
  | 'highlow'
  | 'slots'
  | 'blackjack'
  | 'roulette'
  | 'quiz'
  | 'numberguess';

/**
 * ------------------
 * 精算に使う勝敗区分
 * ------------------
 * win・lose・drawに加え、スロットの3揃い専用のjackpotを持つ。ゲームによっては使わない区分がある。
 */
export type GameOutcomeName = 'win' | 'lose' | 'draw' | 'jackpot';

/**
 * ------------------
 * ゲーム×結果のポイント増減表
 * ------------------
 * 正は付与、負は没収、0は増減なしを表す。定義の無い組み合わせはgamePointsが例外にするため、表に無い精算は静かに0にならない。
 */
export const GAME_POINT_RULES: Readonly<
  Record<GameName, Readonly<Partial<Record<GameOutcomeName, number>>>>
> = {
  blackjack: {win: 25, lose: -10, draw: 5},
  roulette: {win: 20, lose: -10},
  quiz: {win: 15, lose: -5},
  numberguess: {win: 20, lose: -5},
  dice: {win: 10, lose: -5, draw: 0},
  coin: {win: 10, lose: -5, draw: 0},
  rps: {win: 15, lose: -5, draw: 0},
  highlow: {win: 20, lose: -5, draw: 0},
  slots: {win: 15, lose: -5, draw: 0, jackpot: 50},
};

/**
 * ------------------
 * 増減表からの引き当て
 * ------------------
 * 表に無いゲーム・結果の組み合わせは0でごまかさず例外にし、精算漏れを表面化させる。プロトタイプ由来のキーも、自前のプロパティでなければ弾く。
 */
export function gamePoints(game: GameName, outcome: GameOutcomeName): number {
  const rules = Object.hasOwn(GAME_POINT_RULES, game)
    ? GAME_POINT_RULES[game]
    : undefined;
  const value =
    rules && Object.hasOwn(rules, outcome) ? rules[outcome] : undefined;
  if (value === undefined)
    throw new Error(`unknown result "${outcome}" for game "${game}"`);
  return value;
}

/**
 * ------------------
 * 利用者向けのゲーム表示名
 * ------------------
 * 識別子（GameName）から画面表示用の名前への対応表で、全ゲーム分を必須とする。
 */
export const GAME_DISPLAY_NAMES: Readonly<Record<GameName, string>> = {
  dice: 'サイコロ',
  coin: 'コイントス',
  rps: 'じゃんけん',
  highlow: 'HIGH & LOW',
  slots: 'スロット',
  blackjack: 'ブラックジャック',
  roulette: 'ルーレット',
  quiz: 'クイズ',
  numberguess: '数字当て',
};

/**
 * ------------------
 * 差し替え可能な乱数源
 * ------------------
 * 0以上1未満を返す前提の関数で、テストでは固定値を返す関数へ差し替える。範囲外や非有限の値は内部で丸めるため、抽選結果が範囲を外れない。
 */
export type Rand = () => number;

function unit(rand: Rand): number {
  const value = rand();
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1 - Number.EPSILON);
}

function int(rand: Rand, maxExclusive: number): number {
  return Math.floor(unit(rand) * maxExclusive);
}

/**
 * ------------------
 * 1〜6の出目比べ
 * ------------------
 * プレイヤーとBotがそれぞれ1回振り、大きい方をwin・lose、同値をdrawとする。乱数は2回消費する。
 */
export function playDice(rand: Rand = Math.random): {
  player: number;
  bot: number;
  result: GameOutcomeName;
} {
  const player = int(rand, 6) + 1;
  const bot = int(rand, 6) + 1;
  return {
    player,
    bot,
    result: player > bot ? 'win' : player < bot ? 'lose' : 'draw',
  };
}

/**
 * ------------------
 * 表裏だけを返すコイントス
 * ------------------
 * 乱数が0.5未満なら表、以上なら裏を返す。予想との照合やポイントへの変換は呼び出し側で決める。
 */
export function playCoin(rand: Rand = Math.random): '表' | '裏' {
  return unit(rand) < 0.5 ? '表' : '裏';
}

/**
 * ------------------
 * じゃんけんの手の識別子
 * ------------------
 * rock・paper・scissorsで手を表す。表示用の絵文字付き名前はRPS_NAMESに分ける。
 */
export type RpsChoice = 'rock' | 'paper' | 'scissors';

/**
 * ------------------
 * 絵文字付きの手の表示名
 * ------------------
 * RpsChoiceから、利用者へ見せる絵文字付きの手の名前への対応表。
 */
export const RPS_NAMES: Readonly<Record<RpsChoice, string>> = {
  rock: '✊ グー',
  paper: '✋ パー',
  scissors: '✌️ チョキ',
};

const RPS_CHOICES: readonly RpsChoice[] = ['rock', 'paper', 'scissors'];

/**
 * ------------------
 * Botの手を引いての勝敗判定
 * ------------------
 * プレイヤーの手が3種以外なら例外にし、Botの手は乱数で均等に選ぶ。同手はdrawとし、勝ち手の組み合わせだけをwinとする。
 */
export function playRps(
  player: RpsChoice,
  rand: Rand = Math.random,
): {player: RpsChoice; bot: RpsChoice; result: GameOutcomeName} {
  if (!RPS_CHOICES.includes(player))
    throw new Error(`unknown rps choice "${String(player)}"`);
  const bot = RPS_CHOICES[int(rand, RPS_CHOICES.length)]!;
  const wins =
    (player === 'rock' && bot === 'scissors') ||
    (player === 'paper' && bot === 'rock') ||
    (player === 'scissors' && bot === 'paper');
  return {player, bot, result: player === bot ? 'draw' : wins ? 'win' : 'lose'};
}

/**
 * ------------------
 * 1〜13の大小当て
 * ------------------
 * 先の数字と次の数字を独立に引き、同値なら予想によらずdrawとする。highは次が大きい場合、lowは次が小さい場合だけwinになる。
 */
export function playHighLow(
  choice: 'high' | 'low',
  rand: Rand = Math.random,
): {first: number; second: number; result: GameOutcomeName} {
  const first = int(rand, 13) + 1;
  const second = int(rand, 13) + 1;
  let result: GameOutcomeName = 'lose';
  if (first === second) result = 'draw';
  else if (choice === 'high' && second > first) result = 'win';
  else if (choice === 'low' && second < first) result = 'win';
  return {first, second, result};
}

/**
 * ------------------
 * スロットの絵柄7種
 * ------------------
 * 3つのリールが共通で使う絵柄一覧で、各リールはこの中から均等に1つ選ぶ。「7️⃣」も他の絵柄と同じ扱いで、特別な配当は無い。
 */
export const SLOT_SYMBOLS: readonly string[] = [
  '🍒',
  '🍋',
  '🍊',
  '🍇',
  '🔔',
  '⭐',
  '7️⃣',
];

/**
 * ------------------
 * 3リールの絵柄判定
 * ------------------
 * 3つ揃えば絵柄によらずjackpot、どれか2つが揃えばwin、それ以外はloseとする。乱数はリールごとに3回消費する。
 */
export function playSlots(rand: Rand = Math.random): {
  reels: string[];
  outcome: GameOutcomeName;
} {
  const reels = [
    SLOT_SYMBOLS[int(rand, SLOT_SYMBOLS.length)]!,
    SLOT_SYMBOLS[int(rand, SLOT_SYMBOLS.length)]!,
    SLOT_SYMBOLS[int(rand, SLOT_SYMBOLS.length)]!,
  ];
  let outcome: GameOutcomeName = 'lose';
  if (reels[0] === reels[1] && reels[1] === reels[2]) outcome = 'jackpot';
  else if (
    reels[0] === reels[1] ||
    reels[1] === reels[2] ||
    reels[0] === reels[2]
  )
    outcome = 'win';
  return {reels, outcome};
}

const ROULETTE_RED: ReadonlySet<number> = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

/**
 * ------------------
 * ルーレットの色区分
 * ------------------
 * 0だけがgreenで、1〜36は赤マスの集合に入るかどうかでredとblackに分かれる。
 */
export type RouletteColor = 'red' | 'black' | 'green';

/**
 * ------------------
 * 0〜36の出目と色の決定
 * ------------------
 * 37マスから均等に1つ引き、色は出目から一意に決める。賭け方や勝敗の判定はここではしない。
 */
export function spinRoulette(rand: Rand = Math.random): {
  number: number;
  color: RouletteColor;
} {
  const number = int(rand, 37);
  return {
    number,
    color: number === 0 ? 'green' : ROULETTE_RED.has(number) ? 'red' : 'black',
  };
}

/**
 * ------------------
 * 進行中の手札ペア
 * ------------------
 * playerとdealerのカード値（1〜11）の配列を保持する。hitBlackjackとblackjackResultはこの配列へ直接追加するため、元の手札を残したい場合は呼び出し側で先にコピーする。
 */
export interface BlackjackState {
  player: number[];
  dealer: number[];
}

function drawCard(rand: Rand): number {
  return int(rand, 11) + 1;
}

/**
 * ------------------
 * エースを11から1へ落とす合計計算
 * ------------------
 * 11のカードをエースとして数え、合計が21を超える間は1枚ずつ10を引いて1扱いに変える。空の手札は0になる。
 */
export function blackjackTotal(hand: readonly number[]): number {
  let total = hand.reduce((a, b) => a + b, 0);
  let aces = hand.filter(value => value === 11).length;
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return total;
}

/**
 * ------------------
 * 双方2枚の初期配布
 * ------------------
 * プレイヤーとディーラーへ2枚ずつ、1〜11を均等に引いて配る。実デッキの枚数制限や絵札の偏りは再現しない。
 */
export function startBlackjack(rand: Rand = Math.random): BlackjackState {
  return {
    player: [drawCard(rand), drawCard(rand)],
    dealer: [drawCard(rand), drawCard(rand)],
  };
}

/**
 * ------------------
 * プレイヤー手札への1枚追加
 * ------------------
 * 渡されたstateのplayer配列へ直接追加し、同じオブジェクトを返す。バースト判定や精算はここではしない。
 */
export function hitBlackjack(
  state: BlackjackState,
  rand: Rand = Math.random,
): BlackjackState {
  state.player.push(drawCard(rand));
  return state;
}

/**
 * ------------------
 * ディーラーを17以上まで引かせる精算
 * ------------------
 * プレイヤーが21を超えていればディーラーを引かせずloseとし、そうでなければディーラーが17以上になるまで追加してから比べる。dealer配列はこの過程で書き換わる。
 */
export function blackjackResult(
  state: BlackjackState,
  rand: Rand = Math.random,
): GameOutcomeName {
  const playerTotal = blackjackTotal(state.player);
  if (playerTotal > 21) return 'lose';
  while (blackjackTotal(state.dealer) < 17) state.dealer.push(drawCard(rand));
  const dealerTotal = blackjackTotal(state.dealer);
  if (dealerTotal > 21) return 'win';
  if (playerTotal > dealerTotal) return 'win';
  if (playerTotal < dealerTotal) return 'lose';
  return 'draw';
}

/**
 * ------------------
 * 4択クイズの出題データ
 * ------------------
 * qが問題文、aが選択肢、correctが正解選択肢の0始まりの位置を表す。選択肢の並び替えはしない。
 */
export interface QuizQuestion {
  q: string;
  a: string[];
  correct: number;
}

/**
 * ------------------
 * 出題候補の固定5問
 * ------------------
 * pickQuizQuestionがこの中から均等に1問選ぶ固定プール。外部ファイルやDBからは読み込まない。
 */
export const QUIZ_QUESTIONS: readonly QuizQuestion[] = [
  {
    q: 'JavaScriptで配列の要素数を取得するプロパティは何ですか？',
    a: ['size', 'length', 'count', 'items'],
    correct: 1,
  },
  {
    q: 'Discord Botの開発で、Node.jsでよく使われるライブラリは何ですか？',
    a: ['discord.js', 'react.js', 'express.css', 'numpy.js'],
    correct: 0,
  },
  {
    q: 'HTTPのステータスコード404の意味は何ですか？',
    a: ['成功', '権限がありません', '見つかりません', 'サーバーエラー'],
    correct: 2,
  },
  {
    q: '2進数の「1010」を10進数にすると何ですか？',
    a: ['8', '10', '12', '14'],
    correct: 1,
  },
  {
    q: 'SQLiteのデータベースファイルの拡張子として一般的なものは何ですか？',
    a: ['.db', '.exe', '.html', '.css'],
    correct: 0,
  },
];

/**
 * ------------------
 * クイズ1問の抽選
 * ------------------
 * QUIZ_QUESTIONSから均等に1問をそのまま返し、複製は作らない。同じ問題が連続して出ることもある。
 */
export function pickQuizQuestion(rand: Rand = Math.random): QuizQuestion {
  return QUIZ_QUESTIONS[int(rand, QUIZ_QUESTIONS.length)]!;
}

/**
 * ------------------
 * 数字当ての正解抽選
 * ------------------
 * 1〜6の整数を均等に1つ返す。予想との比較やヒント表示は呼び出し側で決める。
 */
export function numberGuessAnswer(rand: Rand = Math.random): number {
  return int(rand, 6) + 1;
}

/**
 * ------------------
 * 見出しと本文の表示コンテンツ
 * ------------------
 * typeが見出し、textが本文を表す。今日表示とランダム表示で同じ形を共有する。
 */
export interface TodayContent {
  type: string;
  text: string;
}

/**
 * ------------------
 * 今日表示の通常プール
 * ------------------
 * pickTodayが大半の場合に選ぶ10件の見出し・本文ペアを置く。
 */
export const TODAY_CONTENTS: readonly TodayContent[] = [
  {
    type: '🎯 今日の目標',
    text: '後回しにしていたことを1つ片付けてみましょう。',
  },
  {
    type: '💡 今日のチャレンジ',
    text: '普段はしないことを1つ試してみましょう。',
  },
  {
    type: '🍜 今日のおすすめ',
    text: '今日は好きなものを食べて、ゆっくり休みましょう。',
  },
  {type: '🎵 今日の気分', text: 'お気に入りの曲を聴いて、気分を整えましょう。'},
  {
    type: '🐱 今日のひとこと',
    text: '焦らなくて大丈夫です。自分のペースで進みましょう。',
  },
  {
    type: '🌱 今日のテーマ',
    text: '昨日の自分より、ほんの少しだけ前へ進みましょう。',
  },
  {
    type: '🍀 今日のラッキー行動',
    text: 'いつもより少し早く行動してみましょう。',
  },
  {type: '☕ 今日の休憩', text: '頑張りすぎる前に、しっかり休みましょう。'},
  {
    type: '🤝 今日のミッション',
    text: '誰かに「ありがとう」と伝えてみましょう。',
  },
  {type: '🎮 今日の遊び', text: '今日は好きなことを楽しむ時間を作りましょう。'},
];

/**
 * ------------------
 * 今日表示のレアプール
 * ------------------
 * pickTodayが5%の確率でこちらから選ぶ3件を置く。通常プールとは重ならない文面にする。
 */
export const TODAY_RARE_CONTENTS: readonly TodayContent[] = [
  {
    type: '👑 今日の超レア',
    text: '今日はあなたが主人公です。何か良いことがあるかもしれません。',
  },
  {
    type: '🌈 今日の超レア',
    text: '最高の一日になる予感がします。小さな幸せを探してみましょう。',
  },
  {
    type: '💎 今日の超レア',
    text: 'このメッセージを見たあなたは、とても運が良い日です。',
  },
];

/**
 * ------------------
 * ランダム表示の通常プール
 * ------------------
 * pickRandomMessageが大半の場合に選ぶ10件の見出し・本文ペアを置く。
 */
export const RANDOM_MESSAGES: readonly TodayContent[] = [
  {
    type: '🍀 ラッキー',
    text: '今日は小さな挑戦が良い結果につながるかもしれません。',
  },
  {type: '😂 ネタ', text: '今日は何をしても、だいたい大丈夫です。'},
  {type: '💪 励まし', text: '無理をしなくて大丈夫です。少しずつ進みましょう。'},
  {type: '🤔 謎の一言', text: '冷蔵庫を開けると、何かが起こるかもしれません。'},
  {type: '😴 ひとやすみ', text: '今日は少し休むことも大切です。'},
  {type: '✨ 名言っぽい', text: '迷ったら、まずやってみましょう。'},
  {type: '🐱 にゃんこ', text: 'にゃーん。今日はそれで大丈夫です。'},
  {type: '🎮 ゲーム', text: '今日はセーブを忘れないようにしましょう。'},
  {
    type: '🍜 食欲',
    text: 'おいしいものを食べると、幸せな気分になれるかもしれません。',
  },
  {type: '🌱 成長', text: '昨日の自分より1ミリだけ前へ進みましょう。'},
];

/**
 * ------------------
 * ランダム表示のレア本文
 * ------------------
 * 本文だけの5件を置く。見出しはpickRandomMessageが「👑 激レア」を固定で付ける。
 */
export const RANDOM_RARE_MESSAGES: readonly string[] = [
  '今日は何をやってもうまくいくかもしれません。',
  '良いことが起こる予感がします。',
  'このメッセージを見たあなたは、とても運が良い日です。',
  '今日は主人公の日です。',
  '何か新しいことを始めるなら、今日が良い日です。',
];

/**
 * ------------------
 * 5%でレアへ寄せる今日表示の抽選
 * ------------------
 * 最初の乱数が0.05未満ならレアプール、それ以外は通常プールから均等に1件選ぶ。乱数は判定と選択で2回消費する。
 */
export function pickToday(rand: Rand = Math.random): TodayContent {
  if (unit(rand) < 0.05)
    return TODAY_RARE_CONTENTS[int(rand, TODAY_RARE_CONTENTS.length)]!;
  return TODAY_CONTENTS[int(rand, TODAY_CONTENTS.length)]!;
}

/**
 * ------------------
 * 5%で激レアへ寄せるランダム表示の抽選
 * ------------------
 * 最初の乱数が0.05未満ならレア本文へ固定見出しを付けて返し、それ以外は通常プールから1件選ぶ。乱数はレア判定と本文の選択で2回使う。
 */
export function pickRandomMessage(rand: Rand = Math.random): TodayContent {
  if (unit(rand) < 0.05) {
    return {
      type: '👑 激レア',
      text: RANDOM_RARE_MESSAGES[int(rand, RANDOM_RARE_MESSAGES.length)]!,
    };
  }
  return RANDOM_MESSAGES[int(rand, RANDOM_MESSAGES.length)]!;
}

/**
 * ------------------
 * 符号付きポイント表示への整形
 * ------------------
 * 正は「📈 +Npt」、負は「📉 Npt」、0は「➖ 0pt」とし、増減の向きを絵文字でも示す。
 */
export function formatGamePoints(points: number): string {
  if (points > 0) return `📈 +${points}pt`;
  if (points < 0) return `📉 ${points}pt`;
  return '➖ 0pt';
}
