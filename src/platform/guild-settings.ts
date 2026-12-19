import type {Store} from './database/index.js';
import {logger} from './logger.js';

/**
 * ------------------
 * サーバー設定の復元済みマップ
 * ------------------
 * 設定キーから JSON 復元済みの値への対応で、壊れた JSON のキーは含まれない。
 * 値の型は保証されず、取り出し時に getSetting で形を照合する前提である。
 */
export interface GuildSettingsMap extends Map<string, unknown> {}

const MAX_REPORTED_CORRUPT = 256;
const reportedCorrupt = new Set<string>();

function corruptFingerprint(guildId: string, key: string, raw: string): string {
  let hash = 5381;
  for (let i = 0; i < raw.length; i += 1) {
    hash = ((hash << 5) + hash + raw.charCodeAt(i)) | 0;
  }
  return `${guildId}\0${key}\0${raw.length}\0${hash}`;
}

function reportCorrupt(guildId: string, key: string, raw: string): void {
  const fingerprint = corruptFingerprint(guildId, key, raw);
  if (reportedCorrupt.has(fingerprint)) return;
  if (reportedCorrupt.size >= MAX_REPORTED_CORRUPT) reportedCorrupt.clear();
  reportedCorrupt.add(fingerprint);

  logger.warn('guild_setting_corrupt', {guild_id: guildId, setting_key: key});
}

/**
 * ------------------
 * サーバー機能設定の読み書き
 * ------------------
 * guild_feature_settings の JSON 文字列を復元・直列化する薄い層で、保存先の検証は Store 側に委ねる。
 * getAll は壊れた JSON のキーを落として警告を1回だけ出し、他のキーはそのまま返す。
 * set に null / undefined を渡すとそのキーを削除し、有限でない数値を含む値は TypeError にする。
 */
export class GuildSettings {
  constructor(private readonly store: Store) {}

  getAll(guildId: string): GuildSettingsMap {
    const result: GuildSettingsMap = new Map();
    for (const [key, raw] of this.store.getGuildFeatureSettings(guildId)) {
      try {
        result.set(key, JSON.parse(raw) as unknown);
      } catch {
        reportCorrupt(guildId, key, raw);
      }
    }
    return result;
  }

  get<T>(guildId: string, key: string, fallback: T): T {
    const raw = this.store.getGuildFeatureSetting(guildId, key);
    if (raw === null) return fallback;
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      reportCorrupt(guildId, key, raw);
      return fallback;
    }
    if (value === null || value === undefined) return fallback;
    return matchesFallbackShape(value, fallback) ? (value as T) : fallback;
  }

  set(guildId: string, key: string, value: unknown): void {
    if (value === null || value === undefined) {
      this.store.deleteGuildFeatureSetting(guildId, key);
      return;
    }
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value, (nestedKey, nested: unknown) => {
        if (typeof nested === 'number' && !Number.isFinite(nested)) {
          throw new TypeError('有限でない数値は保存できません');
        }
        return nested;
      });
    } catch (error) {
      throw new TypeError(
        `サーバー設定 ${key} を保存できませんでした。JSON化できる値で指定してください（${error instanceof Error ? error.message : String(error)}）`,
        {cause: error},
      );
    }
    if (serialized === undefined) {
      throw new TypeError(
        `サーバー設定 ${key} を保存できませんでした。JSON化できる値で指定してください`,
      );
    }
    this.store.setGuildFeatureSetting(guildId, key, serialized);
  }
}

function matchesFallbackShape(value: unknown, fallback: unknown): boolean {
  if (fallback === null || fallback === undefined) return true;
  if (Array.isArray(fallback)) return Array.isArray(value);
  switch (typeof fallback) {
    case 'string':
    case 'number':
    case 'boolean':
      return typeof value === typeof fallback;
    case 'object':
      return (
        typeof value === 'object' && value !== null && !Array.isArray(value)
      );
    default:
      return true;
  }
}

/**
 * ------------------
 * 型付き設定値の取り出し
 * ------------------
 * キーが無い・値が null・fallback と形が合わない場合は fallback を返す。
 * 形の照合は配列か否かと typeof までで、オブジェクト内部の項目までは検証しない。
 */
export function getSetting<T>(
  settings: GuildSettingsMap,
  key: string,
  fallback: T,
): T {
  const value = settings.get(key);
  if (value === undefined || value === null) return fallback;
  return matchesFallbackShape(value, fallback) ? (value as T) : fallback;
}
