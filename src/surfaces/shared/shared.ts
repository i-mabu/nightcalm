import {truncateToCodePoints} from '../../platform/text.js';

/**
 * ------------------
 * サーバー管理権限ビットの判定
 * ------------------
 * 権限ビット列に Administrator（8）か ManageGuild（32）のどちらかがあれば true とする。
 * null・undefined は権限なしとして false とする。
 */
export function hasServerAdminPermission(
  permissions: bigint | null | undefined,
): boolean {
  if (permissions === null || permissions === undefined) return false;
  return (permissions & 8n) !== 0n || (permissions & 32n) !== 0n;
}

const PUBLIC_COMMANDS = new Set([
  'omikuji',
  'points',
  'lottery',
  'buy',
  'ai',
  'game',
  'today',
  'random',
  'profile',
  'ranking',
]);

/**
 * ------------------
 * 管理権限必須コマンドの判定
 * ------------------
 * 一般メンバー向けコマンド（omikuji・points・ai など）と、shop list・ticket close・
 * invite の create・stats・ranking を権限不要とし、それ以外はすべて管理権限必須とみなす。
 * 未知のコマンドも必須側に倒す。
 */
export function isAdminCommand(
  commandName: string,
  subcommandName: string,
): boolean {
  if (PUBLIC_COMMANDS.has(commandName)) return false;
  if (commandName === 'shop' && subcommandName === 'list') return false;
  if (commandName === 'ticket' && subcommandName === 'close') return false;

  if (
    commandName === 'invite' &&
    ['create', 'stats', 'ranking'].includes(subcommandName)
  )
    return false;
  return true;
}

/**
 * ------------------
 * 文字列切り詰め関数の公開
 * ------------------
 * platform/text.js の truncateLines・truncateToCodePoints・
 * truncateWithEllipsis を shared 経由で公開し、
 * サーフェス内の各モジュールが同じ切り詰め規則を使う。
 */
export {
  truncateLines,
  truncateToCodePoints,
  truncateWithEllipsis,
} from '../../platform/text.js';

/**
 * ------------------
 * 参加・退出メッセージの置換と切り詰め
 * ------------------
 * {user}・{user_id}・{username}・{server} を置き換え、
 * 結果を2000コードポイントまでに切り詰める。未知のプレースホルダはそのまま残す。
 */
export function formatMemberMessage(
  message: string,
  userId: string,
  username: string,
  serverName: string,
): string {
  const values: Record<string, string> = {
    user: `<@${userId}>`,
    user_id: userId,
    username,
    server: serverName,
  };
  const formatted = message.replace(
    /\{(user|user_id|username|server)\}/g,
    (match, key: string) => values[key] ?? '',
  );
  return truncateToCodePoints(formatted, 2000);
}

/**
 * ------------------
 * 例外からのメッセージ取り出し
 * ------------------
 * Error なら message を、それ以外は String 化した値を返す。
 * ログの error 項目へ文字列として載せる用途を想定する。
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * ------------------
 * 想定内ゲームエラーの利用者文面化
 * ------------------
 * ポイント不足・おみくじ済み・購入済み・商品なし・販売停止の5種を、
 * 理由と次の行動を含む文面へ変える。該当しないエラーは undefined を返し、
 * 呼び出し側が汎用文面へ落とす。
 */
export function expectedGameErrorMessage(error: unknown): string | undefined {
  const detail = errorMessage(error).toLowerCase();
  if (detail.includes('insufficient points'))
    return '実行できませんでした。ポイントが足りません。残高を確認して、もう一度お試しください。';
  if (detail.includes('omikuji already drawn today'))
    return 'おみくじを引けませんでした。本日はすでに引いています。日付が変わってから、もう一度お試しください。';
  if (detail.includes('shop item already owned'))
    return '購入できませんでした。この商品はすでに購入済みです。別の商品をお選びください。';
  if (detail.includes('shop item not found'))
    return '購入できませんでした。指定された商品が見つかりません。商品IDを確認して、もう一度お試しください。';
  if (detail.includes('shop item is disabled'))
    return '購入できませんでした。この商品は現在販売されていません。販売中の商品をお選びください。';
  return undefined;
}
