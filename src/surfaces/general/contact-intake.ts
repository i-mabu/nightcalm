import {logger} from '../../platform/logger.js';
import {truncateWithEllipsis} from '../../platform/text.js';
import type {SiteContactItem, SiteContactsPage} from '../notify/site-notify.js';
import {chunkTranscript} from './tickets.js';

/**
 * 📩 問い合わせ取り込みのカーソル種別
 * 月結の contact 通知カーソルとは別キーで進める。
 */
export const CONTACT_INTAKE_CURSOR_KIND = 'contact_ticket';

/**
 * 📩 取り込み失敗の再試行上限
 * 同じ問い合わせでこの回数連続失敗したら、運営へ知らせたうえで
 * その件を飛ばしてカーソルを進める。1件の設定不備で後続の
 * 問い合わせまで無限に詰まらせないための上限。
 */
export const CONTACT_INTAKE_MAX_ATTEMPTS = 10;

const MAX_IMPORT_PER_POLL = 100;

/**
 * 📩 問い合わせ取り込みの依存口
 * fetchPage はサイト連携APIの取得、openTicket は通常チケットの開設
 * （既存チケット再利用を含む）、postToTicket は内容投稿、
 * writeBack はチャンネルIDのサイトへの書き戻し、alert は再試行上限に
 * 達した件を運営へ知らせる任意の通知口。
 */
export interface ContactIntakeDeps {
  fetchPage: (after: number) => Promise<SiteContactsPage>;
  getCursor: () => number | null;
  setCursor: (lastId: number) => void;
  openTicket: (contact: SiteContactItem) => Promise<string>;
  postToTicket: (channelId: string, contact: SiteContactItem) => Promise<void>;
  writeBack: (contactId: number, channelId: string) => Promise<void>;
  alert?: (contact: SiteContactItem, error: unknown) => Promise<void>;
}

/**
 * 📩 取り込みポーリング1回の結果
 * imported はチケットへ取り込んだ件数、skipped は対象外・上限到達で
 * 飛ばした件数、initialized はカーソル初期化・巻き戻りで何も
 * 取り込まなかったこと、failed は再試行待ちで止めた件があることを表す。
 */
export interface ContactIntakeOutcome {
  imported: number;
  skipped: number;
  initialized: boolean;
  failed: boolean;
}

/**
 * 📩 チケットへ投稿する問い合わせ文面の組み立て
 * 先頭に受付番号・呼び名・分類・件名・返信希望と本人メンションを置き、
 * 本文は1900文字ごとに分けて続ける。ヘッダー各項目は上限で切り詰め、
 * メンションは投稿側で本人だけを許可する前提で、ここでは文面だけを作る。
 */
export function formatContactTicketMessages(
  contact: SiteContactItem,
): string[] {
  const header = [
    `📩 サイトのお問い合わせを受け付けました（受付番号 ${contact.number}）`,
    contact.discordId
      ? `<@${contact.discordId}> さん`
      : truncateWithEllipsis(contact.displayName, 100),
    `呼び名：${truncateWithEllipsis(contact.displayName, 100)}`,
    `分類：${truncateWithEllipsis(contact.category, 100)}`,
    `件名：${truncateWithEllipsis(contact.subject, 200)}`,
    `返信希望：${contact.wantsReply ? '希望する' : '希望しない'}`,
    `受付日時：${truncateWithEllipsis(contact.createdAt, 64)}`,
    '本文は次のメッセージに続きます。運営がこのチケットで対応します。',
  ].join('\n');
  const body = contact.body.trim();
  const chunks =
    body === '' ? ['（本文はありませんでした。）'] : chunkTranscript(body);
  return [header, ...chunks];
}

/**
 * 📩 サイトお問い合わせのチケット取り込み1回分
 * カーソル未初期化・巻き戻りでは基準だけ合わせて過去分を取り込まない。
 * Discord ID が無い件と書き戻し済みの件は飛ばしてカーソルを進める。
 * 開設・投稿・書き戻しの失敗はその件で止めて次回再試行し、
 * CONTACT_INTAKE_MAX_ATTEMPTS 回連続で失敗した件は alert で運営へ
 * 知らせたうえで飛ばす。attempts は呼び出し側が保持する失敗回数表。
 */
