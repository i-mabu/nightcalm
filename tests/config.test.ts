import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  BOT_IDS,
  loadConfig,
  missingTokenBots,
  selectBotIds,
} from '../src/platform/config.js';

test('defaults: tokens are null and shared settings fall back', () => {
  const config = loadConfig({});
  assert.equal(config.bots.general.token, null);
  assert.equal(config.bots.backstage.token, null);
  assert.equal(config.bots.tsuyu.token, null);
  assert.equal(config.bots.read_aloud_a.token, null);
  assert.equal(config.bots.read_aloud_b.token, null);
  assert.equal(config.dbPath, 'data/nightcalm.sqlite3');
  assert.equal(config.voicevoxBaseUrl, 'http://127.0.0.1:50021');
  assert.equal(config.audioCacheDir, 'data/audio-cache');
  assert.equal(config.audioCacheMaxMb, 512);
  assert.equal(config.audioCacheTtlHours, 24);
  assert.equal(config.llamaBaseUrl, 'http://127.0.0.1:8080');
  assert.equal(config.alertWebhookUrl, null);
});

test('bot display names and token env names are wired', () => {
  const config = loadConfig({});
  assert.equal(config.bots.general.displayName, '星燈');
  assert.equal(config.bots.read_aloud_a.displayName, '言ノ葉');
  assert.equal(config.bots.read_aloud_b.displayName, '紡言');
  assert.equal(config.bots.general.tokenEnvName, 'NIGHTCALM_GENERAL_TOKEN');
  assert.equal(config.bots.backstage.tokenEnvName, 'NIGHTCALM_BACKSTAGE_TOKEN');
  assert.equal(config.bots.backstage.displayName, '影縫');
  assert.equal(config.bots.tsuyu.tokenEnvName, 'NIGHTCALM_TSUYU_TOKEN');
  assert.equal(config.bots.tsuyu.displayName, '月結');
  assert.equal(
    config.bots.read_aloud_a.tokenEnvName,
    'NIGHTCALM_READ_ALOUD_A_TOKEN',
  );
  assert.equal(
    config.bots.read_aloud_b.tokenEnvName,
    'NIGHTCALM_READ_ALOUD_B_TOKEN',
  );
});

test('tokens are read per bot and trimmed; blank counts as unset', () => {
  const config = loadConfig({
    NIGHTCALM_GENERAL_TOKEN: '  token-general  ',
    NIGHTCALM_READ_ALOUD_A_TOKEN: 'token-a',
    NIGHTCALM_READ_ALOUD_B_TOKEN: '   ',
  });
  assert.equal(config.bots.general.token, 'token-general');
  assert.equal(config.bots.read_aloud_a.token, 'token-a');
  assert.equal(config.bots.read_aloud_b.token, null);
});

test('base URLs have trailing slashes stripped', () => {
  const config = loadConfig({
    VOICEVOX_BASE_URL: 'http://127.0.0.1:50021/',
    LLAMA_BASE_URL: 'http://127.0.0.1:8080///',
  });
  assert.equal(config.voicevoxBaseUrl, 'http://127.0.0.1:50021');
  assert.equal(config.llamaBaseUrl, 'http://127.0.0.1:8080');
});

test('numeric settings parse valid values and reject invalid ones', () => {
  const config = loadConfig({
    NIGHTCALM_AUDIO_CACHE_MAX_MB: '1024',
    NIGHTCALM_AUDIO_CACHE_TTL_HOURS: '48',
  });
  assert.equal(config.audioCacheMaxMb, 1024);
  assert.equal(config.audioCacheTtlHours, 48);
  assert.throws(
    () => loadConfig({NIGHTCALM_AUDIO_CACHE_MAX_MB: '0'}),
    /NIGHTCALM_AUDIO_CACHE_MAX_MB/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_AUDIO_CACHE_TTL_HOURS: 'abc'}),
    /NIGHTCALM_AUDIO_CACHE_TTL_HOURS/,
  );
});

test("selectBotIds: no argument or 'all' selects every bot", () => {
  assert.deepEqual(selectBotIds([]), [...BOT_IDS]);
  assert.deepEqual(selectBotIds(['all']), [...BOT_IDS]);
});

test('selectBotIds: a single bot id selects only that bot', () => {
  assert.deepEqual(selectBotIds(['general']), ['general']);
  assert.deepEqual(selectBotIds(['backstage']), ['backstage']);
  assert.deepEqual(selectBotIds(['tsuyu']), ['tsuyu']);
  assert.deepEqual(selectBotIds(['read_aloud_b']), ['read_aloud_b']);
});

test('selectBotIds: an unknown value throws', () => {
  assert.throws(() => selectBotIds(['gateway']), /不明なBot指定/);
});

test('watching phrases match the presence spec (DESIGN 3.2)', () => {
  const config = loadConfig({});
  assert.equal(config.bots.general.watching, 'サーバーを見守り中');
  assert.equal(config.bots.read_aloud_a.watching, '言葉を紡ぎ中');
  assert.equal(config.bots.read_aloud_b.watching, '声をお届け中');
});

