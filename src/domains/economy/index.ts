/**
 * 📁 ポイント保存・抽選・精算の公開
 * platform/database/points.jsから、残高・履歴・抽選・おみくじ・ゲーム精算の保存処理を公開する。実装はDB層にあり、ここでは入口だけをそろえる。
 */
export * from '../../platform/database/points.js';
/**
 * 📁 ショップ保存処理の公開
 * platform/database/shop.jsから、商品・在庫・購入・ロール付与待ちの保存処理を公開する。
 */
export * from '../../platform/database/shop.js';
/**
 * ⚙️ ゲーム設定部品の公開
 * game.jsから、設定の型・既定値・保存値の検証・保存完了文面を公開する。
 */
export * from './game.js';
/**
 * 📌 ミニゲーム判定部品の公開
 * games.jsから、各ゲームの抽選・勝敗判定・ポイント増減表・表示コンテンツを公開する。
 */
export * from './games.js';
