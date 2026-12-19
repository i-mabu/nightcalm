/**
 * ------------------
 * 許可判定の基本部品の公開
 * ------------------
 * PRIVATE_BOT_MESSAGEと、設定値リストによる判定・許可リストの空判定をaccess.jsから公開する。
 */
export * from './access.js';
/**
 * ------------------
 * アクセス依存の型だけの公開
 * ------------------
 * AccessDeps型だけをdeps.jsから公開する。isAllowedGuild関数はこの入口からは出さない。
 */
export type * from './deps.js';
/**
 * ------------------
 * 退出ガード一式の公開
 * ------------------
 * 走査間隔・判定結果の型・decideGuildAccess・installGuildGuardをguild-guard.jsから公開する。
 */
export * from './guild-guard.js';
/**
 * ------------------
 * 運用通知一式の公開
 * ------------------
 * 通知種別とスナップショットの型、文面の構築、Webhook送信をops-notify.jsから公開する。
 */
export * from './ops-notify.js';
/**
 * ------------------
 * オーナー向け一覧部品の公開
 * ------------------
 * owner.jsからは、サーバーIDの形式判定と許可・ブラックリスト一覧の整形だけを公開する。
 */
export {isGuildIdLike, buildGuildsReport} from './owner.js';
