import {parseLogLevel} from './logger.js';
import type {LogLevel} from './logger.js';

/**
 * 📝 ログレベルの再公開
 * logger.ts で定義する LogLevel を、設定読み込み側からも参照できるよう config 経由で公開する。
 * 値の集合そのものは logger 側が持ち、ここでは型だけを中継する。
 */
export type {LogLevel};

/**
 * 🤖 Bot 識別子の集合
 * 起動対象にできる5体（general / backstage / tsuyu / read_aloud_a / read_aloud_b）の識別子。
 * 環境変数名の接尾辞や DB の bot_id とは別物で、プロセス内の振り分けにだけ使う。
 */
export type BotId =
  'general' | 'backstage' | 'tsuyu' | 'read_aloud_a' | 'read_aloud_b';

/**
 * 🤖 全 Bot 識別子の一覧
 * BotId の全値を定義順に並べた凍結済み配列で、all 指定時の起動順序もこの並びに従う。
 * 呼び出し側が書き換えられないよう Object.freeze 済みで、複製が要る場合はスプレッドで作る。
 */
export const BOT_IDS: readonly BotId[] = Object.freeze([
  'general',
  'backstage',
  'tsuyu',
  'read_aloud_a',
  'read_aloud_b',
] as const);

/**
 * ⚙️ Bot 1体分の設定
 * 表示名・プレゼンス文言・トークンと、そのトークンを読んだ環境変数名の組。
 * token が null の Bot は未設定であり、起動可否の判定は missingTokenBots に委ねる。
 * tokenEnvName は不足時の案内用で、値そのものは含まない。
 */
export interface BotConfig {
  id: BotId;

  displayName: string;

  watching: string;

  token: string | null;

  tokenEnvName: string;
}

/**
 * ⚙️ プロセス全体の設定
 * 5体の Bot 設定に加え、DB パス、音声・LLM・サイト連携の接続先、許可サーバー一覧、ログレベルを束ねる。
 * null 許容の項目は未設定を意味し、対応機能は無効化される前提で読む。
 * allowedGuildIds が空配列なら環境変数での許可指定が無い状態で、DB 側の許可リストだけが効く。
 */
export interface Config {
  bots: Record<BotId, BotConfig>;

  dbPath: string;

  voicevoxBaseUrl: string;

  audioCacheDir: string;

  audioCacheMaxMb: number;

  audioCacheTtlHours: number;

  llamaBaseUrl: string;

  alertWebhookUrl: string | null;

  siteApiBaseUrl: string | null;

  siteApiSecret: string | null;

  siteHeartbeatSecret: string | null;

  siteNotifyChannelId: string | null;

  sitePollSeconds: number;

  sttBaseUrl: string | null;

  sttLanguage: string;

  ownerUserId: string | null;

  allowedGuildIds: string[];

  opsWebhookUrl: string | null;

  logLevel: LogLevel;
}

const SNOWFLAKE_PATTERN = /^[0-9]{17,20}$/;

interface EnvValue {
  value: string;

  name: string;
}

function lookup(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
): EnvValue | null {
  for (const name of names) {
    const raw = env[name]?.trim();
    if (raw) return {value: raw, name};
  }
  return null;
}

function prefixed(env: NodeJS.ProcessEnv, suffix: string): EnvValue | null {
  return lookup(env, [`NIGHTCALM_${suffix}`]);
}

function pathWithDefault(
  env: NodeJS.ProcessEnv,
  suffix: string,
  fallback: string,
): string {
  const found = prefixed(env, suffix);
  if (found === null) return fallback;
  // 📌 制御文字そのものを検出・除去する正規表現のため無効化する
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(found.value)) {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。制御文字を含まないパスで指定してください`,
    );
  }
  return found.value;
}

function positiveInt(
  env: NodeJS.ProcessEnv,
  suffix: string,
  fallback: number,
  max: number,
): number {
  const found = prefixed(env, suffix);
  if (found === null) return fallback;

  const n = /^[0-9]+$/.test(found.value) ? Number(found.value) : Number.NaN;
  if (!Number.isInteger(n) || n <= 0 || n > max) {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。1〜${max}の整数で指定してください（現在値：${found.value}）`,
    );
  }
  return n;
}

