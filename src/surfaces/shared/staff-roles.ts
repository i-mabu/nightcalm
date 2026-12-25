import type {ButtonInteraction, ChatInputCommandInteraction} from 'discord.js';
import type {GuildSettings} from '../../platform/guild-settings.js';
import {getSetting} from '../../platform/guild-settings.js';
import {hasServerAdminPermission} from './shared.js';

/**
 * 👥 運営役職の識別子
 * 月主・近侍・月司・宵守・夜司・夜衛の6役職を表す。
 * ギルド設定 staff.roles のキーとしても使う。
 */
export type StaffRoleKey =
  'tsukishu' | 'kinji' | 'tsukiji' | 'yoimori' | 'yaji' | 'yaei';

/**
 * 👥 運営役職の定義一覧
 * 識別子・表示名・格付け（rank）の組で、表示と登録コマンドの順序も兼ねる。
 * 夜衛1、夜司2、宵守・月司3、近侍・月主4とし、上位は下位の操作を含む。
 */
export const STAFF_ROLE_DEFS: ReadonlyArray<{
  key: StaffRoleKey;
  label: string;
  rank: number;
}> = Object.freeze([
  {key: 'tsukishu', label: '月主', rank: 4},
  {key: 'kinji', label: '近侍', rank: 4},
  {key: 'tsukiji', label: '月司', rank: 3},
  {key: 'yoimori', label: '宵守', rank: 3},
  {key: 'yaji', label: '夜司', rank: 2},
  {key: 'yaei', label: '夜衛', rank: 1},
] as const);

const RANK_LABELS: Record<number, string> = {
  1: '夜衛以上',
  2: '夜司以上',
  3: '宵守・月司以上',
  4: '近侍・月主',
};

/**
 * 👥 役職ロール登録の保存形式
 * 役職識別子から Discord ロールIDへの対応で、未登録の役職はキー自体が無い。
 * ギルド設定キー staff.roles に保存する。
 */
export type StaffRoleConfig = Partial<Record<StaffRoleKey, string>>;

const STAFF_ROLES_SETTING_KEY = 'staff.roles';

/**
 * 👥 登録済み役職ロールの読み取り
 * 形が崩れた値や空文字のIDは落とし、1件も無ければ null を返して
 * 「未登録＝従来の ManageGuild 基準」を表す。
 */
export function staffRoleConfigOf(
  settings: GuildSettings,
  guildId: string,
): StaffRoleConfig | null {
  const raw = getSetting<unknown>(
    settings.getAll(guildId),
    STAFF_ROLES_SETTING_KEY,
    null,
  );
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const config: StaffRoleConfig = {};
  for (const def of STAFF_ROLE_DEFS) {
    const value = (raw as Record<string, unknown>)[def.key];
    if (typeof value === 'string' && value !== '') config[def.key] = value;
  }
  return Object.keys(config).length === 0 ? null : config;
}

/**
 * 👥 役職ロールの保存
 * 空の対応を渡すと登録自体を削除し、従来の ManageGuild 基準へ戻す。
 */
export function saveStaffRoleConfig(
  settings: GuildSettings,
  guildId: string,
  config: StaffRoleConfig,
): void {
  const cleaned: StaffRoleConfig = {};
  for (const def of STAFF_ROLE_DEFS) {
    const value = config[def.key];
    if (value) cleaned[def.key] = value;
  }
  settings.set(
    guildId,
    STAFF_ROLES_SETTING_KEY,
    Object.keys(cleaned).length === 0 ? null : cleaned,
  );
}

/**
 * 👥 実行者の保持ロールID一覧
 * GuildMember 形式（roles.cache）と API 形式（roles がID配列）の
 * どちらでも取り出せるようにし、取れなければ空配列を返す。
 */
export function memberRoleIds(
  interaction: ChatInputCommandInteraction | ButtonInteraction,
): string[] {
  const member = interaction.member as {roles?: unknown} | null | undefined;
  const roles = member?.roles;
  if (Array.isArray(roles)) {
    return roles.filter((role): role is string => typeof role === 'string');
  }
  if (
    roles !== null &&
    typeof roles === 'object' &&
    'cache' in roles &&
    roles.cache instanceof Map
  ) {
    return [...roles.cache.keys()].filter(
      (role): role is string => typeof role === 'string',
    );
  }
  return [];
}

