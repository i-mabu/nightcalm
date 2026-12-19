/**
 * ------------------
 * ログレベルの4段階
 * ------------------
 * debug / info / warn / error のいずれかで、重大度はこの順に上がる。
 * 下限レベル未満のログは出力前に捨てられ、文字列化もされない。
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * ------------------
 * ログレベル名の一覧
 * ------------------
 * 重大度の昇順に並べた凍結済み配列で、環境変数値の妥当性判定にも使う。
 */
export const LOG_LEVELS: readonly LogLevel[] = Object.freeze([
  'debug',
  'info',
  'warn',
  'error',
] as const);

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * ------------------
 * ログレベル文字列の解釈
 * ------------------
 * 前後の空白を除き小文字化したうえで LOG_LEVELS と照合する。
 * 一致しなければ例外ではなく null を返し、呼び出し側が既定値かエラーかを決める。
 */
export function parseLogLevel(value: string): LogLevel | null {
  const normalized = value.trim().toLowerCase();
  return (LOG_LEVELS as readonly string[]).includes(normalized)
    ? (normalized as LogLevel)
    : null;
}

let minLevel: LogLevel = 'info';

/**
 * ------------------
 * 出力下限レベルの変更
 * ------------------
 * モジュール全体で共有する下限を差し替え、以降の全ロガーに即時反映する。
 * 既に出力済みの行には影響しない。
 */
export function setLogLevel(level: LogLevel): void {
  minLevel = level;
}

/**
 * ------------------
 * 現在の出力下限レベル
 * ------------------
 * setLogLevel で最後に設定された値を返し、未設定時の初期値は info である。
 */
export function getLogLevel(): LogLevel {
  return minLevel;
}

const SECRET_KEY_PATTERN =
  /token|secret|authorization|password|passwd|api[_-]?key|access[_-]?key|signing[_-]?key|cookie|credential|private[_-]?key|webhook|message_body|(^|_)auth($|_)|(^|_)bearer($|_)|(^|_)session($|_(id|token|key)$)|(^|_)dsn($|_)|connection[_-]?string|(^|_)content($|_(text|body)$)/i;

