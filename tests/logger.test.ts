import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  createLogger,
  getLogLevel,
  logCommandExecution,
  logger,
  parseLogLevel,
  redactSecretsInText,
  setLogLevel,
  setLogService,
  setLogSink,
  type LogLevel,
} from '../src/platform/logger.js';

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

test('logger: JSON 1行で timestamp/level/service/event とフィールドを出す', () => {
  const [entry] = capture(() => {
    setLogService('general');
    logger.info('bot_ready', {bot_id: 'general', count: 3});
  });
  assert.equal(entry!.level, 'info');
  assert.equal(entry!.record.level, 'INFO');
  assert.equal(entry!.record.service, 'general');
  assert.equal(entry!.record.event, 'bot_ready');
  assert.equal(entry!.record.bot_id, 'general');
  assert.equal(entry!.record.count, 3);
  assert.match(String(entry!.record.timestamp), /^\d{4}-\d{2}-\d{2}T/);
});

test('logger: レベルフィルタ（既定 info、debug は出ない）', () => {
  const entries = capture(() => {
    logger.debug('hidden');
    logger.info('shown');
    setLogLevel('warn');
    logger.info('also_hidden');
    logger.warn('warn_shown');
    setLogLevel('debug');
    logger.debug('debug_shown');
  });
  assert.deepEqual(
    entries.map(e => e.record.event),
    ['shown', 'warn_shown', 'debug_shown'],
  );
  assert.equal(entries[1]!.level, 'warn');
});

test('parseLogLevel: 大文字小文字不問、不正値は null', () => {
  assert.equal(parseLogLevel('DEBUG'), 'debug');
  assert.equal(parseLogLevel(' warn '), 'warn');
  assert.equal(parseLogLevel('verbose'), null);
  assert.equal(parseLogLevel(''), null);
});

test('logger: 予約キーは呼び出し側フィールドで上書きできない', () => {
  const [entry] = capture(() => {
    logger.error('event_handler_failed', {
      event: 'MESSAGE_CREATE',
      level: 'INFO',
      service: 'spoofed',
      timestamp: '1970-01-01',
    });
  });
  assert.equal(entry!.record.event, 'event_handler_failed');
  assert.equal(entry!.record.level, 'ERROR');
  assert.equal(entry!.record.service, 'nightcalm');
  assert.notEqual(entry!.record.timestamp, '1970-01-01');

  assert.equal(entry!.record.field_event, 'MESSAGE_CREATE');
  assert.equal(entry!.record.field_service, 'spoofed');
});

test('logger: 秘匿キーは伏せ字、通常キーはそのまま', () => {
  const [entry] = capture(() => {
    logger.info('x', {
      token: 'abc',
      nested: {
        api_key: 'def',
        webhook_url: 'https://example.invalid/hook',
        ok: 1,
      },
      tokens: ['a', 'b'],
      content_length: 42,
      message_content: '本文',
    });
  });
  assert.equal(entry!.record.token, '[REDACTED]');
  assert.deepEqual(entry!.record.nested, {
    api_key: '[REDACTED]',
    webhook_url: '[REDACTED]',
    ok: 1,
  });
  assert.equal(entry!.record.tokens, '[REDACTED]');
  assert.equal(entry!.record.content_length, 42);
  assert.equal(entry!.record.message_content, '[REDACTED]');
});

test('redactSecretsInText: Webhook URL / Bearer / クエリ中の token を伏せる', () => {
  const webhook =
    'https://discord.com/api/webhooks/123456789012345678/abcdef-token_value';
  assert.equal(
    redactSecretsInText(`POST ${webhook} failed`),
    'POST [REDACTED_WEBHOOK_URL] failed',
  );
  assert.equal(
    redactSecretsInText('Authorization: Bearer abcdefghijklmnop'),
    'Authorization: Bearer [REDACTED]',
  );
  assert.equal(
    redactSecretsInText('https://example.invalid/?token=sekret&x=1'),
    'https://example.invalid/?token=[REDACTED]&x=1',
  );
  assert.equal(redactSecretsInText('通常の文章'), '通常の文章');
});

test('logger: Error は name/message/stack/cause を保ち、秘匿情報は伏せる', () => {
  const cause = new Error('root cause');
  const error = new Error(
    'POST https://discord.com/api/webhooks/123456789012345678/abcdef failed',
    {cause},
  );
  const [entry] = capture(() => logger.error('failed', {error}));
  const serialized = entry!.record.error as Record<string, unknown>;
  assert.equal(serialized.name, 'Error');
  assert.equal(serialized.message, 'POST [REDACTED_WEBHOOK_URL] failed');
  assert.match(String(serialized.stack), /Error/);
  assert.equal(
    (serialized.cause as Record<string, unknown>).message,
    'root cause',
  );
});

test('logger: 循環参照・BigInt・undefined・Date でも落ちない', () => {
  const circular: Record<string, unknown> = {name: 'x'};
  circular.self = circular;
  const [entry] = capture(() => {
    logger.info('weird', {
      circular,
      big: 10n,
      missing: undefined,
      at: new Date('2026-12-12T00:00:00.000Z'),
    });
  });
  assert.deepEqual(entry!.record.circular, {name: 'x', self: '[Circular]'});
  assert.equal(entry!.record.big, '10');
  assert.equal('missing' in entry!.record, false);
  assert.equal(entry!.record.at, '2026-12-12T00:00:00.000Z');
});

test('logger: child は固定フィールドを付け、呼び出し側が優先する', () => {
  const child = createLogger({bot_id: 'general', guild_id: 'g1'});
  const [entry] = capture(() => child.warn('x', {guild_id: 'g2'}));
  assert.equal(entry!.record.bot_id, 'general');
  assert.equal(entry!.record.guild_id, 'g2');
});

test('logCommandExecution: 成功は INFO + result、失敗は ERROR + error 詳細', () => {
  const entries = capture(() => {
    logCommandExecution({
      command: 'owner',
      subcommand: 'scores',
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      interactionId: 'ix1',
      durationMs: 12.6,
      outcome: 'ok',
    });
    logCommandExecution({
      command: 'buy',
      guildId: 'g1',
      userId: 'u1',
      durationMs: 3,
      error: new Error('boom'),
    });
    logCommandExecution({command: 'ping', outcome: 'silent'});
  });
  assert.equal(entries[0]!.level, 'info');
  assert.equal(entries[0]!.record.event, 'command_executed');
  assert.equal(entries[0]!.record.command, 'owner');
  assert.equal(entries[0]!.record.subcommand, 'scores');
  assert.equal(entries[0]!.record.route, 'slash');
  assert.equal(entries[0]!.record.result, 'ok');
  assert.equal(entries[0]!.record.duration_ms, 13);
  assert.equal(entries[0]!.record.interaction_id, 'ix1');

  assert.equal(entries[1]!.level, 'error');
  assert.equal(entries[1]!.record.result, 'error');
  assert.equal(
    (entries[1]!.record.error as Record<string, unknown>).message,
    'boom',
  );

  assert.equal(entries[2]!.record.result, 'silent');
  assert.equal('guild_id' in entries[2]!.record, false);
});
