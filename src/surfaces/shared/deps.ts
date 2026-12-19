import type {Client} from 'discord.js';
import type {AccessDeps} from '../../domains/access/deps.js';
import type {GuildState} from './state.js';

/**
 * ------------------
 * アクセス制御依存型の公開
 * ------------------
 * domains/access/deps.js の AccessDeps（store・settings・オーナーID・通知先など）
 * を shared の入口からも参照できるようにする。
 */
export type {AccessDeps};
/**
 * ------------------
 * 許可サーバー判定関数の公開
 * ------------------
 * domains/access/deps.js の isAllowedGuild を shared 経由で公開し、影縫・
 * 招待追跡などの各ハンドラが同じ判定を使う。
 */
export {isAllowedGuild} from '../../domains/access/deps.js';

/**
 * ------------------
 * サーバー処理の依存束
 * ------------------
 * AccessDeps にサーバー状態（GuildState）、Discord クライアント、
 * 言語モデル接続先のベースURL（llamaBaseUrl）を加えた束とする。
 * llamaBaseUrl は星燈の AI 応答で使い、影縫の処理では参照しない。
 */
export interface GuildDeps extends AccessDeps {
  state: GuildState;

  client: Client;

  llamaBaseUrl: string;
}