export async function pollContactIntake(
  deps: ContactIntakeDeps,
  attempts: Map<number, number>,
): Promise<ContactIntakeOutcome> {
  const cursor = deps.getCursor();
  const page = await deps.fetchPage(cursor ?? 0);
  if (cursor === null) {
    deps.setCursor(page.latestId);
    logger.info('contact_intake_cursor_initialized', {
      latest_id: page.latestId,
    });
    return {imported: 0, skipped: 0, initialized: true, failed: false};
  }
  if (page.latestId < cursor) {
    deps.setCursor(page.latestId);
    logger.warn('contact_intake_cursor_rewound', {
      cursor,
      latest_id: page.latestId,
    });
    return {imported: 0, skipped: 0, initialized: true, failed: false};
  }
  const seen = new Set<number>();
  const pending = [...page.items]
    .filter(
      item =>
        item.id > cursor && !seen.has(item.id) && (seen.add(item.id), true),
    )
    .sort((a, b) => a.id - b.id)
    .slice(0, MAX_IMPORT_PER_POLL);
  let imported = 0;
  let skipped = 0;
  for (const contact of pending) {
    if (!contact.discordId || contact.ticketChannelId) {
      deps.setCursor(contact.id);
      attempts.delete(contact.id);
      skipped += 1;
      continue;
    }
    try {
      const channelId = await deps.openTicket(contact);
      await deps.postToTicket(channelId, contact);
      await deps.writeBack(contact.id, channelId);
      deps.setCursor(contact.id);
      attempts.delete(contact.id);
      imported += 1;
      logger.info('contact_intake_imported', {
        contact_id: contact.id,
        number: contact.number,
        channel_id: channelId,
      });
    } catch (error) {
      const count = (attempts.get(contact.id) ?? 0) + 1;
      attempts.set(contact.id, count);
      const fields = {
        contact_id: contact.id,
        number: contact.number,
        attempts: count,
        error,
      };
      if (count >= CONTACT_INTAKE_MAX_ATTEMPTS) {
        logger.error('contact_intake_gave_up', fields);
        attempts.delete(contact.id);
        deps.setCursor(contact.id);
        skipped += 1;
        if (deps.alert) {
          await deps.alert(contact, error).catch(alertError => {
            logger.error('contact_intake_alert_failed', {
              contact_id: contact.id,
              error: alertError,
            });
          });
        }
        continue;
      }
      if (count === 1) logger.warn('contact_intake_failed', fields);
      else logger.debug('contact_intake_failed', fields);
      return {imported, skipped, initialized: false, failed: true};
    }
  }
  return {imported, skipped, initialized: false, failed: false};
}

/**
 * 🕐 問い合わせ取り込みの定期実行タイマー
 * start は即時1回実行してから間隔実行へ移り、二重開始は無視する。
 * 取得自体の失敗は連続回数つきで記録し、例外は外へ投げない。
 * タイマーは unref してプロセス終了を妨げない。
 */
export class ContactIntakePoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private consecutiveFailures = 0;
  private readonly attempts = new Map<number, number>();
  private readonly intervalMs: number;

  constructor(
    private readonly deps: ContactIntakeDeps,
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
      await pollContactIntake(this.deps, this.attempts);
      if (this.consecutiveFailures > 0) {
        logger.info('contact_intake_poll_recovered', {
          consecutive_failures: this.consecutiveFailures,
        });
        this.consecutiveFailures = 0;
      }
    } catch (error) {
      this.consecutiveFailures += 1;
      const fields = {
        consecutive_failures: this.consecutiveFailures,
        error,
      };
      if (this.consecutiveFailures === 1) {
        logger.warn('contact_intake_poll_failed', fields);
      } else {
        logger.debug('contact_intake_poll_failed', fields);
      }
    } finally {
      this.running = false;
    }
  }
}
