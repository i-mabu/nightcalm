import {truncateToCodePoints} from '../shared/shared.js';
import {LOG_COLORS} from './log.js';
import type {LogEmbedSpec} from './log.js';

/**
 * ------------------
 * 削除・編集ログ用メッセージ記録
 * ------------------
 * 編集・削除時に本文を引くための記録で、content・embedsText・
 * attachmentsText は保存時に上限まで切り詰め済み。cachedAt は記録時刻（ミリ秒）で、
 * TTL 判定に使う。
 */
export interface CachedMessage {
  guildId: string;
  channelId: string;
  messageId: string;
  authorId: string;
  authorName: string;

  content: string;

  embedsText: string;

  attachmentsText: string;
  attachmentCount: number;
  cachedAt: number;
}

/**
 * ------------------
 * メッセージキャッシュの上限指定
 * ------------------
 * maxEntries は保持件数、ttlMs は保持期間（ミリ秒）、maxContentLength は本文・Embed・
 * 添付テキストそれぞれの保存上限（コードポイント数）を表す。now は時刻取得の差し替え口で、
 * テストで固定時刻を渡すためにある。
 */
export interface MessageCacheOptions {
  maxEntries?: number;

  ttlMs?: number;

  maxContentLength?: number;

  now?: () => number;
}

/**
 * ------------------
 * メッセージキャッシュの既定上限
 * ------------------
 * 既定では最大2000件を24時間保持し、本文などの各テキストは1000コードポイントまで保存する。
 * オプションで正の有限値が渡された項目だけ上書きする。
 */
export const MESSAGE_CACHE_DEFAULTS = Object.freeze({
  maxEntries: 2000,
  ttlMs: 24 * 60 * 60 * 1000,
  maxContentLength: 1000,
} as const);

/**
 * ------------------
 * ログ本文抜粋の上限文字数
 * ------------------
 * 削除・編集ログへ載せる本文抜粋の上限で、単位はコードポイント数。
 * 超えた分は末尾の省略記号で示す。
 */
export const LOG_EXCERPT_MAX = 500;

/**
 * ------------------
 * 期限付きメッセージ記録の保持
 * ------------------
 * サーバー・チャンネル・メッセージIDの組をキーに記録し、put のたびに期限切れを掃除して、
 * 件数上限を超えたら古い順に捨てる。get は期限切れをその場で消して null を返し、
 * 返却値は複製なので呼び出し側の変更は内部へ響かない。
 * 編集時は updateContent が記録時刻も更新して保持期間を延ばす。
 */
export class MessageCache {
  private readonly entries = new Map<string, CachedMessage>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly maxContentLength: number;
  private readonly now: () => number;

  constructor(options: MessageCacheOptions = {}) {
    const sane = (value: number | undefined, fallback: number): number =>
      value !== undefined && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : fallback;
    this.maxEntries = sane(
      options.maxEntries,
      MESSAGE_CACHE_DEFAULTS.maxEntries,
    );
    this.ttlMs = sane(options.ttlMs, MESSAGE_CACHE_DEFAULTS.ttlMs);
    this.maxContentLength = sane(
      options.maxContentLength,
      MESSAGE_CACHE_DEFAULTS.maxContentLength,
    );
    this.now = options.now ?? (() => Date.now());
  }

  private static key(
    guildId: string,
    channelId: string,
    messageId: string,
  ): string {
    return `${guildId}:${channelId}:${messageId}`;
  }

  get size(): number {
    return this.entries.size;
  }

  put(
    message: Omit<
      CachedMessage,
      'content' | 'embedsText' | 'attachmentsText' | 'cachedAt'
    > & {
      content: string;
      embedsText?: string;
      attachmentsText?: string;
    },
  ): void {
    this.pruneExpired();
    const key = MessageCache.key(
      message.guildId,
      message.channelId,
      message.messageId,
    );
    this.entries.delete(key);
    this.entries.set(key, {
      guildId: message.guildId,
      channelId: message.channelId,
      messageId: message.messageId,
      authorId: message.authorId,
      authorName: truncateToCodePoints(message.authorName ?? '', 128),
      content: truncateToCodePoints(message.content, this.maxContentLength),
      embedsText: truncateToCodePoints(
        message.embedsText ?? '',
        this.maxContentLength,
      ),
      attachmentsText: truncateToCodePoints(
        message.attachmentsText ?? '',
        this.maxContentLength,
      ),
      attachmentCount:
        Number.isFinite(message.attachmentCount) && message.attachmentCount > 0
          ? Math.floor(message.attachmentCount)
          : 0,
      cachedAt: this.now(),
    });

    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get(
    guildId: string,
    channelId: string,
    messageId: string,
  ): CachedMessage | null {
    const key = MessageCache.key(guildId, channelId, messageId);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() - entry.cachedAt >= this.ttlMs) {
      this.entries.delete(key);
      return null;
    }

    return {...entry};
  }

