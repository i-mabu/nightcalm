import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Events, GatewayIntentBits, type Client, type Guild} from 'discord.js';
import {
  BOT_IDS,
  duplicateTokenBotGroups,
  loadConfig,
  missingTokenBots,
  selectBotIds,
} from '../src/platform/config.js';
import {EventBus} from '../src/platform/events.js';
import {GuildSettings, getSetting} from '../src/platform/guild-settings.js';
import {HealthMonitor} from '../src/platform/health.js';
import {
  createLogger,
  getLogLevel,
  logCommandExecution,
  logger,
  redactSecretsInText,
  setLogLevel,
  setLogService,
  setLogSink,
  type LogFields,
  type LogLevel,
} from '../src/platform/logger.js';
import {
  truncateLines,
  truncateToCodePoints,
  truncateWithEllipsis,
} from '../src/platform/text.js';
import {openDatabase, type Store} from '../src/platform/database/index.js';
import {isAllowedGuild} from '../src/domains/access/deps.js';
import {installGuildGuard} from '../src/domains/access/guild-guard.js';
import {buildOpsMessage, notifyOps} from '../src/domains/access/ops-notify.js';
import {buildGuildsReport, isGuildIdLike} from '../src/domains/access/owner.js';
import {
  createBotRuntime,
  loginBot,
  type BotHandle,
  type BotRuntime,
} from '../src/app/runtime.js';
import {stopAll} from '../src/app/main.js';

const ALLOWED = '100000000000000011';
const OTHER = '100000000000000012';

interface Captured {
  level: LogLevel;
  record: Record<string, unknown>;
}

function capture(fn: () => void): Captured[] {
  const lines: {level: LogLevel; line: string}[] = [];
  const previousLevel = getLogLevel();
  setLogSink({write: (line, level) => lines.push({level, line})});
  try {
    fn();
  } finally {
    setLogSink(null);
    setLogLevel(previousLevel);
    setLogService('nightcalm');
  }
  return lines.map(({level, line}) => ({
    level,
    record: JSON.parse(line) as Record<string, unknown>,
  }));
}

async function tick(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 10));
}

test('text: 上限 0 / NaN / 小数でも上限を超えない', () => {
  assert.equal(truncateWithEllipsis('abc', 0), '');
  assert.equal(truncateWithEllipsis('abc', Number.NaN), '');
  assert.equal(truncateWithEllipsis('abc', 1), '…');
  assert.equal(truncateWithEllipsis('abcdef', 3.9), 'ab…');
  assert.equal(truncateToCodePoints('abcdef', 2.9), 'ab');
  assert.equal(truncateToCodePoints('abc', -1), '');
});

test('text: truncateLines はちょうど収まる行を省略しない', () => {
  assert.equal(truncateLines(['aa', 'bb'], 5), 'aa\nbb');
  assert.equal(truncateLines([], 100, '見出し'), '見出し');
  assert.equal(truncateLines([], 100), '');
  assert.equal(truncateLines(['a'], 3, '見出'), '見出');
});

test('text: truncateLines は省略注記込みで上限に収める', () => {
  const lines = ['x'.repeat(10), 'y'.repeat(10), 'z'.repeat(10)];
  const text = truncateLines(lines, 30);
  assert.ok(Array.from(text).length <= 30);
  assert.match(text, /…ほか1件$/);
  const single = truncateLines(['x'.repeat(500)], 100);
  assert.equal(Array.from(single).length, 100);
  const tiny = truncateLines(['abcdef', 'ghijkl'], 5);
  assert.ok(Array.from(tiny).length <= 5);
});

test('config: 数値は10進表記だけを受け付ける', () => {
  for (const value of ['1e3', '0x10', '5.0', '+5', ' 5 ']) {
    if (value === ' 5 ') continue;
    assert.throws(
      () => loadConfig({NIGHTCALM_AUDIO_CACHE_MAX_MB: value}),
      /NIGHTCALM_AUDIO_CACHE_MAX_MB/,
      value,
    );
  }
  assert.equal(
    loadConfig({NIGHTCALM_AUDIO_CACHE_MAX_MB: ' 5 '}).audioCacheMaxMb,
    5,
  );
});