test('missingTokenBots returns only the bots without a token', () => {
  const config = loadConfig({NIGHTCALM_GENERAL_TOKEN: 'token-general'});
  const missing = missingTokenBots(config, BOT_IDS);
  assert.deepEqual(
    missing.map(bot => bot.id),
    ['backstage', 'tsuyu', 'read_aloud_a', 'read_aloud_b'],
  );
  assert.deepEqual(missingTokenBots(config, ['general']), []);
});

test('site integration settings default to disabled', () => {
  const config = loadConfig({});
  assert.equal(config.siteApiBaseUrl, null);
  assert.equal(config.siteApiSecret, null);
  assert.equal(config.siteNotifyChannelId, null);
  assert.equal(config.sitePollSeconds, 60);
});

test('site integration settings are read from env', () => {
  const config = loadConfig({
    YANAGI_API_BASE_URL: 'https://example.com/',
    YANAGI_INTEGRATION_SECRET: 'secret',
    NIGHTCALM_TSUYU_NOTIFY_CHANNEL_ID: '100000000000000021',
    NIGHTCALM_TSUYU_POLL_SECONDS: '30',
    NIGHTCALM_TSUYU_TOKEN: 'token',
  });
  assert.equal(config.siteApiBaseUrl, 'https://example.com');
  assert.equal(config.siteApiSecret, 'secret');
  assert.equal(config.siteNotifyChannelId, '100000000000000021');
  assert.equal(config.sitePollSeconds, 30);
  assert.equal(config.bots.tsuyu.token, 'token');
});

test('legacy P1228_* env names are ignored', () => {
  const config = loadConfig({
    P1228_GENERAL_TOKEN: 'legacy-token',
    P1228_DB_PATH: '/var/lib/p1228/database/p1228.sqlite3',
    P1228_AUDIO_CACHE_MAX_MB: '256',
  });
  assert.equal(config.bots.general.token, null);
  assert.equal(config.dbPath, 'data/nightcalm.sqlite3');
  assert.equal(config.audioCacheMaxMb, 512);
});

test('invalid URL / snowflake / numeric range values are rejected', () => {
  assert.throws(
    () => loadConfig({VOICEVOX_BASE_URL: 'not a url'}),
    /VOICEVOX_BASE_URL/,
  );
  assert.throws(
    () => loadConfig({LLAMA_BASE_URL: 'ftp://example.invalid'}),
    /LLAMA_BASE_URL/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_ALERT_WEBHOOK_URL: 'example.invalid/wh'}),
    /NIGHTCALM_ALERT_WEBHOOK_URL/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_OWNER_USER_ID: '123'}),
    /NIGHTCALM_OWNER_USER_ID/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_TSUYU_NOTIFY_CHANNEL_ID: 'channel'}),
    /NIGHTCALM_TSUYU_NOTIFY_CHANNEL_ID/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_ALLOWED_GUILD_IDS: '100000000000000011,bad'}),
    /NIGHTCALM_ALLOWED_GUILD_IDS/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_TSUYU_POLL_SECONDS: '999999'}),
    /NIGHTCALM_TSUYU_POLL_SECONDS/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_AUDIO_CACHE_TTL_HOURS: '99999'}),
    /NIGHTCALM_AUDIO_CACHE_TTL_HOURS/,
  );
});

test('log level: default info, legacy name ignored, invalid rejected', () => {
  assert.equal(loadConfig({}).logLevel, 'info');
  assert.equal(loadConfig({NIGHTCALM_LOG_LEVEL: 'DEBUG'}).logLevel, 'debug');
  assert.equal(loadConfig({P1228_LOG_LEVEL: 'warn'}).logLevel, 'info');
  assert.equal(
    loadConfig({NIGHTCALM_LOG_LEVEL: 'error', P1228_LOG_LEVEL: 'debug'})
      .logLevel,
    'error',
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_LOG_LEVEL: 'verbose'}),
    /NIGHTCALM_LOG_LEVEL/,
  );
});

test('webhook URL validation errors do not echo the value', () => {
  assert.throws(
    () => loadConfig({NIGHTCALM_OPS_WEBHOOK_URL: 'not-a-url-with-secret'}),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes('NIGHTCALM_OPS_WEBHOOK_URL') &&
      !error.message.includes('not-a-url-with-secret'),
  );
});

test('secret-bearing URLs require https outside localhost', () => {
  assert.throws(
    () =>
      loadConfig({
        NIGHTCALM_OPS_WEBHOOK_URL: 'http://example.com/webhook',
      }),
    /NIGHTCALM_OPS_WEBHOOK_URL/,
  );
  assert.throws(
    () => loadConfig({YANAGI_API_BASE_URL: 'http://example.com'}),
    /YANAGI_API_BASE_URL/,
  );
  const local = loadConfig({
    NIGHTCALM_OPS_WEBHOOK_URL: 'http://127.0.0.1:9000/webhook',
    YANAGI_API_BASE_URL: 'https://example.com',
  });
  assert.equal(local.opsWebhookUrl, 'http://127.0.0.1:9000/webhook');
  assert.equal(local.siteApiBaseUrl, 'https://example.com');
});
