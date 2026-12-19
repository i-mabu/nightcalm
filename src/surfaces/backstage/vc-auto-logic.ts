import {getSetting} from '../../platform/guild-settings.js';
import type {GuildSettingsMap} from '../../platform/guild-settings.js';

/**
 * ------------------
 * 一時VCロビー登録の保存形
 * ------------------
 * lobby_id のボイスチャンネル参加を起点に、category_id 配下へ一時VCを作る。
 * mode が numbered の場合は base_name を採番の基礎名とし、
 * target_category_id は解決済みの生成先カテゴリーを覚えるための任意項目とする。
 */
export interface VcAutoLobby {
  lobby_id: string;
  category_id: string;

  mode?: string;

  base_name?: string;

  target_category_id?: string;
}

/**
 * ------------------
 * 生成済み一時VCの保存形
 * ------------------
 * channel_id は生成した一時VC、owner_id は参加して生成を起こしたメンバーを表す。
 * 空室判定と掃除はこの一覧を正とする。
 */
export interface VcAutoTemp {
  channel_id: string;
  owner_id: string;
}

/**
 * ------------------
 * ユーザー名方式の一時VC名
 * ------------------
 * 表示名の空白を畳んで80コードポイントまでに切り、「<名前>のVC」とする。
 * 名前が空なら「専用VC」とする。
 */
export function tempVoiceChannelName(username: string): string {
  const cleaned = Array.from(username.replace(/\s+/g, ' ').trim())
    .slice(0, 80)
    .join('');
  return cleaned ? `${cleaned}のVC` : '専用VC';
}

const KANJI_DIGITS = [
  '',
  '壱',
  '弐',
  '参',
  '肆',
  '伍',
  '陸',
  '漆',
  '捌',
  '玖',
] as const;
const KANJI_UNITS = ['', '拾', '百', '千'] as const;

function kanjiBelowMan(value: number): string {
  let result = '';
  let rest = value;
  for (let place = 3; place >= 1; place--) {
    const unit = 10 ** place;
    const digit = Math.floor(rest / unit);
    rest %= unit;
    if (digit === 1) result += KANJI_UNITS[place] ?? '';
    else if (digit > 1)
      result += (KANJI_DIGITS[digit] ?? '') + (KANJI_UNITS[place] ?? '');
  }
  if (rest > 0) result += KANJI_DIGITS[rest] ?? '';
  return result;
}

/**
 * ------------------
 * 採番用漢数字への変換
 * ------------------
 * 正の整数を大字（壱・弐・拾・百・千・万）で表し、1万以上は万の位まで組み立てる。0以下・
 * 非整数・1億以上は十進表記のまま返す。
 */
export function toKanjiNumeral(value: number): string {
  if (!Number.isInteger(value) || value <= 0) return String(value);

  if (value >= 100_000_000) return String(value);
  const man = Math.floor(value / 10000);
  const rest = value % 10000;

  const head = man === 1 ? '万' : man > 1 ? `${kanjiBelowMan(man)}万` : '';
  return head + kanjiBelowMan(rest);
}

/**
 * ------------------
 * ロビー名からの宴名導出
 * ------------------
 * 「〇〇の門」で終わるロビー名から「〇〇の宴」を導き、接尾辞が無い、
 * または頭が空の場合は null を返して採番方式の登録を止める。
 */
export function deriveBanquetBaseName(lobbyName: string): string | null {
  const suffix = 'の門';
  if (!lobbyName.endsWith(suffix)) return null;
  const head = lobbyName.slice(0, -suffix.length);
  if (!head) return null;
  return `${head}の宴`;
}

/**
 * ------------------
 * 採番方式の一時VC名
 * ------------------
 * 基礎名の後ろに中黒と漢数字の番号を付け、「〇〇の宴・壱」の形にする。
 * 番号の漢字化は toKanjiNumeral に委ねる。
 */
export function numberedVoiceChannelName(
  baseName: string,
  number: number,
): string {
  return `${baseName}・${toKanjiNumeral(number)}`;
}

/**
 * ------------------
 * ロビー別採番カウンタの保存形
 * ------------------
 * ロビーIDごとに最後に使った番号を保持する。番号は再利用しないため、
 * 一時VCが消えてもカウンタは戻さない。
 */
