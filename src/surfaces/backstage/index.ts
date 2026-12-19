/**
 * ------------------
 * 影縫・星燈イベント登録の公開
 * ------------------
 * events.js の registerBackstageEvents・registerGeneralEvents・
 * handleGeneralGuildCreate をサーフェス入口から公開する。
 */
export * from './events.js';
/**
 * ------------------
 * 影縫管理コマンド処理の公開
 * ------------------
 * admin.js の handleAdminCommand と handleRolePanelButton をサーフェス入口から公開する。
 */
export * from './admin.js';
/**
 * ------------------
 * 一時VC自動生成の公開
 * ------------------
 * vc-auto.js の vc-auto コマンド処理、ボイス状態への追随、残留一時VCの掃除と、命名・
 * 設定解析の補助関数を公開する。
 */
export * from './vc-auto.js';
/**
 * ------------------
 * メッセージ記録と削除・編集ログ素材の公開
 * ------------------
 * message-cache.js の MessageCache と、削除・編集・
 * 一括削除ログ Embed の組み立て関数を公開する。
 */
export * from './message-cache.js';
