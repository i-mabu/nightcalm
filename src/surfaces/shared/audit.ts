import {logger, type LogFields} from '../../platform/logger.js';

/**
 * ------------------
 * 管理操作監査ログの項目
 * ------------------
 * action は操作名、actorId は実行者、guildId・targetId は対象の所在と相手、
 * result は省略時に成功扱い、fields は操作固有の追加項目とする。
 * fields の同名キーは後段の固定項目で上書きされる。
 */
export interface AdminAction {
  action: string;
  actorId: string;
  guildId?: string | undefined;

  targetId?: string | undefined;

  result?: string | undefined;

  fields?: LogFields | undefined;
}

/**
 * ------------------
 * 管理操作の監査ログ記録
 * ------------------
 * admin_action として情報ログへ出し、result 省略時は ok とする。
 * 記録失敗時の例外処理は持たず、ロガー側の挙動に委ねる。
 */
export function auditAdminAction(action: AdminAction): void {
  logger.info('admin_action', {
    ...action.fields,
    action: action.action,
    actor_id: action.actorId,
    guild_id: action.guildId,
    target_id: action.targetId,
    result: action.result ?? 'ok',
  });
}
