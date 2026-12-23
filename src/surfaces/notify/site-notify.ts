import {logger} from '../../platform/logger.js';
import {truncateWithEllipsis} from '../../platform/text.js';

/**
 * 📨 サイト通知の種別
 * application は参加申請、contact はお問い合わせを表し、
 * 種別ごとにカーソルと取得先クエリを分ける。
 */
export type SiteNotifyKind = 'application' | 'contact';

/**
 * 📨 定期取得で巡回する通知種別
 * 参加申請とお問い合わせの2種をこの順に巡回する固定一覧とする。
 * 片方の失敗が他方を止めないよう、pollSiteNotifications が種別ごとに例外を捕捉する。
 */
export const SITE_NOTIFY_KINDS: readonly SiteNotifyKind[] = Object.freeze([
  'application',
  'contact',
] as const);

/**
 * 📨 サイト通知1件の内容
 * id はカーソル比較に使う連番、number は申請・問い合わせ番号、displayName・summary・
 * createdAt は Discord 通知へそのまま載せる表示項目とする。
 */
export interface SiteNotificationItem {
  id: number;

  number: string;
  displayName: string;

  summary: string;
  createdAt: string;

  discordId?: string | null;
}

/**
 * 📨 サイト通知取得結果の1ページ
 * items は after より新しい通知の候補、latestId はその種別の最新IDで、
 * 初回初期化と巻き戻り検出に使う。
 */
export interface SiteNotifyPage {
  items: SiteNotificationItem[];
  latestId: number;
}

/**
 * 📨 サイト通知ポーリングの依存口
 * fetchPage はページ取得、getCursor・
 * setCursor は種別ごとの最終通知IDの読み書き（null は未初期化）、
 * notify は1件の Discord 送信を引き受ける。カーソルは通知成功のたびに進める前提で組む。
 */
export interface SiteNotifyDeps {
  fetchPage: (kind: SiteNotifyKind, after: number) => Promise<SiteNotifyPage>;
  getCursor: (kind: SiteNotifyKind) => number | null;
  setCursor: (kind: SiteNotifyKind, lastId: number) => void;
  notify: (kind: SiteNotifyKind, item: SiteNotificationItem) => Promise<void>;
}

const FETCH_TIMEOUT_MS = 15_000;

const MAX_RESPONSE_BYTES = 1_048_576;

const MAX_ITEMS_PER_PAGE = 1_000;

const MAX_NOTIFY_PER_POLL = 100;

async function readBodyCapped(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new Error('サイト連携APIの応答が大きすぎます');
  }
  if (!res.body) {
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES)
      throw new Error('サイト連携APIの応答が大きすぎます');
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error('サイト連携APIの応答が大きすぎます');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isValidId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * 🌐 サイト連携APIからの通知ページ取得
 * ベースURLのパス配下 /api/integration/notifications へ kind と after を付けて Bearer 認証
 * で取得し、リダイレクトは追わない。応答は15秒で打ち切り、
 * 1MiB を超える本文と項目の型が崩れた応答は例外とする。
 * after が正しいIDでなければ0から取得し、items は最大1000件まで受け取る。
 */
