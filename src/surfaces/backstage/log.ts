import {EmbedBuilder} from 'discord.js';
import type {GuildDeps} from '../shared/deps.js';
import {getSetting} from '../../platform/guild-settings.js';
import type {GuildSettingsMap} from '../../platform/guild-settings.js';
import {sendChannelEmbed} from '../shared/discord-ops.js';
import {logger} from '../../platform/logger.js';
import {truncateWithEllipsis} from '../../platform/text.js';

/**
 * ------------------
 * ログEmbedの指定内容
 * ------------------
 * title と color は必須で、description と fields は省略できる。
 * 文字数上限の切り詰めは buildLogEmbed 側が引き受けるため、
 * 呼び出し側は上限を気にせず渡してよい。
 */
export interface LogEmbedSpec {
  title: string;
  color: number;
  description?: string;
  fields?: Array<{name: string; value: string; inline?: boolean}>;
}

/**
 * ------------------
 * ログEmbedの色定数
 * ------------------
 * 参加・成功は green、削除・拒否・失敗は red、退出・編集は orange、
 * その他は blue を使う 24bit RGB 値。Object.freeze で固定し、実行中に書き換えない。
 */
export const LOG_COLORS = Object.freeze({
  green: 5763719,
  red: 15158332,
  orange: 15105570,
  blue: 3447003,
} as const);

const EMBED_TOTAL_MAX = 6000;

function codePointLength(text: string): number {
  return Array.from(text).length;
}

/**
 * ------------------
 * ログEmbedの組み立てと上限調整
 * ------------------
 * Discord の上限（タイトル256字、説明4096字、フィールド25件・名前256字・値1024字、
 * 合計6000字）に収まるよう切り詰め、超過分はまず description、
 * 次に末尾フィールドの値から削る。color が 0〜0xffffff の整数でなければ blue に落とし、
 * 空のタイトル・項目名・値は代替表記に置き換える。現在時刻のタイムスタンプを付ける。
 */
export function buildLogEmbed(spec: LogEmbedSpec): EmbedBuilder {
  const title = truncateWithEllipsis(spec.title || 'ログ', 256);
  const color =
    Number.isInteger(spec.color) && spec.color >= 0 && spec.color <= 0xffffff
      ? spec.color
      : LOG_COLORS.blue;
  let description = spec.description
    ? truncateWithEllipsis(spec.description, 4096)
    : '';
  const fields = (spec.fields ?? []).slice(0, 25).map(field => ({
    name: truncateWithEllipsis(field.name || '（項目）', 256),
    value: truncateWithEllipsis(field.value || '（なし）', 1024),
    inline: field.inline ?? false,
  }));
  const totalLength = () =>
    codePointLength(title) +
    codePointLength(description) +
    fields.reduce(
      (sum, field) =>
        sum + codePointLength(field.name) + codePointLength(field.value),
      0,
    );
  if (totalLength() > EMBED_TOTAL_MAX && description) {
    const overflow = totalLength() - EMBED_TOTAL_MAX;
    const keep = Math.max(0, codePointLength(description) - overflow);
    description = keep > 0 ? truncateWithEllipsis(description, keep) : '';
  }
  while (fields.length > 0 && totalLength() > EMBED_TOTAL_MAX) {
    const last = fields[fields.length - 1]!;
    const overflow = totalLength() - EMBED_TOTAL_MAX;
    const keep = codePointLength(last.value) - overflow;
    if (keep >= 1) {
      last.value = truncateWithEllipsis(last.value, keep);
      break;
    }
    fields.pop();
  }
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setTimestamp(new Date());
  if (description) embed.setDescription(description);
  for (const field of fields) embed.addFields(field);
  return embed;
}

/**
 * ------------------
 * 指定チャンネルへのログEmbed送信
 * ------------------
 * channelId が空なら何もしない。送信失敗（チャンネル削除・権限不足など）
 * は log_send_failed として警告に残し、例外は呼び出し側へ投げない。
 */
export async function sendEmbedToChannel(
  deps: GuildDeps,
  channelId: string,
  spec: LogEmbedSpec,
): Promise<void> {
  if (!channelId) return;
  try {
    await sendChannelEmbed(deps.client, channelId, buildLogEmbed(spec));
  } catch (error) {
    logger.warn('log_send_failed', {channel_id: channelId, error});
  }
}

/**
 * ------------------
 * 設定キーに基づくログEmbed送信
 * ------------------
 * サーバー設定 log.<key> のチャンネルIDを引いて送り、未設定・文字列以外・
 * 空白のみなら送らない。送信自体の失敗処理は sendEmbedToChannel に委ねる。
 */
export async function sendLogEmbed(
  deps: GuildDeps,
  settings: GuildSettingsMap | string,
  key: string,
  spec: LogEmbedSpec | (() => LogEmbedSpec),
): Promise<void> {
  const channelId =
    typeof settings === 'string'
      ? deps.settings.get<unknown>(settings, `log.${key}`, '')
      : getSetting<unknown>(settings, `log.${key}`, '');
  if (typeof channelId !== 'string' || channelId.trim() === '') return;
  await sendEmbedToChannel(
    deps,
    channelId.trim(),
    typeof spec === 'function' ? spec() : spec,
  );
}