export interface VcAutoCounters {
  [lobbyId: string]: number;
}

/**
 * ------------------
 * ロビーの次番号の払い出し
 * ------------------
 * 現在値が正の整数でなければ0とみなし、1増やした番号と更新後のカウンタ全体を返す。
 * 引数のカウンタ自体は書き換えず、保存は呼び出し側が行う。
 */
export function takeNextVcNumber(
  counters: VcAutoCounters,
  lobbyId: string,
): {number: number; counters: VcAutoCounters} {
  const used = counters[lobbyId];
  const number =
    (typeof used === 'number' && Number.isInteger(used) && used > 0
      ? used
      : 0) + 1;
  return {number, counters: {...counters, [lobbyId]: number}};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

/**
 * ------------------
 * 保存済みロビー一覧の検証付き読み取り
 * ------------------
 * 配列でない保存値は空一覧とし、lobby_id の無い要素や文字列でない項目は落とす。mode・
 * base_name・target_category_id は文字列で入っている場合だけ残す。
 */
export function parseVcAutoLobbies(value: unknown): VcAutoLobby[] {
  if (!Array.isArray(value)) return [];
  const lobbies: VcAutoLobby[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const lobbyId = stringField(entry, 'lobby_id');
    if (!lobbyId) continue;
    const lobby: VcAutoLobby = {
      lobby_id: lobbyId,
      category_id: stringField(entry, 'category_id'),
    };
    const mode = stringField(entry, 'mode');
    if (mode) lobby.mode = mode;
    const baseName = stringField(entry, 'base_name');
    if (baseName) lobby.base_name = baseName;
    const targetCategoryId = stringField(entry, 'target_category_id');
    if (targetCategoryId) lobby.target_category_id = targetCategoryId;
    lobbies.push(lobby);
  }
  return lobbies;
}

/**
 * ------------------
 * 保存済み一時VC一覧の検証付き読み取り
 * ------------------
 * 配列でない保存値は空一覧とし、
 * channel_id と owner_id の両方が文字列で揃った要素だけを残す。
 */
export function parseVcAutoTemps(value: unknown): VcAutoTemp[] {
  if (!Array.isArray(value)) return [];
  const temps: VcAutoTemp[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const channelId = stringField(entry, 'channel_id');
    const ownerId = stringField(entry, 'owner_id');
    if (channelId && ownerId)
      temps.push({channel_id: channelId, owner_id: ownerId});
  }
  return temps;
}

/**
 * ------------------
 * 保存済み採番カウンタの検証付き読み取り
 * ------------------
 * オブジェクトでない保存値は空とし、正の整数の値だけをロビー別カウンタとして残す。
 */
export function parseVcAutoCounters(value: unknown): VcAutoCounters {
  if (!isRecord(value)) return {};
  const counters: VcAutoCounters = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'number' && Number.isInteger(entry) && entry > 0) {
      counters[key] = entry;
    }
  }
  return counters;
}

/**
 * ------------------
 * サーバー設定からのロビー一覧取得
 * ------------------
 * 設定 vcauto.lobbies を検証付きで読み、壊れた保存値でも空一覧として扱える形で返す。
 */
export function lobbiesOf(settings: GuildSettingsMap): VcAutoLobby[] {
  return parseVcAutoLobbies(
    getSetting<unknown>(settings, 'vcauto.lobbies', []),
  );
}

/**
 * ------------------
 * サーバー設定からの一時VC一覧取得
 * ------------------
 * 設定 vcauto.temps を検証付きで読み、掃除や空室判定がそのまま使える形で返す。
 */
export function tempsOf(settings: GuildSettingsMap): VcAutoTemp[] {
  return parseVcAutoTemps(getSetting<unknown>(settings, 'vcauto.temps', []));
}

/**
 * ------------------
 * サーバー設定からの採番カウンタ取得
 * ------------------
 * 設定 vcauto.counters を検証付きで読み、次番号の払い出しに使える形で返す。
 */
export function countersOf(settings: GuildSettingsMap): VcAutoCounters {
  return parseVcAutoCounters(
    getSetting<unknown>(settings, 'vcauto.counters', {}),
  );
}