function normalizeUrl(
  found: EnvValue,
  options: {allowQuery?: boolean; requireSecure?: boolean} = {},
): string {
  let url: URL;
  try {
    url = new URL(found.value);
  } catch {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。URLで指定してください（値は秘匿情報の可能性があるため表示しません）`,
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。http://またはhttps://で始まるURLで指定してください（値は表示しません）`,
    );
  }
  const isLocalHost =
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]';
  if (options.requireSecure && url.protocol !== 'https:' && !isLocalHost) {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。秘密情報を送るため、ローカル以外ではhttps://で始まるURLで指定してください（値は表示しません）`,
    );
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。ユーザー情報（user:password@）を含めないでください（値は表示しません）`,
    );
  }
  if (url.hash !== '') {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。フラグメント（#以降）を含めないでください（値は表示しません）`,
    );
  }
  if (!options.allowQuery && url.search !== '') {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。クエリ文字列を含まないベースURLで指定してください（値は表示しません）`,
    );
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url.href.replace(/\/$/, '');
}

function urlWithDefault(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: string,
): string {
  const found = lookup(env, [name]);
  return found === null ? fallback : normalizeUrl(found);
}

function optionalUrl(
  env: NodeJS.ProcessEnv,
  suffix: string,
  options: {allowQuery?: boolean; requireSecure?: boolean} = {},
): string | null {
  const found = prefixed(env, suffix);
  return found === null ? null : normalizeUrl(found, options);
}

function optionalSnowflake(
  env: NodeJS.ProcessEnv,
  suffix: string,
): string | null {
  const found = prefixed(env, suffix);
  if (found === null) return null;
  if (!SNOWFLAKE_PATTERN.test(found.value)) {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。DiscordのID（17〜20桁の数字）で指定してください（現在値：${found.value}）`,
    );
  }
  return found.value;
}

function snowflakeList(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
): string[] {
  const found = lookup(env, names);
  if (found === null) return [];
  const ids = found.value
    .split(',')
    .map(value => value.trim())
    .filter(value => value.length > 0);
  if (ids.length === 0) {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。DiscordのID（17〜20桁の数字）をカンマ区切りで1つ以上指定してください`,
    );
  }
  for (const id of ids) {
    if (!SNOWFLAKE_PATTERN.test(id)) {
      throw new Error(
        `環境変数 ${found.name} を読み込めませんでした。DiscordのID（17〜20桁の数字）をカンマ区切りで指定してください（不正な値：${id}）`,
      );
    }
  }
  return [...new Set(ids)];
}

function sttLanguageFromEnv(env: NodeJS.ProcessEnv): string {
  const found = prefixed(env, 'STT_LANGUAGE');
  if (found === null) return 'ja';
  if (!/^(?:auto|[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/.test(found.value)) {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。言語コード（例：ja / en / zh-CN / auto）で指定してください（現在値：${found.value}）`,
    );
  }
  return found.value;
}

function logLevelFromEnv(env: NodeJS.ProcessEnv): LogLevel {
  const found = prefixed(env, 'LOG_LEVEL');
  if (found === null) return 'info';
  const level = parseLogLevel(found.value);
  if (level === null) {
    throw new Error(
      `環境変数 ${found.name} を読み込めませんでした。debug / info / warn / errorのいずれかで指定してください（現在値：${found.value}）`,
    );
  }
  return level;
}

const BOT_DEFINITIONS: ReadonlyArray<{
  id: BotId;
  displayName: string;
  watching: string;
  tokenSuffix: string;
}> = [
  {
    id: 'general',
    displayName: '星燈',
    watching: 'サーバーを見守り中',
    tokenSuffix: 'GENERAL_TOKEN',
  },
  {
    id: 'backstage',
    displayName: '影縫',
    watching: '裏側で支え中',
    tokenSuffix: 'BACKSTAGE_TOKEN',
  },
  {
    id: 'tsuyu',
    displayName: '月結',
    watching: 'サイトの便りをお届け中',
    tokenSuffix: 'TSUYU_TOKEN',
  },
  {
    id: 'read_aloud_a',
    displayName: '言ノ葉',
    watching: '言葉を紡ぎ中',
    tokenSuffix: 'READ_ALOUD_A_TOKEN',
  },
  {
    id: 'read_aloud_b',
    displayName: '紡言',
    watching: '声をお届け中',
    tokenSuffix: 'READ_ALOUD_B_TOKEN',
  },
];

