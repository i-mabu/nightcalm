import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {MIGRATIONS, openDatabase} from '../src/platform/database/index.js';

const T1 = new Date('2026-11-28T12:00:00.000Z');
const T2 = new Date('2026-11-29T12:00:00.000Z');

function tempDbPath(): {dir: string; path: string} {
  const dir = mkdtempSync(join(tmpdir(), 'nightcalm-db-test-'));
  return {dir, path: join(dir, 'test.sqlite3')};
}

function tableNames(db: Database.Database): string[] {
  const rows = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as {name: string}[];
  return rows.map(row => row.name);
}

const EXPECTED_TABLES = [
  'abuse_scores',
  'audio_engine_settings',
  'audit_logs',
  'blocked_guilds',
  'bots',
  'dictionaries',
  'dictionary_entries',
  'discord_operations',
  'event_dead_letters',
  'event_idempotency_keys',
  'event_inbox',
  'gateway_sessions',
  'guild_feature_settings',
  'guild_settings',
  'guild_user_blacklist',
  'guilds',
  'invite_joins',
  'invite_links',
  'omikuji_draws',
  'point_accounts',
  'point_ledger',
  'premium_usage',
  'read_aloud_settings',
  'recruitment_participants',
  'recruitments',
  'schema_migrations',
  'shop_items',
  'site_notify_cursors',
  'star_feature_actions',
  'sticky_messages',
  'trusted_guilds',
  'user_inventory',
  'user_settings',
  'users',
  'worker_instances',
];

test('埋め込み SQL は同梱の .sql ファイルと完全一致する', () => {
  const files = [
    '001_initial.sql',
    '002_star_features.sql',
    '003_shop_role_fulfillment.sql',
    '004_backfill_legacy_shop_fulfillment.sql',
    '005_site_notify.sql',
    '006_abuse_premium.sql',
    '007_trust_model.sql',
    '008_invite_tracker.sql',
    '009_recruitments.sql',
  ];
  assert.equal(MIGRATIONS.length, 9);
  MIGRATIONS.forEach((migration, index) => {
    const onDisk = readFileSync(
      new URL(
        `../../src/platform/database/migrations/${files[index]}`,
        import.meta.url,
      ),
      'utf8',
    );
    assert.equal(migration.version, index + 1);
    assert.equal(migration.sql, onDisk);
  });
});

test('空 DB に 001〜009 が適用され、35テーブル＋記録が揃う', () => {
  const {dir, path} = tempDbPath();
  try {
    const store = openDatabase({path, hooks: {clock: () => T1}});
    assert.deepEqual(tableNames(store.raw), EXPECTED_TABLES);

    const applied = store.appliedMigrations();
    assert.deepEqual(
      applied.map(row => row.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
    );
    assert.ok(
      applied.every(row => row.applied_at === '2026-11-28T12:00:00.000000000Z'),
    );

    const columns = store.raw
      .prepare('PRAGMA table_info(user_inventory)')
      .all()
      .map(row => (row as {name: string}).name);
    assert.ok(columns.includes('role_status'));
    assert.ok(columns.includes('role_id'));

    assert.equal(store.raw.pragma('journal_mode', {simple: true}), 'wal');
    assert.equal(store.raw.pragma('foreign_keys', {simple: true}), 1);
    store.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('記録済み DB を開き直しても migration は再適用されない', () => {
  const {dir, path} = tempDbPath();
  try {
    const first = openDatabase({path, hooks: {clock: () => T1}});
    first.raw
      .prepare(
        "INSERT INTO user_inventory(guild_id, user_id, item_id, purchased_at, role_status, role_id) VALUES('g1', 'u1', 'i1', '2026-11-01T00:00:00.000000000Z', 'pending', '')",
      )
      .run();
    first.close();

    const second = openDatabase({path, hooks: {clock: () => T2}});
    const applied = second.appliedMigrations();
    assert.ok(
      applied.every(row => row.applied_at === '2026-11-28T12:00:00.000000000Z'),
    );
    const inventory = second.getInventoryItem('g1', 'u1', 'i1');
    assert.equal(inventory?.role_status, 'pending');
    second.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('全 migration 記録済みなら他接続の書き込みロック中でも開ける', () => {
  const {dir, path} = tempDbPath();
  try {
    const first = openDatabase({path, hooks: {clock: () => T1}});
    first.close();

    const holder = new Database(path);
    holder.pragma('journal_mode = WAL');
    holder.pragma('busy_timeout = 5000');
    holder.exec('BEGIN IMMEDIATE');
    holder
      .prepare(
        "INSERT INTO guilds(guild_id, name, created_at) VALUES('g-lock', 'lock holder', '2026-11-28T12:00:00.000000000Z')",
      )
      .run();
    try {
      const second = openDatabase({path, hooks: {clock: () => T2}});
      assert.deepEqual(
        second.appliedMigrations().map(row => row.version),
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
      );
      second.close();
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('001 / 002 のみ適用済みの旧 DB は 003〜008 で引き上げられる', () => {
  const {dir, path} = tempDbPath();
  try {
    const raw = new Database(path);
    raw.pragma('journal_mode = WAL');
    const sql1 = MIGRATIONS.find(m => m.version === 1)?.sql ?? '';
    const sql2 = MIGRATIONS.find(m => m.version === 2)?.sql ?? '';
    raw.exec(sql1);
    raw.exec(sql2);
    raw
      .prepare(
        'INSERT INTO schema_migrations(version, applied_at) VALUES(1, ?), (2, ?)',
      )
      .run('2026-11-24T00:00:00.000000000Z', '2026-11-24T00:00:00.000000000Z');
    raw
      .prepare(
        "INSERT INTO user_inventory(guild_id, user_id, item_id, purchased_at) VALUES('g1', 'u1', 'legacy-item', '2026-11-25T00:00:00.000000000Z')",
      )
      .run();
    raw.close();

    const store = openDatabase({path, hooks: {clock: () => T1}});
    assert.deepEqual(
      store.appliedMigrations().map(row => row.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
    );
    const inventory = store.getInventoryItem('g1', 'u1', 'legacy-item');
    assert.equal(inventory?.role_status, 'fulfilled');
    assert.equal(inventory?.role_id, '');
    store.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