const SECRET_VALUE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /https?:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\S+/gi,
    '[REDACTED_WEBHOOK_URL]',
  ],

  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:)[^\s/@]+@/gi, '$1[REDACTED]@'],

  [/\b(Bearer|Bot|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [REDACTED]'],

  [
    /([?&](?:token|secret|api[_-]?key|access[_-]?key|password|authorization)=)[^&\s"']+/gi,
    '$1[REDACTED]',
  ],
  [
    /((?:token|secret|password|passwd|api[_-]?key|access[_-]?key|authorization(?!\s*[:=]\s*["']?(?:Bearer|Bot|Basic)\b))["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{4,}/gi,
    '$1[REDACTED]',
  ],
  [
    /\b[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{16,}\b/g,
    '[REDACTED]',
  ],
];

/**
 * ------------------
 * 文字列中の秘匿情報の伏せ字化
 * ------------------
 * Webhook URL、URL 内パスワード、Bearer / Bot / Basic 認証、クエリやキー値形式の秘匿値、Discord トークン形状の文字列を置換する。
 * パターンに当たらない秘匿値は残るため、キー名による伏せ字と併用する前提の二重防御である。
 */
export function redactSecretsInText(text: string): string {
  let result = text;
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

function safeText(value: unknown): string {
  try {
    return typeof value === 'string' ? value : String(value);
  } catch {
    return '[Unserializable]';
  }
}

function serializeError(error: Error, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    out.name = safeText(error.name);
    out.message = redactSecretsInText(safeText(error.message));
    const stack = error.stack;
    if (typeof stack === 'string' && stack.length > 0) {
      out.stack = redactSecretsInText(stack);
    }
    const code = (error as {code?: unknown}).code;
    if (typeof code === 'string' || typeof code === 'number') out.code = code;
    if (error.cause !== undefined && depth < 3) {
      out.cause =
        error.cause instanceof Error
          ? serializeError(error.cause, depth + 1)
          : sanitize(error.cause, '', depth + 1, new WeakSet());
    }
  } catch {
    if (out.message === undefined) out.message = '[Unserializable error]';
    if (out.name === undefined) out.name = 'Error';
  }
  return out;
}

function safeEntries(
  value: object,
  depth: number,
  seen: WeakSet<object>,
): Record<string, unknown> {
  let keys: string[];
  try {
    keys = Object.keys(value);
  } catch {
    return {'[unserializable]': true};
  }
  const entries: [string, unknown][] = [];
  for (const entryKey of keys) {
    let entryValue: unknown;
    try {
      entryValue = (value as Record<string, unknown>)[entryKey];
    } catch {
      entries.push([entryKey, '[Getter threw]']);
      continue;
    }
    entries.push([entryKey, sanitize(entryValue, entryKey, depth + 1, seen)]);
  }
  return Object.fromEntries(entries);
}

function sanitize(
  value: unknown,
  key: string,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  try {
    return sanitizeInner(value, key, depth, seen);
  } catch {
    return '[Unserializable]';
  }
}

function sanitizeInner(
  value: unknown,
  key: string,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (SECRET_KEY_PATTERN.test(key)) return '[REDACTED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecretsInText(value);
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol')
    return String(value);
  if (value instanceof Error) return serializeError(value, depth);
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? '[Invalid Date]' : value.toISOString();
  }
  if (value instanceof URL) return redactSecretsInText(value.href);
  if (value instanceof RegExp) return String(value);
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return `[Binary ${value.byteLength} bytes]`;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    if (depth >= 6) return '[Truncated]';
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map(item => sanitize(item, key, depth + 1, seen));
      }
      if (value instanceof Map) {
        const entries: [string, unknown][] = [];
        for (const [mapKey, mapValue] of value) {
          const name = safeText(mapKey);
          entries.push([name, sanitize(mapValue, name, depth + 1, seen)]);
        }
        return Object.fromEntries(entries);
      }
      if (value instanceof Set) {
        return [...value].map(item => sanitize(item, key, depth + 1, seen));
      }
      return safeEntries(value, depth, seen);
    } finally {
      seen.delete(value);
    }
  }
  return String(value);
}

/**
 * ------------------
 * 構造化ログの付加フィールド
 * ------------------
 * イベント名に添える任意のキー値で、値は出力直前に秘匿キー判定と直列化を経る。
 * undefined の値は行から省かれ、timestamp / level / service / event と同名のキーは field_ 接頭辞へ逃がす。
 */
export interface LogFields {
  [key: string]: unknown;
}

/**
 * ------------------
 * レベル別ログ出力の窓口
 * ------------------
 * debug から error までの4メソッドと、固定コンテキストを引き継ぐ child を持つ。
 * どのメソッドも例外を投げず、出力失敗は呼び出し側へ伝播しない。
 */
export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  child(context: LogFields): Logger;
}

const RESERVED_KEYS: ReadonlySet<string> = new Set([
  'timestamp',
  'level',
  'service',
  'event',
]);

let logService = 'nightcalm';

/**
 * ------------------
 * ログの service 名の変更
 * ------------------
 * 全行に付く service フィールドを差し替える。空白だけの指定は無視して現状を保つ。
 */
export function setLogService(service: string): void {
  const trimmed = service.trim();
  if (trimmed.length > 0) logService = trimmed;
}

/**
 * ------------------
 * ログ行の出力先
 * ------------------
 * 整形済み JSON 1行とレベルを受け取る受け口で、テストでは差し替えて出力を捕捉する。
 * 既定の出力先は warn / error を標準エラー、それ以外を標準出力へ書く。
 */
export interface LogSink {
  write(line: string, level: LogLevel): void;
}

const DEFAULT_SINK: LogSink = {
  write(line, level) {
    const stream =
      level === 'warn' || level === 'error' ? process.stderr : process.stdout;
    stream.write(`${line}\n`);
  },
};

let sink: LogSink = DEFAULT_SINK;

/**
 * ------------------
 * ログ出力先の差し替え
 * ------------------
 * null を渡すと既定の標準出力・標準エラーへの出力へ戻る。
 * 差し替えはモジュール全体に効き、既存ロガーにも即時反映する。
 */
export function setLogSink(next: LogSink | null): void {
  sink = next ?? DEFAULT_SINK;
}

function write(
  level: LogLevel,
  event: string,
  context: LogFields,
  fields: LogFields,
): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return;
  try {
    const merged = new Map<string, unknown>();
    const escapedKeys = new Set<string>();
    for (const source of [context, fields]) {
      let keys: string[];
      try {
        keys = Object.keys(source);
      } catch {
        continue;
      }
      for (const key of keys) {
        let value: unknown;
        try {
          value = source[key];
        } catch {
          value = '[Getter threw]';
        }
        if (value === undefined) continue;
        let safeKey = RESERVED_KEYS.has(key) ? `field_${key}` : key;
        while (
          merged.has(safeKey) &&
          (safeKey !== key || escapedKeys.has(safeKey))
        ) {
          safeKey = `field_${safeKey}`;
        }
        if (safeKey !== key) escapedKeys.add(safeKey);
        merged.set(safeKey, sanitize(value, key, 0, new WeakSet()));
      }
    }
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      level: level.toUpperCase(),
      service: logService,
      event: redactSecretsInText(safeText(event)),
      ...Object.fromEntries(merged),
    });
    sink.write(line, level);
  } catch {
    // ------------------
    // ログ出力の失敗で本処理を止めないため、ここでは握りつぶす
    // ------------------
  }
}