/**
 * ⚙️ 環境変数からの設定構築
 * NIGHTCALM_ 接頭辞の環境変数から Config を組み立てる。
 * URL・数値・Discord ID・言語コード・ログレベルの形式が不正なら、変数名を示して例外を投げ起動を止める。
 * 秘密情報を送るURL（Webhook・サイト連携）は、ローカル以外では https を必須とする。
 * 秘匿値を含む URL はエラーメッセージへ値を出さず、未設定の任意項目は null になる。
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const bots = {} as Record<BotId, BotConfig>;
  for (const def of BOT_DEFINITIONS) {
    bots[def.id] = {
      id: def.id,
      displayName: def.displayName,
      watching: def.watching,
      token: prefixed(env, def.tokenSuffix)?.value ?? null,
      tokenEnvName: `NIGHTCALM_${def.tokenSuffix}`,
    };
  }
  const siteApiBase = lookup(env, ['YANAGI_API_BASE_URL']);
  return {
    bots,
    dbPath: pathWithDefault(env, 'DB_PATH', 'data/nightcalm.sqlite3'),
    voicevoxBaseUrl: urlWithDefault(
      env,
      'VOICEVOX_BASE_URL',
      'http://127.0.0.1:50021',
    ),
    audioCacheDir: pathWithDefault(env, 'AUDIO_CACHE_DIR', 'data/audio-cache'),
    audioCacheMaxMb: positiveInt(env, 'AUDIO_CACHE_MAX_MB', 512, 1_048_576),
    audioCacheTtlHours: positiveInt(env, 'AUDIO_CACHE_TTL_HOURS', 24, 8_760),
    llamaBaseUrl: urlWithDefault(
      env,
      'LLAMA_BASE_URL',
      'http://127.0.0.1:8080',
    ),
    alertWebhookUrl: optionalUrl(env, 'ALERT_WEBHOOK_URL', {
      allowQuery: true,
      requireSecure: true,
    }),
    siteApiBaseUrl:
      siteApiBase === null
        ? null
        : normalizeUrl(siteApiBase, {requireSecure: true}),
    siteApiSecret: lookup(env, ['YANAGI_INTEGRATION_SECRET'])?.value ?? null,
    siteHeartbeatSecret:
      lookup(env, ['YANAGI_HEARTBEAT_SECRET'])?.value ?? null,
    siteNotifyChannelId: optionalSnowflake(env, 'TSUYU_NOTIFY_CHANNEL_ID'),
    sitePollSeconds: positiveInt(env, 'TSUYU_POLL_SECONDS', 60, 86_400),
    sttBaseUrl: optionalUrl(env, 'STT_BASE_URL'),
    sttLanguage: sttLanguageFromEnv(env),
    ownerUserId: optionalSnowflake(env, 'OWNER_USER_ID'),

    allowedGuildIds: snowflakeList(env, [
      'NIGHTCALM_ALLOWED_GUILD_IDS',
      'NIGHTCALM_TRUSTED_GUILD_IDS',
    ]),
    opsWebhookUrl: optionalUrl(env, 'OPS_WEBHOOK_URL', {
      allowQuery: true,
      requireSecure: true,
    }),
    logLevel: logLevelFromEnv(env),
  };
}

/**
 * 🤖 起動対象 Bot の選択
 * 引数が無い・空・all のいずれかなら全5体を返し、BotId 1つならその1体だけを返す。
 * 大文字小文字と前後の空白は吸収するが、2つ以上の指定や未知の名前は例外にする。
 */
export function selectBotIds(argv: readonly string[]): BotId[] {
  if (argv.length > 1) {
    throw new Error(
      `Botの指定を読み込めませんでした。指定は1つだけにしてください：${argv.join(' ')}（指定可能：${BOT_IDS.join(' / ')} / all）`,
    );
  }
  const arg = argv[0]?.trim().toLowerCase();
  if (arg === undefined || arg === '' || arg === 'all') return [...BOT_IDS];
  if ((BOT_IDS as readonly string[]).includes(arg)) return [arg as BotId];
  throw new Error(
    `不明なBot指定のため起動できませんでした：${argv[0]}（指定可能：${BOT_IDS.join(' / ')} / all）`,
  );
}

/**
 * 🔐 トークン未設定 Bot の抽出
 * 指定された Bot のうち token が null のものだけを、重複を除いて元の指定順に返す。
 * 全て設定済みなら空配列で、例外は投げない。
 */
export function missingTokenBots(
  config: Config,
  ids: readonly BotId[],
): BotConfig[] {
  return [...new Set(ids)]
    .map(id => config.bots[id])
    .filter(bot => bot.token === null);
}

/**
 * 🔐 トークン重複グループの検出
 * 同じトークンを共有する Bot が2体以上いる組み合わせだけを列挙する。
 * token が null の Bot は比較対象から外し、重複が無ければ空配列を返す。
 */
export function duplicateTokenBotGroups(
  config: Config,
  ids: readonly BotId[],
): Array<BotId[]> {
  const byToken = new Map<string, BotId[]>();
  for (const id of new Set(ids)) {
    const token = config.bots[id].token;
    if (token === null) continue;
    const group = byToken.get(token) ?? [];
    group.push(id);
    byToken.set(token, group);
  }
  return [...byToken.values()].filter(group => group.length > 1);
}
