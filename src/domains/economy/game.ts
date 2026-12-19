import {
  getSetting,
  type GuildSettingsMap,
} from '../../platform/guild-settings.js';

/**
 * ------------------
 * メッセージ報酬と抽選の数値設定
 * ------------------
 * 1メッセージあたりの付与・クールダウン秒・1日の上限と、抽選の費用・当選時の追加報酬・当選確率（%）を保持する。保存形式もこのキー名のまま使う。
 */
export interface GameConfig {
  points_per_message: number;
  cooldown_seconds: number;
  daily_limit: number;
  lottery_cost: number;
  lottery_prize: number;
  lottery_chance: number;
}

/**
 * ------------------
 * 未設定サーバー向けの初期値
 * ------------------
 * サーバー設定にgameが無い、または項目が欠けた場合に補う既定値を表す。resolveGameConfigはこの値を土台にして保存値を上書きする。
 */
export const GAME_DEFAULTS: Readonly<GameConfig> = {
  points_per_message: 1,
  cooldown_seconds: 60,
  daily_limit: 50,
  lottery_cost: 10,
  lottery_prize: 50,
  lottery_chance: 20,
};

/**
 * ------------------
 * 設定キーの列挙順
 * ------------------
 * GAME_DEFAULTSのキー順をそのまま保持し、保存値の走査と設定項目の列挙で共有する。キーを増やす場合は、既定値と許容範囲の追加も必要になる。
 */
export const GAME_CONFIG_KEYS: ReadonlyArray<keyof GameConfig> = Object.keys(
  GAME_DEFAULTS,
) as Array<keyof GameConfig>;

const GAME_CONFIG_RANGES: Record<keyof GameConfig, readonly [number, number]> =
  {
    points_per_message: [1, 1000],
    cooldown_seconds: [0, 86400],
    daily_limit: [1, 100000],
    lottery_cost: [1, 100000],
    lottery_prize: [0, 1000000],
    lottery_chance: [0, 100],
  };

/**
 * ------------------
 * 保存値の検証と範囲への丸め
 * ------------------
 * オブジェクトでない保存値や数値でない項目は既定値のまま残し、数値は切り捨てて項目ごとの許容範囲へ収める。未知のキーは無視する。
 */
export function resolveGameConfig(raw: unknown): GameConfig {
  const resolved = {...GAME_DEFAULTS};
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const stored = raw as Record<string, unknown>;
    for (const key of GAME_CONFIG_KEYS) {
      const value = stored[key];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      const [min, max] = GAME_CONFIG_RANGES[key];
      resolved[key] = Math.min(max, Math.max(min, Math.trunc(value)));
    }
  }
  return resolved;
}

/**
 * ------------------
 * サーバー設定からのゲーム設定取得
 * ------------------
 * GuildSettingsMapのgame項目を取り出してresolveGameConfigへ通す。未設定のサーバーでも、欠けのない設定が返る。
 */
export function gameConfigOf(settings: GuildSettingsMap): GameConfig {
  return resolveGameConfig(getSetting<unknown>(settings, 'game', null));
}

/**
 * ------------------
 * 保存完了メッセージへの整形
 * ------------------
 * 設定値を1行の完了文面へ埋め込む。単なる要約表示ではなく、保存直後の返信に使う前提の文面になる。
 */
export function formatGameConfigSummary(config: GameConfig): string {
  return `ゲーム設定を保存しました。メッセージ1回: ${config.points_per_message}pt / クールダウン: ${config.cooldown_seconds}秒 / 1日の上限: ${config.daily_limit}pt / 抽選: ${config.lottery_cost}pt（当選確率: ${config.lottery_chance}%、当選時の追加報酬: ${config.lottery_prize}pt）。`;
}
