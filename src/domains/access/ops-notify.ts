import type {ChatInputCommandInteraction, Guild} from 'discord.js';
import {logger} from '../../platform/logger.js';
import {
  truncateToCodePoints,
  truncateWithEllipsis,
} from '../../platform/text.js';

/**
 * ------------------
 * 退出理由を分ける通知種別
 * ------------------
 * unknown_guild_leftは許可の証跡が無いサーバー、blocked_guild_leftはブラックリスト登録済みサーバーからの退出を表す。文面の見出しとログのkindにそのまま使う。
 */
export type OpsNotificationKind = 'unknown_guild_left' | 'blocked_guild_left';

/**
 * ------------------
 * 通知に載せるサーバーの写し
 * ------------------
 * 退出時点のサーバーIDを必須とし、名前・オーナーID・メンバー数は取得できない場合に省略できる。省略された項目や空の項目は、文面側で「不明」に落とす。
 */
export interface GuildSnapshot {
  guildId: string;
  guildName?: string;
  guildOwnerId?: string;
  memberCount?: number;
}

/**
 * ------------------
 * 種別と補足を加えた運用通知
 * ------------------
 * GuildSnapshotへ退出種別を必須で足し、発生時刻と補足は任意とする。occurredAtが未指定、または不正な日付の場合は、文面の構築時点で現在時刻に置き換える。
 */
export interface OpsNotification extends GuildSnapshot {
  kind: OpsNotificationKind;

  occurredAt?: Date;

  detail?: string;
}

const KIND_LABELS: Record<OpsNotificationKind, string> = {
  unknown_guild_left:
    '許可されていないサーバーへの参加を検知し、退出処理を行いました',
  blocked_guild_left:
    'ブラックリスト登録済みサーバーへの参加を検知し、退出処理を行いました',
};

const MESSAGE_LIMIT = 2000;

const JST_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function formatJst(at: Date | undefined): string {
  const valid =
    at !== undefined && !Number.isNaN(at.getTime()) ? at : new Date();
  return JST_FORMATTER.format(valid);
}

function singleLine(
  value: string | undefined,
  maxCodePoints: number,
): string | null {
  if (value === undefined) return null;
  // ------------------
  // 制御文字そのものを検出・除去する正規表現のため無効化する
  // ------------------
  // eslint-disable-next-line no-control-regex
  const flattened = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return flattened.length === 0
    ? null
    : truncateWithEllipsis(flattened, maxCodePoints);
}

function memberCountLabel(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0)
    return '不明';
  return String(Math.floor(value));
}

/**
 * ------------------
 * Guildオブジェクトからの写し取り
 * ------------------
 * 名前・オーナーID・メンバー数をそのまま写し、整形や切り詰めは文面構築側へ任せる。Guildが手元にある退出検知時の入口。
 */
export function snapshotFromGuild(guild: Guild): GuildSnapshot {
  return {
    guildId: guild.id,
    guildName: guild.name,
    guildOwnerId: guild.ownerId,
    memberCount: guild.memberCount,
  };
}

/**
 * ------------------
 * コマンド実行文脈からの写し取り
 * ------------------
 * サーバー内で実行されていればGuildから写し、DMなどGuildが無い場合はguildIdだけ（無ければ空文字）を残す。
 */
export function snapshotFromInteraction(
  interaction: ChatInputCommandInteraction,
): GuildSnapshot {
  const guild = interaction.guild;
  if (guild) return snapshotFromGuild(guild);
  return {guildId: interaction.guildId ?? ''};
}

/**
 * ------------------
 * Webhook本文の組み立て
 * ------------------
 * 制御文字を潰して1行化し、項目ごとに切り詰めたうえで全体を2000コードポイント以内に収める。発生時刻はAsia/Tokyoで表示し、補足が空ならその行自体を出さない。
 */
export function buildOpsMessage(notification: OpsNotification): string {
  const lines = [
    '[nightcalm] アクセス制御の通知',
    `内容：${KIND_LABELS[notification.kind]}（${notification.kind}）`,
    `発生時刻：${formatJst(notification.occurredAt)} JST`,
    `サーバー：${singleLine(notification.guildName, 100) ?? '不明'}（ID：${singleLine(notification.guildId, 32) ?? '不明'}）`,
    `サーバーオーナーID：${singleLine(notification.guildOwnerId, 32) ?? '不明'}`,
    `メンバー数：${memberCountLabel(notification.memberCount)}`,
  ];
  const detail = singleLine(notification.detail, 500);
  if (detail !== null) lines.push(`補足：${detail}`);
  return truncateToCodePoints(lines.join('\n'), MESSAGE_LIMIT);
}

/**
 * ------------------
 * 運用Webhookへの送信と失敗の握りつぶし
 * ------------------
 * Webhook未設定・HTTP失敗・通信例外のいずれでも例外を投げず、falseと警告ログで知らせる。送信は10秒で打ち切り、メンションは一切展開しない。
 */
export async function notifyOps(args: {
  webhookUrl: string | null;
  notification: OpsNotification;
  fetchFn?: typeof fetch | undefined;
}): Promise<boolean> {
  try {
    const message = buildOpsMessage(args.notification);
    if (!args.webhookUrl) {
      logger.warn('ops_notification', {
        kind: args.notification.kind,
        guild_id: args.notification.guildId,
        guild_name: singleLine(args.notification.guildName, 100) ?? undefined,
        delivered: false,
      });
      return false;
    }
    const fetchFn = args.fetchFn ?? fetch;
    const response = await fetchFn(args.webhookUrl, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({content: message, allowed_mentions: {parse: []}}),
      signal: AbortSignal.timeout(10_000),
    });

    try {
      await response.body?.cancel();
    } catch {
      // ------------------
      // 応答本文の破棄失敗は、送信成否の判定へ影響させない
      // ------------------
    }
    if (!response.ok) {
      logger.warn('ops_notification_failed', {
        kind: args.notification.kind,
        guild_id: args.notification.guildId,
        status: response.status,
      });
      return false;
    }
    return true;
  } catch (error) {
    logger.warn('ops_notification_failed', {
      kind: args.notification.kind,
      guild_id: args.notification.guildId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
