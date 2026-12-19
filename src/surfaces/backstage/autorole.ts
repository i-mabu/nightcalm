import {getSetting} from '../../platform/guild-settings.js';
import type {GuildSettingsMap} from '../../platform/guild-settings.js';

/**
 * ------------------
 * 自動ロール設定の保存形
 * ------------------
 * サーバー設定 autorole に保存する形で、user_role_id は通常メンバー、
 * bot_role_id は Bot 参加時に付与するロールIDを表す。role_id は旧形式の単一指定で、
 * 読み取り時に user_role_id の代替として扱う。
 */
export interface AutoRoleSettings {
  user_role_id?: string;
  bot_role_id?: string;

  role_id?: string;
}

function validRoleId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * ------------------
 * 自動ロール設定の正規化
 * ------------------
 * null・配列・非オブジェクトは空設定とし、各IDは前後空白を除いて空なら未設定として落とす。
 * 旧 role_id は user_role_id が無い場合だけ採用する。
 */
export function normalizeAutoRole(raw: AutoRoleSettings | null | undefined): {
  user_role_id?: string;
  bot_role_id?: string;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const user = validRoleId(raw.user_role_id) ?? validRoleId(raw.role_id);
  const bot = validRoleId(raw.bot_role_id);
  return {
    ...(user ? {user_role_id: user} : {}),
    ...(bot ? {bot_role_id: bot} : {}),
  };
}

/**
 * ------------------
 * 参加者区分に応じた自動ロールID
 * ------------------
 * 設定 autorole を正規化し、Bot 参加なら bot_role_id、
 * 通常メンバーなら user_role_id を返す。未設定の区分では空文字列を返し、
 * 呼び出し側は付与を試みない。
 */
export function resolveAutoRoleId(
  settings: GuildSettingsMap,
  isBot: boolean,
): string {
  const normalized = normalizeAutoRole(
    getSetting<AutoRoleSettings | null>(settings, 'autorole', null),
  );
  return (isBot ? normalized.bot_role_id : normalized.user_role_id) ?? '';
}

/**
 * ------------------
 * 自動ロール設定の表示文
 * ------------------
 * ユーザー用と Bot 用をロールメンションで並べ、未設定の側は「未設定」と表示する。
 * autorole show と設定変更後の応答文に使う。
 */
export function formatAutoRoleSettings(settings: GuildSettingsMap): string {
  const normalized = normalizeAutoRole(
    getSetting<AutoRoleSettings | null>(settings, 'autorole', null),
  );
  const user = normalized.user_role_id
    ? `<@&${normalized.user_role_id}>`
    : '未設定';
  const bot = normalized.bot_role_id
    ? `<@&${normalized.bot_role_id}>`
    : '未設定';
  return `ユーザー用：${user} / Bot用：${bot}`;
}