  updateContent(
    guildId: string,
    channelId: string,
    messageId: string,
    content: string,
    embedsText?: string,
  ): void {
    const entry = this.get(guildId, channelId, messageId);
    if (!entry) return;
    const key = MessageCache.key(guildId, channelId, messageId);

    this.entries.delete(key);
    this.entries.set(key, {
      ...entry,
      content: truncateToCodePoints(content, this.maxContentLength),
      ...(embedsText !== undefined
        ? {embedsText: truncateToCodePoints(embedsText, this.maxContentLength)}
        : {}),
      cachedAt: this.now(),
    });
  }

  remove(guildId: string, channelId: string, messageId: string): void {
    this.entries.delete(MessageCache.key(guildId, channelId, messageId));
  }

  listByIds(
    guildId: string,
    channelId: string,
    messageIds: string[],
  ): CachedMessage[] {
    const found: CachedMessage[] = [];
    for (const messageId of messageIds) {
      const entry = this.get(guildId, channelId, messageId);
      if (entry) found.push(entry);
    }
    return found;
  }

  clearGuild(guildId: string): void {
    const prefix = `${guildId}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  pruneExpired(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (now - entry.cachedAt < this.ttlMs) break;
      this.entries.delete(key);
    }
  }
}

/**
 * ------------------
 * Embed平坦化の入力形
 * ------------------
 * Discord の Embed から平坦化に必要な項目だけを抜いた形で、欠けた項目は null・
 * undefined のどちらでもよい。fields は名前と値の組だけを見る。
 */
export interface EmbedLike {
  title?: string | null;
  description?: string | null;
  author?: {name?: string | null} | null;
  fields?: ReadonlyArray<{name: string; value: string}> | null;
  footer?: {text?: string | null} | null;
}

/**
 * ------------------
 * Embed内容のテキスト平坦化
 * ------------------
 * 最大10件の Embed について、投稿者名・タイトル・説明・フィールド（最大25件）・
 * フッターをこの順に改行でつなぐ。空の Embed は結果に含めず、1件も無ければ空文字列を返す。
 */
export function flattenEmbeds(embeds: readonly EmbedLike[]): string {
  const blocks: string[] = [];

  for (const embed of embeds.slice(0, 10)) {
    const lines: string[] = [];
    if (embed.author?.name) lines.push(embed.author.name);
    if (embed.title) lines.push(embed.title);
    if (embed.description) lines.push(embed.description);
    for (const field of (embed.fields ?? []).slice(0, 25))
      lines.push(`${field.name}: ${field.value}`);
    if (embed.footer?.text) lines.push(embed.footer.text);
    if (lines.length > 0) blocks.push(lines.join('\n'));
  }
  return blocks.join('\n');
}

/**
 * ------------------
 * 本文とEmbedテキストの合流
 * ------------------
 * 空白だけの部分を除いて本文と Embed テキストを改行でつなぎ、ログに載せる本文として扱う。
 * 両方空なら空文字列になる。
 */
export function bodyTextOf(content: string, embedsText: string): string {
  return [content, embedsText].filter(part => part.trim() !== '').join('\n');
}

/**
 * ------------------
 * 添付ファイル平坦化の入力形
 * ------------------
 * ファイル名は必須で、URL・contentType・size（バイト数）は欠けていてもよい。
 * size が無い場合は容量表記を省く。
 */
export interface AttachmentLike {
  name: string;
  url?: string | null;
  contentType?: string | null;
  size?: number | null;
}

/**
 * ------------------
 * 添付容量の表示整形
 * ------------------
 * バイト数を B・KB・MB のいずれかで小数1桁（B は整数）まで表示する。負数・
 * 非有限値は 0B とし、MB より大きい単位へは繰り上げない。
 */
export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '0B';
  if (size < 1024) return `${Math.floor(size)}B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)}KB`;
  return `${(size / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * ------------------
 * 添付ファイル一覧のテキスト平坦化
 * ------------------
 * 最大10件について名前とメタ情報（contentType・容量）と URL を行にし、
 * 欠けたメタ情報は省く。添付が無ければ空文字列を返す。
 */
export function flattenAttachments(
  attachments: readonly AttachmentLike[],
): string {
  const blocks: string[] = [];
  for (const attachment of attachments.slice(0, 10)) {
    const meta: string[] = [];
    if (attachment.contentType) meta.push(attachment.contentType);
    if (typeof attachment.size === 'number')
      meta.push(formatBytes(attachment.size));
    const lines = [
      meta.length > 0
        ? `${attachment.name} (${meta.join(', ')})`
        : attachment.name,
    ];
    if (attachment.url) lines.push(attachment.url);
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n');
}

/**
 * ------------------
 * ログ掲載用本文の抜粋
 * ------------------
 * 空白だけなら「（本文なし）」とし、
 * LOG_EXCERPT_MAX を超える本文は切り詰めて末尾に省略記号を付ける。
 */
export function excerptContent(content: string): string {
  if (content.trim() === '') return '（本文なし）';
  const excerpt = truncateToCodePoints(content, LOG_EXCERPT_MAX);
  return Array.from(excerpt).length < Array.from(content).length
    ? `${excerpt}…`
    : excerpt;
}

/**
 * ------------------
 * メッセージ削除ログEmbedの組み立て
 * ------------------
 * チャンネルとメッセージIDを常に出し、記録があれば投稿者・本文抜粋・
 * 添付（テキストが無ければ件数）を加える。記録が無い削除では本文欄にその旨を出し、
 * 投稿者は特定しない。
 */
export function buildMessageDeleteLogEmbed(
  entry: CachedMessage | null,
  target: {channelId: string; messageId: string},
): LogEmbedSpec {
  const fields: LogEmbedSpec['fields'] = [
    {name: 'チャンネル', value: `<#${target.channelId}>`, inline: true},
    {name: 'メッセージID', value: `\`${target.messageId}\``, inline: true},
  ];
  if (entry) {
    fields.push({
      name: '投稿者',
      value: `<@${entry.authorId}>（${entry.authorName}）`,
    });
    fields.push({
      name: '本文',
      value: excerptContent(bodyTextOf(entry.content, entry.embedsText)),
    });
    if (entry.attachmentCount > 0) {
      fields.push({
        name: '添付',
        value:
          entry.attachmentsText.trim() !== ''
            ? truncateToCodePoints(entry.attachmentsText, 1000)
            : `${entry.attachmentCount}件`,
      });
    }
  } else {
    fields.push({name: '本文', value: '（記録がありません）'});
  }
  return {title: 'メッセージ削除', color: LOG_COLORS.red, fields};
}

/**
 * ------------------
 * 編集ログを出すかの判定
 * ------------------
 * editedTimestamp が null の更新（Embed 展開など編集でない変更）は対象外とする。
 * 編集前後がともに分かり本文も Embed テキストも同じなら出さず、
 * それ以外は記録が無くても出す。
 */
export function shouldLogMessageEdit(
  before: CachedMessage | null,
  after: {content: string; embedsText: string} | null,
  editedTimestamp: number | null,
): boolean {
  if (editedTimestamp === null) return false;
  if (
    before &&
    after &&
    before.content === after.content &&
    before.embedsText === after.embedsText
  ) {
    return false;
  }
  return true;
}

/**
 * ------------------
 * メッセージ編集ログEmbedの組み立て
 * ------------------
 * 変更前は記録の本文（無ければ添付テキスト、それも無ければ記録なし表記）、
 * 変更後は取得できた本文を抜粋して並べる。after が null の場合は取得できなかった旨を出し、
 * 投稿者は記録がある場合だけ示す。
 */
export function buildMessageEditLogEmbed(
  before: CachedMessage | null,
  after: {content: string; embedsText: string} | null,
  target: {channelId: string; messageId: string},
): LogEmbedSpec {
  const fields: LogEmbedSpec['fields'] = [
    {name: 'チャンネル', value: `<#${target.channelId}>`, inline: true},
    {name: 'メッセージID', value: `\`${target.messageId}\``, inline: true},
  ];
  if (before) {
    fields.push({
      name: '投稿者',
      value: `<@${before.authorId}>（${before.authorName}）`,
    });
  }
  fields.push({
    name: '変更前',
    value: before
      ? excerptContent(
          bodyTextOf(before.content, before.embedsText) ||
            before.attachmentsText,
        )
      : '（記録がありません）',
  });
  fields.push({
    name: '変更後',
    value:
      after === null
        ? '（取得できませんでした）'
        : excerptContent(bodyTextOf(after.content, after.embedsText)),
  });
  return {title: 'メッセージ編集', color: LOG_COLORS.orange, fields};
}

/**
 * ------------------
 * メッセージ一括削除ログEmbedの組み立て
 * ------------------
 * 削除総件数と、記録が残っていた分から最大 maxSamples 件（既定5件、上限25件）
 * の本文サンプルを1行100コードポイントまでで並べる。
 * 記録分がサンプルを超える場合は残り件数を添え、記録が1件も無ければ本文欄自体を出さない。
 */
export function buildBulkDeleteLogEmbed(
  entries: CachedMessage[],
  target: {channelId: string; total: number},
  maxSamples = 5,
): LogEmbedSpec {
  const sampleLimit =
    Number.isFinite(maxSamples) && maxSamples > 0
      ? Math.min(Math.floor(maxSamples), 25)
      : 0;
  const fields: LogEmbedSpec['fields'] = [
    {name: 'チャンネル', value: `<#${target.channelId}>`, inline: true},
    {name: '件数', value: `${target.total}件`, inline: true},
  ];
  if (entries.length > 0) {
    const lines: string[] = [];
    for (const entry of entries.slice(0, sampleLimit)) {
      lines.push(
        `- <@${entry.authorId}>: ${truncateToCodePoints(excerptContent(bodyTextOf(entry.content, entry.embedsText) || entry.attachmentsText), 100)}`,
      );
    }
    if (entries.length > sampleLimit)
      lines.push(`ほか${entries.length - sampleLimit}件（記録分）`);
    fields.push({
      name: '本文（記録分）',
      value: truncateToCodePoints(lines.join('\n'), 1000),
    });
  }
  return {title: 'メッセージ一括削除', color: LOG_COLORS.red, fields};
}