export async function fetchSiteNotifyPage(
  baseUrl: string,
  secret: string,
  kind: SiteNotifyKind,
  after: number,
  fetchFn: typeof fetch = fetch,
): Promise<SiteNotifyPage> {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    // ⚠️ ベースURLの解析失敗
    // 設定ミスを利用者に分かる文面へ変えるため、元の例外はここで置き換える。
    throw new Error('サイト連携APIのベースURLが不正です');
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    throw new Error('サイト連携APIのベースURLが不正です');
  }
  const afterId = isValidId(after) ? after : 0;
  const url = new URL(
    `${base.pathname.replace(/\/+$/, '')}/api/integration/notifications`,
    base.origin,
  );
  url.searchParams.set('kind', kind);
  url.searchParams.set('after', String(afterId));
  const res = await fetchFn(url.toString(), {
    headers: {authorization: `Bearer ${secret}`},
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'error',
  });
  if (!res.ok) {
    throw new Error(
      `サイト連携APIがエラー（HTTP ${res.status}、kind=${kind}）を返しました`,
    );
  }
  let data: Partial<SiteNotifyPage>;
  try {
    data = JSON.parse(await readBodyCapped(res)) as Partial<SiteNotifyPage>;
  } catch (error) {
    if (error instanceof Error && error.message.includes('大きすぎます'))
      throw error;
    throw new Error(`サイト連携APIの応答形式が不正です（kind=${kind}）`);
  }
  if (!Array.isArray(data.items) || !isValidId(data.latestId)) {
    throw new Error(`サイト連携APIの応答形式が不正です（kind=${kind}）`);
  }
  const items = data.items.slice(0, MAX_ITEMS_PER_PAGE);
  for (const item of items) {
    if (
      !isValidId(item?.id) ||
      item.id === 0 ||
      typeof item?.number !== 'string' ||
      typeof item?.displayName !== 'string' ||
      typeof item?.summary !== 'string' ||
      typeof item?.createdAt !== 'string' ||
      (item?.discordId !== undefined &&
        item.discordId !== null &&
        typeof item.discordId !== 'string')
    ) {
      throw new Error(
        `サイト連携APIの通知項目の形式が不正です（kind=${kind}）`,
      );
    }
  }
  return {items, latestId: data.latestId};
}

/**
 * 📌 1種別ポーリングの結果
 * notified は今回 Discord へ送った件数、
 * initialized はカーソル初期化または巻き戻りで通知を送らずに基準だけ合わせたことを表す。
 */
export interface PollOutcome {
  notified: number;
  initialized: boolean;
}

/**
 * 📨 1種別の新着通知とカーソル前進
 * カーソル未初期化なら最新IDを基準に保存して過去分を送らず、
 * latestId がカーソルより小さい巻き戻りでも基準を合わせ直して送らない。
 * 通常時はカーソルより新しい項目をID順に最大100件まで通知し、
 * 1件送るごとにカーソルをそのIDへ進めるため、途中で失敗しても送信済み分は再送しない。
 */
export async function pollSiteNotifyKind(
  deps: SiteNotifyDeps,
  kind: SiteNotifyKind,
): Promise<PollOutcome> {
  const cursor = deps.getCursor(kind);
  const page = await deps.fetchPage(kind, cursor ?? 0);
  if (cursor === null) {
    deps.setCursor(kind, page.latestId);
    logger.info('site_notify_cursor_initialized', {
      kind,
      latest_id: page.latestId,
    });
    return {notified: 0, initialized: true};
  }
  if (page.latestId < cursor) {
    deps.setCursor(kind, page.latestId);
    logger.warn('site_notify_cursor_rewound', {
      kind,
      cursor,
      latest_id: page.latestId,
    });
    return {notified: 0, initialized: true};
  }
  const seen = new Set<number>();
  const pending = [...page.items]
    .filter(
      item =>
        item.id > cursor && !seen.has(item.id) && (seen.add(item.id), true),
    )
    .sort((a, b) => a.id - b.id)
    .slice(0, MAX_NOTIFY_PER_POLL);
  let notified = 0;
  for (const item of pending) {
    await deps.notify(kind, item);
    deps.setCursor(kind, item.id);
    notified += 1;
  }
  return {notified, initialized: false};
}

const consecutivePollFailures = new Map<SiteNotifyKind, number>();

/**
 * ⚠️ 全種別のポーリングと失敗記録
 * 参加申請とお問い合わせを順に取得し、
 * 種別ごとの失敗は連続失敗回数とともに記録して他種別へ進む。初回失敗は警告、
 * 連続失敗中はデバッグに落とし、回復時と送信件数は情報ログに残す。例外は外へ投げない。
 */