/**
 * ------------------
 * 固定コンテキスト付きロガーの生成
 * ------------------
 * context を複製して保持し、各行へ自動で添える。child は親の文脈へ追加分を上書き合成する。
 * 生成時点の下限レベルや出力先は固定されず、出力のたびに現在値を見る。
 */
export function createLogger(context: LogFields = {}): Logger {
  const fixed: LogFields = {...context};
  return {
    debug: (event, fields = {}) => write('debug', event, fixed, fields),
    info: (event, fields = {}) => write('info', event, fixed, fields),
    warn: (event, fields = {}) => write('warn', event, fixed, fields),
    error: (event, fields = {}) => write('error', event, fixed, fields),
    child: extra => createLogger({...fixed, ...extra}),
  };
}

/**
 * ------------------
 * 既定ロガー
 * ------------------
 * 固定コンテキストを持たない共有インスタンスで、モジュール横断の通常ログはこれを使う。
 */
export const logger: Logger = createLogger();

/**
 * ------------------
 * コマンド実行ログの入力
 * ------------------
 * コマンド名を必須とし、経路・サーバー・チャンネル・メンバー・所要時間・結果は任意で添える。
 * error が null でも undefined でもなければ失敗扱いになり、outcome の指定より優先する。
 */
export interface CommandExecution {
  command: string;
  route?: string | undefined;
  subcommand?: string | undefined;
  guildId?: string | undefined;
  channelId?: string | undefined;
  userId?: string | undefined;
  interactionId?: string | undefined;
  botId?: string | undefined;
  durationMs?: number | undefined;
  outcome?: string | undefined;
  error?: unknown;
}

/**
 * ------------------
 * コマンド実行結果の記録
 * ------------------
 * route 未指定は slash、結果未指定かつ成功時は ok として command_executed イベントを1行出す。
 * 失敗時は error レベル、成功時は info レベルで出し、durationMs は有限値のときだけ丸めて載せる。
 */
export function logCommandExecution(execution: CommandExecution): void {
  const failed = execution.error !== undefined && execution.error !== null;
  const outcome = execution.outcome?.trim();
  const fields: LogFields = {
    command: execution.command,
    route: execution.route ?? 'slash',
    result: failed ? 'error' : outcome ? outcome : 'ok',
  };
  if (execution.subcommand) fields.subcommand = execution.subcommand;
  if (execution.guildId) fields.guild_id = execution.guildId;
  if (execution.channelId) fields.channel_id = execution.channelId;
  if (execution.userId) fields.user_id = execution.userId;
  if (execution.interactionId) fields.interaction_id = execution.interactionId;
  if (execution.botId) fields.bot_id = execution.botId;
  if (
    execution.durationMs !== undefined &&
    Number.isFinite(execution.durationMs)
  ) {
    fields.duration_ms = Math.max(0, Math.round(execution.durationMs));
  }
  if (failed) fields.error = execution.error;
  if (failed) logger.error('command_executed', fields);
  else logger.info('command_executed', fields);
}
