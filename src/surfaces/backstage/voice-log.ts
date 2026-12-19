import {getSetting} from '../../platform/guild-settings.js';
import type {GuildSettingsMap} from '../../platform/guild-settings.js';

const PASSTHROUGH_EVENT_TYPES: ReadonlySet<string> = new Set([
  'message_edit',
  'message_delete',
  'member_join',
  'member_leave',
  'role_update',
  'autorole_refused',
  'invite_join',
  'invite_leave',
  'invite_create',
]);

/**
 * ------------------
 * ログ種別から設定キーへの変換
 * ------------------
 * 管理コマンドの種別を log. の後ろに付くキーへ変え、カテゴリー別・
 * チャンネル別は対象IDが無ければ空文字列を返して設定を拒む。メッセージ編集・メンバー参加・
 * 招待などボイス以外の既知種別はそのままキーとし、未知の種別は空文字列とする。
 */
export function voiceLogSettingKey(
  eventType: string,
  targetId: string,
): string {
  const target = typeof targetId === 'string' ? targetId.trim() : '';
  switch (eventType) {
    case 'voice':
      return 'voice';
    case 'voice_join':
      return 'voice.join';
    case 'voice_leave':
      return 'voice.leave';
    case 'voice_category':
      return target ? `voice.category.${target}` : '';
    case 'voice_category_join':
      return target ? `voice.category.${target}.join` : '';
    case 'voice_category_leave':
      return target ? `voice.category.${target}.leave` : '';
    case 'voice_channel':
      return target ? `voice.channel.${target}` : '';
    default:
      return PASSTHROUGH_EVENT_TYPES.has(eventType) ? eventType : '';
  }
}

/**
 * ------------------
 * ボイスログの入退室区分
 * ------------------
 * join は入室、leave は退出、move はチャンネル間移動を表し、
 * 送信先解決の設定キー末尾に使う。実際の移動ログでは呼び出し側が join として解決するため、
 * move 用キーは現行の呼び出しでは使われない。
 */
export type VoiceLogKind = 'join' | 'leave' | 'move';

/**
 * ------------------
 * 設定値からのチャンネルID取り出し
 * ------------------
 * 設定値が文字列の場合だけ前後空白を除いて返し、それ以外は未設定を表す空文字列とする。
 */
export function settingChannelId(
  settings: GuildSettingsMap,
  key: string,
): string {
  const value = getSetting<unknown>(settings, key, '');
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * ------------------
 * ボイスログ送信先の優先解決
 * ------------------
 * チャンネル別（区分付き、次に区分なし）、カテゴリー別（区分付き、次に区分なし）、
 * 全体（区分付き、次に区分なし）の順に探し、最初に設定されたチャンネルIDを返す。
 * どこにも無ければ空文字列を返し、呼び出し側は送信しない。
 */
export function resolveVoiceLogChannel(
  settings: GuildSettingsMap,
  channelId: string,
  categoryId: string,
  kind?: VoiceLogKind,
): string {
  const candidates: string[] = [];
  if (channelId) {
    if (kind) candidates.push(`log.voice.channel.${channelId}.${kind}`);
    candidates.push(`log.voice.channel.${channelId}`);
  }
  if (categoryId) {
    if (kind) candidates.push(`log.voice.category.${categoryId}.${kind}`);
    candidates.push(`log.voice.category.${categoryId}`);
  }
  if (kind) candidates.push(`log.voice.${kind}`);
  candidates.push('log.voice');
  for (const key of candidates) {
    const value = settingChannelId(settings, key);
    if (value) return value;
  }
  return '';
}