export async function pollSiteNotifications(
  deps: SiteNotifyDeps,
): Promise<void> {
  for (const kind of SITE_NOTIFY_KINDS) {
    try {
      const outcome = await pollSiteNotifyKind(deps, kind);
      const failures = consecutivePollFailures.get(kind) ?? 0;
      if (failures > 0) {
        consecutivePollFailures.delete(kind);
        logger.info('site_notify_poll_recovered', {
          kind,
          consecutive_failures: failures,
        });
      }
      if (outcome.notified > 0) {
        logger.info('site_notify_sent', {kind, count: outcome.notified});
      }
    } catch (error) {
      const failures = (consecutivePollFailures.get(kind) ?? 0) + 1;
      consecutivePollFailures.set(kind, failures);
      const fields = {kind, consecutive_failures: failures, error};
      if (failures === 1) logger.warn('site_notify_poll_failed', fields);
      else logger.debug('site_notify_poll_failed', fields);
    }
  }
}

/**
 * 🕐 サイト通知の定期実行タイマー
 * 構築時に間隔（秒）を受け取り、1秒未満・非有限値は60秒に落とす。
 * start は即時1回実行してから間隔実行へ移り、二重開始は無視する。
 * 実行中の tick への重なりは避け、タイマーは unref してプロセス終了を妨げない。
 */
export class SiteNotifyPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private readonly intervalMs: number;

  constructor(
    private readonly deps: SiteNotifyDeps,
    intervalSeconds: number,
  ) {
    const seconds =
      Number.isFinite(intervalSeconds) && intervalSeconds >= 1
        ? intervalSeconds
        : 60;
    this.intervalMs = seconds * 1000;
  }

  start(): void {
    if (this.timer !== null) return;
    this.stopped = false;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      await pollSiteNotifications(this.deps);
    } finally {
      this.running = false;
    }
  }
}

/**
 * 🤖 Discord通知Embedの素材
 * title と fields だけを持ち、Embed の組み立てと送信先決定は呼び出し側が行う。
 * fields の値は1024コードポイント以内に整形済みとする。
 */
export interface SiteNotifyMessage {
  title: string;
  fields: Array<{name: string; value: string}>;
}

function fieldValue(value: string): string {
  const trimmed = value.trim();
  return trimmed === '' ? '（なし）' : truncateWithEllipsis(trimmed, 1024);
}

/**
 * 📨 サイト通知のEmbed素材への整形
 * 参加申請とお問い合わせでタイトルと項目名を切り替え、番号・送信者・概要・
 * 受付日時の順に並べる。空の項目は「（なし）」とし、
 * 長い値は1024コードポイントで切り詰める。
 */
export function formatSiteNotification(
  kind: SiteNotifyKind,
  item: SiteNotificationItem,
): SiteNotifyMessage {
  if (kind === 'application') {
    return {
      title: '📮 新しい参加申請が届きました',
      fields: [
        {name: '申請番号', value: fieldValue(item.number)},
        {name: '申請者', value: fieldValue(item.displayName)},
        {name: '概要', value: fieldValue(item.summary)},
        {name: '受付日時', value: fieldValue(item.createdAt)},
      ],
    };
  }
  return {
    title: '📩 新しいお問い合わせが届きました',
    fields: [
      {name: '問い合わせ番号', value: fieldValue(item.number)},
      {name: '送信者', value: fieldValue(item.displayName)},
      {name: '概要', value: fieldValue(item.summary)},
      {name: '受付日時', value: fieldValue(item.createdAt)},
    ],
  };
}

/**
 * 📨 月結が通知すべきサイト通知の判定
 * 参加申請は常に対象。お問い合わせは Discord ID が無いものだけを対象とし、
 * ID があるものは星燈のチケット開設が通知を兼ねるため月結では送らない。
 * discordId 未掲載の旧応答は、取りこぼし防止のため通知対象に倒す。
 */
export function shouldNotifySiteItem(
  kind: SiteNotifyKind,
  item: SiteNotificationItem,
): boolean {
  if (kind === 'application') return true;
  return item.discordId === null || item.discordId === undefined;
}