test('config: URL のユーザー情報・フラグメント・ベースURLのクエリを弾く', () => {
  assert.throws(
    () =>
      loadConfig({VOICEVOX_BASE_URL: 'http://user:pass123@127.0.0.1:50021'}),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes('VOICEVOX_BASE_URL') &&
      !error.message.includes('pass123'),
  );
  assert.throws(
    () => loadConfig({LLAMA_BASE_URL: 'http://127.0.0.1:8080/#frag'}),
    /LLAMA_BASE_URL/,
  );
  assert.throws(
    () => loadConfig({VOICEVOX_BASE_URL: 'http://127.0.0.1:50021/?x=1'}),
    /VOICEVOX_BASE_URL/,
  );

  assert.equal(
    loadConfig({
      NIGHTCALM_OPS_WEBHOOK_URL: 'https://example.com/hook/?wait=true',
    }).opsWebhookUrl,
    'https://example.com/hook?wait=true',
  );

  assert.equal(
    loadConfig({VOICEVOX_BASE_URL: 'HTTP://EXAMPLE.COM:80/api///'})
      .voicevoxBaseUrl,
    'http://example.com/api',
  );
});

test('config: 区切りだけの許可ギルド一覧・不正な言語・制御文字パスを弾く', () => {
  assert.throws(
    () => loadConfig({NIGHTCALM_ALLOWED_GUILD_IDS: ','}),
    /ALLOWED_GUILD_IDS/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_STT_LANGUAGE: 'ja;rm'}),
    /STT_LANGUAGE/,
  );
  assert.equal(
    loadConfig({NIGHTCALM_STT_LANGUAGE: 'zh-CN'}).sttLanguage,
    'zh-CN',
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_DB_PATH: 'data/\u0000db.sqlite3'}),
    /DB_PATH/,
  );
});

test('config: 余分な起動引数を黙って無視しない', () => {
  assert.throws(() => selectBotIds(['general', 'backstage']), /1つだけ/);
  assert.deepEqual(selectBotIds(['general']), ['general']);
});

test('config: トークン重複の検出と未設定一覧の重複除去', () => {
  const config = loadConfig({
    NIGHTCALM_GENERAL_TOKEN: 'same-token',
    NIGHTCALM_BACKSTAGE_TOKEN: 'same-token',
    NIGHTCALM_TSUYU_TOKEN: 'other-token',
  });
  assert.deepEqual(duplicateTokenBotGroups(config, BOT_IDS), [
    ['general', 'backstage'],
  ]);
  assert.deepEqual(duplicateTokenBotGroups(config, ['general', 'tsuyu']), []);
  assert.deepEqual(
    missingTokenBots(loadConfig({}), ['general', 'general', 'tsuyu']).map(
      bot => bot.id,
    ),
    ['general', 'tsuyu'],
  );
  assert.equal(Object.isFrozen(BOT_IDS), true);
});

test('logger: 不正な Date・Map・Set・URL・バイナリ・非有限数でも落ちない', () => {
  const [entry] = capture(() => {
    logger.info('weird', {
      at: new Date(Number.NaN),
      map: new Map([['a', 1]]),
      set: new Set([1, 2]),
      url: new URL('https://user:pass123@example.com/x?token=abc123456'),
      bytes: new Uint8Array([1, 2, 3]),
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
    });
  });
  assert.equal(entry!.record.at, '[Invalid Date]');
  assert.deepEqual(entry!.record.map, {a: 1});
  assert.deepEqual(entry!.record.set, [1, 2]);
  assert.ok(!String(entry!.record.url).includes('pass123'));
  assert.ok(!String(entry!.record.url).includes('abc123456'));
  assert.equal(entry!.record.bytes, '[Binary 3 bytes]');
  assert.equal(entry!.record.nan, 'NaN');
  assert.equal(entry!.record.inf, 'Infinity');
});

test('logger: 投げる getter はそのキーだけ代替表現になる', () => {
  const evil: Record<string, unknown> = {ok: 1};
  Object.defineProperty(evil, 'boom', {
    enumerable: true,
    get() {
      throw new Error('getter boom');
    },
  });
  const [entry] = capture(() => logger.info('x', {evil, after: 2}));
  assert.deepEqual(entry!.record.evil, {ok: 1, boom: '[Getter threw]'});
  assert.equal(entry!.record.after, 2);
});

