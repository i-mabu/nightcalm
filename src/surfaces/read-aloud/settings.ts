/**
 * ------------------
 * 解決後の読み上げ設定
 * ------------------
 * enabled は自動読み上げの可否、speed と volume は倍率、speaker_id は VOICEVOX の話者ID。
 * transcribe 系はサーバー用設定にだけ現れ、個人設定では保存時に取り除かれる。
 */
export interface ReadAloudSettings {
  enabled: boolean;

  transcribe_enabled?: boolean;

  transcribe_channel_id?: string | null;

  speed: number;

  volume: number;

  speaker_id: number;
}

/**
 * ------------------
 * 読み上げ設定の既定値
 * ------------------
 * 自動読み上げは無効、話速と音量は1.0倍、話者はID 1。凍結してあるため、
 * 解決処理は複製してから各スコープの差分を重ねる。
 */
export const DEFAULT_READ_ALOUD_SETTINGS: Readonly<ReadAloudSettings> =
  Object.freeze({
    enabled: false,
    speed: 1.0,
    volume: 1.0,
    speaker_id: 1,
  });

/**
 * ------------------
 * 設定スナップショットの取得元
 * ------------------
 * スコープごとの保存JSONと版番号を引く最小の口。版0は未保存を表し、
 * resolveReadAloudSettings はそのスコープを重ねない。
 */
export interface SettingsSnapshotSource {
  getReadAloudSettings(
    scope: string,
    scopeId: string,
  ): {settingsJson: string; revision: number};
}

/**
 * ------------------
 * 解決済み設定とその版
 * ------------------
 * settings は差分適用後の値、revision は各スコープの版を連結した文字列で、
 * 音声キャッシュのキーに混ぜて設定変更前の音声を再利用させない。
 */
export interface ResolvedReadAloudSettings {
  settings: ReadAloudSettings;

  revision: string;
}

function clampRange(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.min(maximum, value));
}

function parsePartialSettings(
  settingsJson: string,
): Partial<ReadAloudSettings> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(settingsJson) as unknown;
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  const partial: Partial<ReadAloudSettings> = {};
  if (typeof record.enabled === 'boolean') partial.enabled = record.enabled;
  if (typeof record.speed === 'number')
    partial.speed = clampRange(record.speed, 0.5, 2.0);
  if (typeof record.volume === 'number')
    partial.volume = clampRange(record.volume, 0.0, 2.0);
  if (
    typeof record.speaker_id === 'number' &&
    Number.isInteger(record.speaker_id) &&
    record.speaker_id >= 0 &&
    record.speaker_id <= 100_000
  ) {
    partial.speaker_id = record.speaker_id;
  }
  if (typeof record.transcribe_enabled === 'boolean') {
    partial.transcribe_enabled = record.transcribe_enabled;
  }
  if (record.transcribe_channel_id === null) {
    partial.transcribe_channel_id = null;
  } else if (
    typeof record.transcribe_channel_id === 'string' &&
    record.transcribe_channel_id.trim() !== '' &&
    record.transcribe_channel_id.length <= 32
  ) {
    partial.transcribe_channel_id = record.transcribe_channel_id;
  }
  return partial;
}

/**
 * ------------------
 * 3スコープ設定の解決
 * ------------------
 * 既定値へ global、サーバー、本人の順に差分を重ね、本人の指定を最優先にする。
 * 壊れたJSONや範囲外の値は項目ごとに捨てるか丸めるため、1項目の破損で全体は落ちない。
 */
export function resolveReadAloudSettings(
  source: SettingsSnapshotSource,
  guildId: string,
  userId?: string,
): ResolvedReadAloudSettings {
  const scopes: Array<{scope: string; scopeId: string}> = [
    {scope: 'global', scopeId: 'global'},
    {scope: 'guild', scopeId: guildId},
    ...(userId ? [{scope: 'user', scopeId: userId}] : []),
  ];
  let resolved: ReadAloudSettings = {...DEFAULT_READ_ALOUD_SETTINGS};
  const revisions: number[] = [];
  for (const {scope, scopeId} of scopes) {
    const snapshot = source.getReadAloudSettings(scope, scopeId);
    revisions.push(snapshot.revision);
    if (snapshot.revision > 0) {
      resolved = {...resolved, ...parsePartialSettings(snapshot.settingsJson)};
    }
  }
  return {settings: resolved, revision: revisions.join(':')};
}