/**
 * 📩 サイトお問い合わせ1件の詳細
 * 星燈のチケット取り込み用で、本文と Discord ID、書き戻し済みチケット
 * チャンネルIDを含む。discordId が null の問い合わせは取り込み対象外。
 */
export interface SiteContactItem {
  id: number;

  number: string;
  discordId: string | null;
  displayName: string;
  category: string;
  subject: string;
  body: string;
  wantsReply: boolean;
  createdAt: string;
  ticketChannelId: string | null;
}

/**
 * 📩 サイトお問い合わせ取得結果の1ページ
 * items は after より新しい問い合わせ、latestId は現在の最大IDで、
 * 初回初期化と巻き戻り検出に使う。
 */
export interface SiteContactsPage {
  items: SiteContactItem[];
  latestId: number;
}

function integrationUrl(baseUrl: string, path: string): URL {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error('サイト連携APIのベースURLが不正です');
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    throw new Error('サイト連携APIのベースURLが不正です');
  }
  return new URL(`${base.pathname.replace(/\/+$/, '')}${path}`, base.origin);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/**
 * 🌐 サイトお問い合わせ詳細ページの取得
 * /api/integration/contacts へ after を付けて Bearer 認証で取得し、
 * リダイレクトは追わない。応答は15秒で打ち切り、1MiB を超える本文と
 * 項目の型が崩れた応答は例外にする。
 */
export async function fetchSiteContactsPage(
  baseUrl: string,
  secret: string,
  after: number,
  fetchFn: typeof fetch = fetch,
): Promise<SiteContactsPage> {
  const afterId = isValidId(after) ? after : 0;
  const url = integrationUrl(baseUrl, '/api/integration/contacts');
  url.searchParams.set('after', String(afterId));
  const res = await fetchFn(url.toString(), {
    headers: {authorization: `Bearer ${secret}`},
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'error',
  });
  if (!res.ok) {
    throw new Error(
      `サイト連携APIがエラー（HTTP ${res.status}、contacts）を返しました`,
    );
  }
  let data: Partial<SiteContactsPage>;
  try {
    data = JSON.parse(await readBodyCapped(res)) as Partial<SiteContactsPage>;
  } catch (error) {
    if (error instanceof Error && error.message.includes('大きすぎます')) {
      throw error;
    }
    throw new Error('サイト連携APIの応答形式が不正です（contacts）');
  }
  if (!Array.isArray(data.items) || !isValidId(data.latestId)) {
    throw new Error('サイト連携APIの応答形式が不正です（contacts）');
  }
  const items = data.items.slice(0, MAX_ITEMS_PER_PAGE);
  for (const item of items) {
    if (
      !isValidId(item?.id) ||
      item.id === 0 ||
      typeof item?.number !== 'string' ||
      !isNullableString(item?.discordId) ||
      typeof item?.displayName !== 'string' ||
      typeof item?.category !== 'string' ||
      typeof item?.subject !== 'string' ||
      typeof item?.body !== 'string' ||
      typeof item?.wantsReply !== 'boolean' ||
      typeof item?.createdAt !== 'string' ||
      !isNullableString(item?.ticketChannelId)
    ) {
      throw new Error('サイト連携APIの問い合わせ項目の形式が不正です');
    }
  }
  return {items, latestId: data.latestId};
}

/**
 * 🌐 チケットチャンネルIDのサイトへの書き戻し
 * /api/integration/contacts/<id>/ticket へ Bearer 認証で POST する。
 * 既に別のチャンネルが記録済みの 409 は、二重作成防止が効いた状態として
 * 成功扱いにする。それ以外の失敗は例外にする。
 */
export async function postSiteContactTicket(
  baseUrl: string,
  secret: string,
  contactId: number,
  channelId: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const url = integrationUrl(
    baseUrl,
    `/api/integration/contacts/${contactId}/ticket`,
  );
  const res = await fetchFn(url.toString(), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${secret}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({channelId}),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'error',
  });
  if (res.ok || res.status === 409) return;
  throw new Error(`チケット書き戻しがエラー（HTTP ${res.status}）を返しました`);
}
