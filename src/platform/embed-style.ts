/**
 * 🎨 埋め込みメッセージの共通色
 * 全Botで同じ意味に同じ色を使うための正本。primary は通常案内、
 * success は参加・成功・勝ち、danger は退出・削除・失敗・負け、
 * warning は満員・引き分け・ランキング、orange は編集・退出ログ、
 * muted は締切や変化なしなど控えめな状態に使う。
 */
export const EMBED_COLORS = Object.freeze({
  primary: 0x5865f2,
  success: 0x57f287,
  danger: 0xed4245,
  warning: 0xfee75c,
  orange: 0xe67e22,
  muted: 0x99aab5,
} as const);
