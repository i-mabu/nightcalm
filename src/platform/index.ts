/**
 * ------------------
 * 設定読み込みの公開
 * ------------------
 * config.ts の BotId・Config・loadConfig など、環境変数由来の設定まわりを platform の入口から公開する。
 */
export * from './config.js';
/**
 * ------------------
 * 構造化ログの公開
 * ------------------
 * logger.ts の logger・createLogger・伏せ字関数など、ログ出力まわりを platform の入口から公開する。
 */
export * from './logger.js';
/**
 * ------------------
 * 稼働監視の公開
 * ------------------
 * health.ts の HealthMonitor とその依存型を platform の入口から公開する。
 */
export * from './health.js';
/**
 * ------------------
 * 内部イベントバスの公開
 * ------------------
 * events.ts の EventBus・defaultEventBus とイベント型を platform の入口から公開する。
 */
export * from './events.js';
/**
 * ------------------
 * データベース層の公開
 * ------------------
 * database/index.ts が選んだ Store・openDatabase・行型などを platform の入口から公開する。
 */
export * from './database/index.js';
/**
 * ------------------
 * サーバー設定アクセスの公開
 * ------------------
 * guild-settings.ts の GuildSettings と getSetting を platform の入口から公開する。
 */
export * from './guild-settings.js';
/**
 * ------------------
 * 文字列切り詰めの公開
 * ------------------
 * text.ts のコードポイント単位の切り詰め関数3種を platform の入口から公開する。
 */
export * from './text.js';