/**
 * 👥 実行者の役職格付け
 * 登録済みロールと保持ロールを照合し、最も高い rank を返す。
 * 未登録・該当なしは0で、役職による許可は無いことを表す。
 */
export function staffRankOf(
  config: StaffRoleConfig | null,
  roleIds: readonly string[],
): number {
  if (config === null) return 0;
  const held = new Set(roleIds);
  let rank = 0;
  for (const def of STAFF_ROLE_DEFS) {
    const roleId = config[def.key];
    if (roleId && held.has(roleId)) rank = Math.max(rank, def.rank);
  }
  return rank;
}

/**
 * 👥 管理操作の必要格付け
 * コマンド名とサブコマンド名から必要な rank を返し、一般メンバー向けは
 * null とする。配分は2026-12-23決定どおりで、設定変更は全部
 * 近侍・月主（rank4）、ポイント付与は宵守・月司以上（rank3）、
 * 月隠れ専用作成は夜司以上（rank2）、日常対応は夜衛以上（rank1）。
 * 読み上げ系も実挙動どおりここで配分し、join・leave・say・speakers・
 * 文字起こし（transcribe）と自分用設定（config）は全員可、辞書は自分用が全員可でサーバー用の
 * 登録・削除だけ rank4 とする。辞書の対象は targetName（'user' / 'guild'）
 * で渡し、未指定の登録・削除は安全側で rank4 とする。
 * 未知の管理系コマンドは安全側で rank4 とする。
 */
export function requiredStaffRank(
  commandName: string,
  subcommandName: string,
  targetName?: string,
): number | null {
  switch (commandName) {
    case 'omikuji':
    case 'points':
    case 'lottery':
    case 'buy':
    case 'ai':
    case 'game':
    case 'today':
    case 'random':
    case 'profile':
    case 'ranking':
    case 'ping':
    case 'recruit':
      return null;
    case 'shop':
      return subcommandName === 'list' ? null : 4;
    case 'ticket':
      return subcommandName === 'close' ? null : 4;
    case 'tsukigakure':
      return subcommandName === 'panel' ? 4 : 2;
    case 'invite':
      if (subcommandName === 'recent') return 1;
      if (subcommandName === 'panel') return 4;
      return null;
    case 'staff-roles':
      return subcommandName === 'show' ? 1 : 4;
    case 'blacklist':
    case 'sticky':
    case 'game-logs':
    case 'game-stats':
      return 1;
    case 'game-points':
      return 3;
    case 'autorole':
      return subcommandName === 'show' ? 1 : 4;
    case 'vc-auto':
      return subcommandName === 'list' ? 1 : 4;
    case 'welcome':
    case 'goodbye':
    case 'logs':
    case 'role-panel':
    case 'game-config':
      return 4;
    case 'join':
    case 'leave':
    case 'say':
    case 'speakers':
    case 'config':
    case 'transcribe':
      return null;
    case 'guild-config':
      return subcommandName === 'show' ? null : 4;
    case 'dictionary':
      if (subcommandName === 'list') return null;
      return targetName === 'user' ? null : 4;
    default:
      return 4;
  }
}

/**
 * 👥 必要格付けの表示名
 * 権限不足の文面で「どの役職が要るか」を示すための名前を返す。
 */
export function staffRankLabel(rank: number): string {
  return RANK_LABELS[rank] ?? '運営';
}

/**
 * 👥 管理操作の実行可否
 * ManageGuild / Administrator 保持者は常に対象。役職ロール未登録の間は
 * 従来どおり ManageGuild 基準のみで、登録後は保持ロールの rank が
 * 必要格付け以上なら実行できる。
 */
export function canUseStaffOperation(
  settings: GuildSettings,
  guildId: string,
  interaction: ChatInputCommandInteraction | ButtonInteraction,
  requiredRank: number,
): boolean {
  if (hasServerAdminPermission(interaction.memberPermissions?.bitfield)) {
    return true;
  }
  const config = staffRoleConfigOf(settings, guildId);
  if (config === null) return false;
  return staffRankOf(config, memberRoleIds(interaction)) >= requiredRank;
}

/**
 * 👥 権限不足の文面
 * 必要な役職と、ManageGuild 保持者も実行できることを示す。
 */
export function staffPermissionMessage(requiredRank: number): string {
  return `この操作には${staffRankLabel(requiredRank)}の役職（または「管理者」／「サーバー管理」権限）が必要です。`;
}
