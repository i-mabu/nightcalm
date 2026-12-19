import type {GuildSettingsMap} from '../../platform/guild-settings.js';
import {LOG_COLORS} from './log.js';
import type {LogEmbedSpec} from './log.js';
import {settingChannelId} from './voice-log.js';

/**
 * ------------------
 * スレッドログ設定キーの変換
 * ------------------
 * 管理コマンドの種別 thread・thread_category を log. の後ろに付くキーへ変え、
 * カテゴリー別は対象IDが無ければ空文字列を返して設定を拒む。未知の種別も空文字列とする。
 */
export function threadLogSettingKey(
  eventType: string,
  targetId: string,
): string {
  const target = typeof targetId === 'string' ? targetId.trim() : '';
  switch (eventType) {
    case 'thread':
      return 'thread';
    case 'thread_category':
      return target ? `thread.category.${target}` : '';
    default:
      return '';
  }
}

/**
 * ------------------
 * スレッド作成ログ送信先の解決
 * ------------------
 * カテゴリー別設定 log.thread.category.<id> を全体設定 log.thread より優先し、
 * 最初に見つかったチャンネルIDを返す。どちらも未設定なら空文字列を返し、
 * 呼び出し側は送信しない。
 */
export function resolveThreadLogChannel(
  settings: GuildSettingsMap,
  categoryId: string,
): string {
  const candidates: string[] = [];
  if (categoryId) candidates.push(`log.thread.category.${categoryId}`);
  candidates.push('log.thread');
  for (const key of candidates) {
    const value = settingChannelId(settings, key);
    if (value) return value;
  }
  return '';
}

/**
 * ------------------
 * スレッド作成ログの入力項目
 * ------------------
 * スレッド・親チャンネル・作成者・カテゴリーのIDと名前を受け取り、
 * IDが空の項目は Embed 側で「不明」と表示する。
 * categoryName はカテゴリー名が取れた場合だけ渡す。
 */
export interface ThreadCreateLogInput {
  threadId: string;
  threadName: string;
  parentChannelId: string;
  ownerId: string;
  categoryId: string;
  categoryName?: string;
}

/**
 * ------------------
 * スレッド作成ログEmbedの組み立て
 * ------------------
 * スレッド名と親チャンネル・作成者・カテゴリーをメンション形式で並べ、
 * IDが空の項目は「不明」に置き換える。カテゴリー名があればIDの後ろに添える。
 */
export function buildThreadCreateLogEmbed(
  input: ThreadCreateLogInput,
): LogEmbedSpec {
  const category = input.categoryId
    ? `<#${input.categoryId}>${input.categoryName ? `（${input.categoryName}）` : ''}`
    : '不明';
  const owner = input.ownerId ? `<@${input.ownerId}>` : '不明';
  const parent = input.parentChannelId ? `<#${input.parentChannelId}>` : '不明';
  return {
    title: 'スレッド作成',
    color: LOG_COLORS.blue,
    fields: [
      {name: 'スレッド', value: `<#${input.threadId}>「${input.threadName}」`},
      {name: '親チャンネル', value: parent},
      {name: '作成者', value: owner},
      {name: 'カテゴリー', value: category},
    ],
  };
}
