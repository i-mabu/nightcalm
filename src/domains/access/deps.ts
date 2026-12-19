import type {Store} from '../../platform/database/index.js';
import type {GuildSettings} from '../../platform/guild-settings.js';

/**
 * ------------------
 * アクセス判定に渡す依存一式
 * ------------------
 * DBとサーバー設定を必須とし、オーナーID・運用Webhook・fetchの差し替えは任意とする。任意項目のnullや未指定は、該当する通知・判定を使わない意味になる。
 */
export interface AccessDeps {
  store: Store;

  settings: GuildSettings;

  ownerUserId?: string | null;

  opsWebhookUrl?: string | null;

  fetchFn?: typeof fetch | undefined;
}

/**
 * ------------------
 * Store経由の参加可否判定
 * ------------------
 * 設定値による許可を優先し、ブラックリスト登録済みはDB許可があっても拒否するStore側の判定へ委ねる。空文字のIDは問い合わせずにfalseを返す。
 */
export function isAllowedGuild(
  deps: Pick<AccessDeps, 'store'>,
  guildId: string,
): boolean {
  return guildId !== '' && deps.store.isAllowedGuild(guildId);
}