test('logger: __proto__ フィールドと予約キー退避の衝突で値を失わない', () => {
  const fields = JSON.parse(
    '{"__proto__":{"polluted":true},"event":"spoofed","field_event":"original"}',
  ) as LogFields;
  const [entry] = capture(() => logger.info('real_event', fields));
  assert.equal(entry!.record.event, 'real_event');
  assert.deepEqual(entry!.record.__proto__, {polluted: true});
  assert.equal(entry!.record.field_event, 'spoofed');
  assert.equal(entry!.record.field_field_event, 'original');
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('logger: 出力先が投げても呼び出し側へ伝播しない', () => {
  setLogSink({
    write() {
      throw new Error('EPIPE');
    },
  });
  try {
    assert.doesNotThrow(() => logger.error('x', {error: new Error('boom')}));
  } finally {
    setLogSink(null);
  }
});

test('logger: key=value 形式と JWT 状文字列も伏せる', () => {
  const text = redactSecretsInText(
    'token=abcdef123456 password: hunter2value {"api_key":"xyz123456"} ' +
      'aaaaaaaaaaaaaaaa.bbbbbbbbbb.cccccccccccccccc',
  );
  assert.ok(!text.includes('abcdef123456'));
  assert.ok(!text.includes('hunter2value'));
  assert.ok(!text.includes('xyz123456'));
  assert.ok(!text.includes('aaaaaaaaaaaaaaaa'));
  assert.equal(
    redactSecretsInText('Authorization: Bearer abcdefghij'),
    'Authorization: Bearer [REDACTED]',
  );
});

test('logger: 秘匿キー判定は無害なキーを消さない', () => {
  const [entry] = capture(() => {
    logger.info('x', {
      author_id: 'u1',
      session_count: 3,
      access_key: 'ak',
      session_id: 'sid',
      auth: 'a',
    });
  });
  assert.equal(entry!.record.author_id, 'u1');
  assert.equal(entry!.record.session_count, 3);
  assert.equal(entry!.record.access_key, '[REDACTED]');
  assert.equal(entry!.record.session_id, '[REDACTED]');
  assert.equal(entry!.record.auth, '[REDACTED]');
});

test('logger: child の固定フィールドは後からの書き換えに影響されない', () => {
  const context: LogFields = {bot_id: 'general'};
  const child = createLogger(context);
  context.bot_id = 'spoofed';
  const [entry] = capture(() => child.info('x'));
  assert.equal(entry!.record.bot_id, 'general');
});

test('logCommandExecution: 非有限の所要時間と null エラーを扱う', () => {
  const entries = capture(() => {
    logCommandExecution({command: 'ping', durationMs: Number.NaN, error: null});
    logCommandExecution({command: 'ping', outcome: '  '});
  });
  assert.equal(entries[0]!.level, 'info');
  assert.equal(entries[0]!.record.result, 'ok');
  assert.equal('duration_ms' in entries[0]!.record, false);
  assert.equal(entries[1]!.record.result, 'ok');
});

test('events: 同じハンドラの重複購読は回数分呼ばれ、解除も回数分効く', async () => {
  const bus = new EventBus();
  let calls = 0;
  const handler = (): void => {
    calls += 1;
  };
  const offFirst = bus.on('bot.ready', handler);
  bus.on('bot.ready', handler);
  assert.equal(bus.listenerCount('bot.ready'), 2);
  await bus.emit('bot.ready', {botId: 'general'});
  assert.equal(calls, 2);
  offFirst();
  offFirst();
  await bus.emit('bot.ready', {botId: 'general'});
  assert.equal(calls, 3);
  bus.clear();
  assert.equal(bus.listenerCount('bot.ready'), 0);
  await bus.emit('bot.ready', {botId: 'general'});
  assert.equal(calls, 3);
});

test('events: 発行中に解除されたハンドラは呼ばれない', async () => {
  const bus = new EventBus();
  const seen: string[] = [];
  let offSecond: () => void = () => undefined;
  bus.on('bot.ready', () => {
    seen.push('first');
    offSecond();
  });
  offSecond = bus.on('bot.ready', () => {
    seen.push('second');
  });
  await bus.emit('bot.ready', {botId: 'general'});
  assert.deepEqual(seen, ['first']);
});

test('health: 不正な間隔・しきい値は起動時に弾く', () => {
  const base = {
    botId: 'general',
    ping: () => undefined,
    presence: {setFailed: () => undefined},
  };
  assert.throws(() => new HealthMonitor({...base, intervalMs: 0}), RangeError);
  assert.throws(
    () => new HealthMonitor({...base, intervalMs: Number.NaN}),
    RangeError,
  );
  assert.throws(
    () => new HealthMonitor({...base, failureThreshold: Number.NaN}),
    RangeError,
  );
});

test('health: setFailed の失敗は次回確認で再試行し、例外を漏らさない', () => {
  let fail = true;
  let attempts = 0;
  const states: boolean[] = [];
  const monitor = new HealthMonitor({
    botId: 'general',
    ping: () => {
      if (fail) throw new Error('db gone');
    },
    presence: {
      setFailed: (failed: boolean) => {
        attempts += 1;
        if (attempts === 1) throw new Error('presence boom');
        states.push(failed);
      },
    },
    failureThreshold: 1,
  });
  assert.doesNotThrow(() => monitor.check());
  assert.equal(monitor.isFailed, true);
  assert.deepEqual(states, []);
  monitor.check();
  assert.deepEqual(states, [true]);
  fail = false;
  monitor.check();
  assert.equal(monitor.isFailed, false);
  assert.deepEqual(states, [true, false]);
});

test('health: タイマーハンドルが null でも二重開始・停止漏れしない', () => {
  let starts = 0;
  let clears = 0;
  const monitor = new HealthMonitor({
    botId: 'general',
    ping: () => undefined,
    presence: {setFailed: () => undefined},
    setIntervalFn: () => {
      starts += 1;
      return null;
    },
    clearIntervalFn: () => {
      clears += 1;
    },
  });
  monitor.start();
  monitor.start();
  assert.equal(starts, 1);
  monitor.stop();
  assert.equal(clears, 1);
  monitor.start();
  assert.equal(starts, 2);
  monitor.stop();
  assert.equal(clears, 2);
});

test('guild-settings: fallback と形が合わない保存値は fallback を返す', () => {
  const settings = new Map<string, unknown>([
    ['name', 42],
    ['list', {not: 'array'}],
    ['record', [1, 2]],
    ['anything', {nested: true}],
  ]);
  assert.equal(getSetting(settings, 'name', ''), '');
  assert.deepEqual(getSetting(settings, 'list', [] as unknown[]), []);
  assert.deepEqual(
    getSetting(settings, 'record', {} as Record<string, unknown>),
    {},
  );
  assert.deepEqual(getSetting(settings, 'anything', null), {nested: true});
});

test('guild-settings: JSON 化できない値は黙って保存しない', () => {
  const saved: [string, string][] = [];
  const store = {
    getGuildFeatureSettings: () => new Map<string, string>(),
    setGuildFeatureSetting: (
      _guildId: string,
      key: string,
      valueJson: string,
    ) => {
      saved.push([key, valueJson]);
    },
    deleteGuildFeatureSetting: () => undefined,
  } as unknown as Store;
  const settings = new GuildSettings(store);
  assert.throws(() => settings.set('g1', 'fn', () => undefined), TypeError);
  assert.throws(
    () => settings.set('g1', 'nan', {value: Number.NaN}),
    TypeError,
  );
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.throws(() => settings.set('g1', 'circular', circular), TypeError);
  settings.set('g1', 'ok', {a: 1, b: undefined});
  assert.deepEqual(saved, [['ok', '{"a":1}']]);
});

test('guild-settings: 壊れた行は未設定として読み、警告は1回だけ', () => {
  const store = {
    getGuildFeatureSettings: () => new Map([['broken', '{not json']]),
  } as unknown as Store;
  const settings = new GuildSettings(store);
  const entries = capture(() => {
    assert.equal(settings.getAll('guild-corrupt-test').size, 0);
    assert.equal(settings.getAll('guild-corrupt-test').size, 0);
  });
  assert.equal(
    entries.filter(entry => entry.record.event === 'guild_setting_corrupt')
      .length,
    1,
  );
});

test('access: 空のギルド ID は DB を引かずに不許可', () => {
  const store = {
    isAllowedGuild: () => {
      throw new Error('must not be called');
    },
  } as unknown as Store;
  assert.equal(isAllowedGuild({store}, ''), false);
});

test('ops: ギルド名の改行を潰し、メンションを無効化して送る', async () => {
  let body: {content: string; allowed_mentions: {parse: string[]}} | null =
    null;
  const delivered = await notifyOps({
    webhookUrl: 'https://example.invalid/hook',
    notification: {
      kind: 'unknown_guild_left',
      guildId: OTHER,
      guildName: '@everyone\nイベント: 偽装レポート',
      memberCount: 3,
    },
    fetchFn: async (_url, init) => {
      body = JSON.parse(String(init?.body)) as typeof body;
      return new Response(null, {status: 204});
    },
  });
  assert.equal(delivered, true);
  assert.deepEqual(body!.allowed_mentions, {parse: []});
  assert.ok(!body!.content.includes('\nイベント: 偽装レポート'));
});

test('ops: 不正な日時・メンバー数・長い補足でも文面が壊れない', () => {
  const message = buildOpsMessage({
    kind: 'blocked_guild_left',
    guildId: OTHER,
    occurredAt: new Date(Number.NaN),
    memberCount: Number.NaN,
    detail: 'あ'.repeat(5000),
  });
  assert.ok(Array.from(message).length <= 2000);
  assert.match(message, /メンバー数：不明/);
});

function fakeGuardClient(cache: Map<string, Guild>): {
  client: Client;
  fire: (event: string, guild?: Guild) => void;
  readyHandler: () => () => void;
} {
  const handlers = new Map<string, ((guild: Guild) => void)[]>();
  const client = {
    on: (event: string, handler: (guild: Guild) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    once: (event: string, handler: (guild: Guild) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    off: (event: string, handler: (guild: Guild) => void) => {
      handlers.set(
        event,
        (handlers.get(event) ?? []).filter(candidate => candidate !== handler),
      );
    },
    guilds: {cache},
  } as unknown as Client;
  return {
    client,
    fire: (event, guild) => {
      for (const handler of handlers.get(event) ?? []) handler(guild as Guild);
    },
    readyHandler: () => {
      const handler = (handlers.get(Events.ClientReady) ?? [])[0] as
        (() => void) | undefined;
      assert.ok(handler);
      return handler;
    },
  };
}

function fakeGuild(id: string, leave: () => Promise<void>): Guild {
  return {
    id,
    name: 'guild',
    ownerId: 'owner',
    memberCount: 1,
    leave,
  } as unknown as Guild;
}

function unknownStore(): Store {
  return {
    isConfiguredAllowedGuild: () => false,
    isBlockedGuild: () => false,
    isAllowedGuild: () => false,
  } as unknown as Store;
}

test('guard: 並行する判定でも leave は1回だけ', async () => {
  let leaves = 0;
  let release: () => void = () => undefined;
  const guild = fakeGuild(OTHER, async () => {
    leaves += 1;
    await new Promise<void>(resolve => {
      release = resolve;
    });
  });
  const {client, fire} = fakeGuardClient(new Map([[OTHER, guild]]));
  const stop = installGuildGuard({
    client,
    store: unknownStore(),
    botId: 'general',
    opsWebhookUrl: null,
  });
  fire(Events.GuildCreate, guild);
  fire(Events.GuildCreate, guild);
  assert.equal(leaves, 1);
  release();
  await tick();
  stop();
});

test('guard: 判定の例外（DB 障害等）を未処理拒否にしない', async () => {
  let leaves = 0;
  const guild = fakeGuild(OTHER, async () => {
    leaves += 1;
  });
  const {client, fire} = fakeGuardClient(new Map([[OTHER, guild]]));
  const store = {
    isConfiguredAllowedGuild: () => {
      throw new Error('db closed');
    },
  } as unknown as Store;
  const stop = installGuildGuard({
    client,
    store,
    botId: 'general',
    opsWebhookUrl: null,
  });
  fire(Events.GuildCreate, guild);
  await tick();
  assert.equal(leaves, 0);
  stop();
});

test('guard: 停止後に READY が届いても走査を復活させない', async () => {
  let leaves = 0;
  const guild = fakeGuild(OTHER, async () => {
    leaves += 1;
  });
  const {client, readyHandler} = fakeGuardClient(new Map([[OTHER, guild]]));
  const stop = installGuildGuard({
    client,
    store: unknownStore(),
    botId: 'general',
    opsWebhookUrl: null,
  });
  const onReady = readyHandler();
  stop();
  onReady();
  await tick();
  assert.equal(leaves, 0);
});

test('owner: ギルド ID は snowflake の桁数だけ認める', () => {
  assert.equal(isGuildIdLike('1234567890123456'), false);
  assert.equal(isGuildIdLike(ALLOWED), true);
  assert.equal(isGuildIdLike('1'.repeat(21)), false);
});

test('owner: 一覧は名前の改行を潰し、参加中のブロック済みも退出待ちに出す', () => {
  const store = openDatabase({path: ':memory:', allowedGuildIds: [ALLOWED]});
  try {
    store.upsertGuild({guildId: OTHER, name: '悪意\n- 偽の行'});
    store.blockGuild(OTHER, 'test', 'owner');
    const text = buildGuildsReport(store, [ALLOWED, OTHER]);
    assert.ok(!text.includes('\n- 偽の行'));
    assert.match(text, /参加中だが許可されていないギルド（1件、退出待ち）/);
  } finally {
    store.close();
  }
});

test('runtime: 周囲の DISCORD_TOKEN を拾わず、停止は冪等で後始末も漏らさない', async () => {
  const previous = process.env.DISCORD_TOKEN;
  process.env.DISCORD_TOKEN = 'ambient-token';
  try {
    const config = loadConfig({NIGHTCALM_DB_PATH: ':memory:'});
    const runtime = createBotRuntime(config, 'general', {
      intents: [GatewayIntentBits.Guilds],
    });
    assert.equal(runtime.client.token, null);
    runtime.bus.on('bot.ready', () => undefined);

    const order: string[] = [];
    let release: () => void = () => undefined;
    runtime.onStop(async () => {
      order.push('first-registered');
      await new Promise<void>(resolve => {
        release = resolve;
      });
    });
    runtime.onStop(() => {
      order.push('second-registered');
    });
    const first = runtime.stop();
    const second = runtime.stop();
    assert.equal(first, second);
    await tick();
    release();
    await first;

    assert.deepEqual(order, ['second-registered', 'first-registered']);
    assert.equal(runtime.bus.listenerCount('bot.ready'), 0);

    let lateCleanupRan = false;
    runtime.onStop(() => {
      lateCleanupRan = true;
    });
    assert.equal(lateCleanupRan, true);
  } finally {
    if (previous === undefined) delete process.env.DISCORD_TOKEN;
    else process.env.DISCORD_TOKEN = previous;
  }
});

test('runtime: トークン未設定では login せず後始末して例外にする', async () => {
  let loginCalled = false;
  let stopped = false;
  const runtime = {
    botId: 'general',
    client: {
      login: async () => {
        loginCalled = true;
      },
    },
    stop: async () => {
      stopped = true;
    },
  } as unknown as BotRuntime;
  await assert.rejects(() => loginBot(runtime, null), /トークンが未設定/);
  assert.equal(loginCalled, false);
  assert.equal(stopped, true);
});

test('main: stopAll は1体のハングで残りの停止を止めない', async () => {
  const stopped: string[] = [];
  const handle = (botId: BotHandle['botId'], hang = false): BotHandle =>
    ({
      botId,
      stop: hang
        ? () => new Promise<void>(() => undefined)
        : async () => {
            stopped.push(botId);
          },
    }) as BotHandle;
  await stopAll([handle('general'), handle('backstage', true)], 10);
  assert.deepEqual(stopped, ['general']);
});
