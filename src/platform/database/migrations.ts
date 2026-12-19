/**
 * ------------------
 * migration 1件分の定義
 * ------------------
 * version は適用順と schema_migrations への記録キーで、sql は同梱 .sql ファイルと完全一致させる。
 * 適用済み version の sql を後から書き換えても既存 DB には再適用されない。
 */
export interface Migration {
  version: number;

  sql: string;
}

/**
 * ------------------
 * 全 migration の一覧
 * ------------------
 * version 1〜9 を凍結済み配列で保持し、読み込み時に version の重複と不正値を検査する。
 * 各 sql は migrations/ 配下の同名 .sql とバイト単位で一致させる決まりで、コメントも含めて同期する。
 */
export const MIGRATIONS: readonly Migration[] = Object.freeze([
  {
    version: 1,
    sql: "-- ------------------\n-- 001 初期スキーマ\n-- ------------------\n-- Bot・サーバー・ユーザー、各種設定、辞書、監査、セッション、受信箱、ワーカー、操作記録の基盤17テーブルと索引を作る。\n-- 全て IF NOT EXISTS のため、既存テーブルとそのデータには触れない。\n\nCREATE TABLE IF NOT EXISTS schema_migrations (\n    version INTEGER PRIMARY KEY,\n    applied_at TEXT NOT NULL\n);\n\n-- ------------------\n-- 登録対象（Bot・サーバー・ユーザー）\n-- ------------------\nCREATE TABLE IF NOT EXISTS bots (\n    bot_id TEXT PRIMARY KEY,\n    display_name TEXT NOT NULL,\n    application_id TEXT NOT NULL DEFAULT '',\n    bot_user_id TEXT NOT NULL DEFAULT '',\n    enabled INTEGER NOT NULL DEFAULT 1\n);\n\nCREATE TABLE IF NOT EXISTS guilds (\n    guild_id TEXT PRIMARY KEY,\n    name TEXT NOT NULL DEFAULT '',\n    created_at TEXT NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS users (\n    user_id TEXT PRIMARY KEY,\n    username TEXT NOT NULL DEFAULT '',\n    created_at TEXT NOT NULL\n);\n\n-- ------------------\n-- 設定の保存先（サーバー・ユーザー・辞書・音声）\n-- ------------------\nCREATE TABLE IF NOT EXISTS guild_settings (\n    guild_id TEXT PRIMARY KEY REFERENCES guilds(guild_id),\n    settings_json TEXT NOT NULL DEFAULT '{}',\n    revision INTEGER NOT NULL DEFAULT 1,\n    updated_at TEXT NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS user_settings (\n    user_id TEXT PRIMARY KEY REFERENCES users(user_id),\n    settings_json TEXT NOT NULL DEFAULT '{}',\n    revision INTEGER NOT NULL DEFAULT 1,\n    updated_at TEXT NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS dictionaries (\n    dictionary_id TEXT PRIMARY KEY,\n    scope TEXT NOT NULL,\n    scope_id TEXT NOT NULL,\n    revision INTEGER NOT NULL DEFAULT 1,\n    created_at TEXT NOT NULL,\n    updated_at TEXT NOT NULL,\n    UNIQUE(scope, scope_id)\n);\n\nCREATE TABLE IF NOT EXISTS audio_engine_settings (\n    engine_id TEXT PRIMARY KEY,\n    config_json TEXT NOT NULL DEFAULT '{}',\n    revision INTEGER NOT NULL DEFAULT 1,\n    updated_at TEXT NOT NULL\n);\n\n-- ------------------\n-- 冪等キーと Gateway セッション\n-- ------------------\nCREATE TABLE IF NOT EXISTS event_idempotency_keys (\n    handler_key TEXT NOT NULL,\n    idempotency_key TEXT NOT NULL,\n    expires_at TEXT NOT NULL,\n    created_at TEXT NOT NULL,\n    PRIMARY KEY(handler_key, idempotency_key)\n);\nCREATE INDEX IF NOT EXISTS idx_idempotency_expiry ON event_idempotency_keys(expires_at);\n\nCREATE TABLE IF NOT EXISTS gateway_sessions (\n    bot_id TEXT PRIMARY KEY REFERENCES bots(bot_id),\n    session_id TEXT NOT NULL DEFAULT '',\n    resume_gateway_url TEXT NOT NULL DEFAULT '',\n    last_sequence INTEGER NOT NULL DEFAULT -1,\n    bot_user_id TEXT NOT NULL DEFAULT '',\n    updated_at TEXT NOT NULL\n);\n\n-- ------------------\n-- イベント受信箱とデッドレター\n-- ------------------\nCREATE TABLE IF NOT EXISTS event_inbox (\n    event_id TEXT PRIMARY KEY,\n    correlation_id TEXT NOT NULL,\n    bot_id TEXT NOT NULL REFERENCES bots(bot_id),\n    session_id TEXT NOT NULL,\n    sequence INTEGER NOT NULL,\n    event_type TEXT NOT NULL,\n    ordering_key TEXT NOT NULL,\n    occurred_at TEXT NOT NULL,\n    received_at TEXT NOT NULL,\n    bot_user_id TEXT NOT NULL DEFAULT '',\n    payload_json TEXT NOT NULL,\n    status TEXT NOT NULL DEFAULT 'pending',\n    attempts INTEGER NOT NULL DEFAULT 0,\n    not_before TEXT,\n    lease_until TEXT,\n    lease_owner TEXT,\n    lease_token TEXT,\n    last_error TEXT\n);\nCREATE INDEX IF NOT EXISTS idx_event_claim ON event_inbox(bot_id, status, not_before, lease_until, received_at);\nCREATE INDEX IF NOT EXISTS idx_event_ordering ON event_inbox(bot_id, ordering_key, received_at, status);\n\nCREATE TABLE IF NOT EXISTS event_dead_letters (\n    event_id TEXT PRIMARY KEY,\n    bot_id TEXT NOT NULL REFERENCES bots(bot_id),\n    event_type TEXT NOT NULL,\n    reason TEXT NOT NULL,\n    attempts INTEGER NOT NULL,\n    payload_json TEXT NOT NULL,\n    created_at TEXT NOT NULL\n);\n\n-- ------------------\n-- ワーカー実体と Discord 操作記録\n-- ------------------\nCREATE TABLE IF NOT EXISTS worker_instances (\n    instance_id TEXT PRIMARY KEY,\n    worker_id TEXT NOT NULL,\n    role TEXT NOT NULL,\n    bot_id TEXT NOT NULL REFERENCES bots(bot_id),\n    started_at TEXT NOT NULL,\n    last_heartbeat TEXT NOT NULL,\n    status TEXT NOT NULL DEFAULT 'online'\n);\nCREATE INDEX IF NOT EXISTS idx_worker_heartbeat ON worker_instances(worker_id, last_heartbeat);\n\nCREATE TABLE IF NOT EXISTS discord_operations (\n    operation_id TEXT PRIMARY KEY,\n    bot_id TEXT NOT NULL REFERENCES bots(bot_id),\n    operation TEXT NOT NULL,\n    status TEXT NOT NULL,\n    response_ref TEXT,\n    error_message TEXT,\n    created_at TEXT NOT NULL,\n    updated_at TEXT NOT NULL\n);\n\n-- ------------------\n-- 読み上げ設定・辞書項目・監査ログ\n-- ------------------\nCREATE TABLE IF NOT EXISTS read_aloud_settings (\n    scope TEXT NOT NULL,\n    scope_id TEXT NOT NULL,\n    settings_json TEXT NOT NULL,\n    revision INTEGER NOT NULL DEFAULT 1,\n    updated_at TEXT NOT NULL,\n    PRIMARY KEY(scope, scope_id)\n);\n\nCREATE TABLE IF NOT EXISTS dictionary_entries (\n    entry_id TEXT PRIMARY KEY,\n    dictionary_id TEXT NOT NULL REFERENCES dictionaries(dictionary_id),\n    scope TEXT NOT NULL DEFAULT 'global',\n    scope_id TEXT NOT NULL DEFAULT 'global',\n    word TEXT NOT NULL,\n    reading TEXT NOT NULL,\n    created_at TEXT NOT NULL,\n    updated_at TEXT NOT NULL,\n    UNIQUE(scope, scope_id, word)\n);\nCREATE INDEX IF NOT EXISTS idx_dictionary_scope ON dictionary_entries(scope, scope_id);\n\nCREATE TABLE IF NOT EXISTS audit_logs (\n    id INTEGER PRIMARY KEY AUTOINCREMENT,\n    actor TEXT NOT NULL,\n    action TEXT NOT NULL,\n    target TEXT NOT NULL DEFAULT '',\n    details_json TEXT NOT NULL DEFAULT '{}',\n    created_at TEXT NOT NULL\n);\n",
  },
  {
    version: 2,
    sql: "-- ------------------\n-- 002 機能系テーブル\n-- ------------------\n-- サーバー機能設定、ブラックリスト、固定メッセージ、ポイント口座と台帳、ショップ、所持品、おみくじ、実行結果保存の9テーブルを作る。\n-- 全て IF NOT EXISTS で、001 の基盤テーブルへは列を足さない。\n\n-- ------------------\n-- サーバー機能設定・ブラックリスト・固定メッセージ\n-- ------------------\nCREATE TABLE IF NOT EXISTS guild_feature_settings (\n    guild_id TEXT NOT NULL,\n    setting_key TEXT NOT NULL,\n    setting_json TEXT NOT NULL,\n    updated_at TEXT NOT NULL,\n    PRIMARY KEY (guild_id, setting_key)\n);\n\nCREATE TABLE IF NOT EXISTS guild_user_blacklist (\n    guild_id TEXT NOT NULL,\n    user_id TEXT NOT NULL,\n    reason TEXT NOT NULL DEFAULT '',\n    created_at TEXT NOT NULL,\n    PRIMARY KEY (guild_id, user_id)\n);\n\nCREATE TABLE IF NOT EXISTS sticky_messages (\n    guild_id TEXT NOT NULL,\n    channel_id TEXT NOT NULL,\n    message_id TEXT NOT NULL DEFAULT '',\n    content TEXT NOT NULL,\n    updated_at TEXT NOT NULL,\n    PRIMARY KEY (guild_id, channel_id)\n);\n\n-- ------------------\n-- ポイント口座と台帳\n-- ------------------\nCREATE TABLE IF NOT EXISTS point_accounts (\n    guild_id TEXT NOT NULL,\n    user_id TEXT NOT NULL,\n    balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),\n    earned_today INTEGER NOT NULL DEFAULT 0 CHECK (earned_today >= 0),\n    earned_date TEXT NOT NULL DEFAULT '',\n    last_earned_at TEXT NOT NULL DEFAULT '',\n    PRIMARY KEY (guild_id, user_id)\n);\n\nCREATE TABLE IF NOT EXISTS point_ledger (\n    transaction_id TEXT PRIMARY KEY,\n    event_key TEXT NOT NULL UNIQUE,\n    guild_id TEXT NOT NULL,\n    user_id TEXT NOT NULL,\n    delta INTEGER NOT NULL,\n    reason TEXT NOT NULL,\n    created_at TEXT NOT NULL\n);\nCREATE INDEX IF NOT EXISTS idx_point_ledger_user ON point_ledger(guild_id, user_id, created_at);\n\n-- ------------------\n-- ショップ商品と所持品\n-- ------------------\nCREATE TABLE IF NOT EXISTS shop_items (\n    guild_id TEXT NOT NULL,\n    item_id TEXT NOT NULL,\n    name TEXT NOT NULL,\n    price INTEGER NOT NULL CHECK (price > 0),\n    role_id TEXT NOT NULL,\n    enabled INTEGER NOT NULL DEFAULT 1,\n    created_at TEXT NOT NULL,\n    PRIMARY KEY (guild_id, item_id)\n);\n\nCREATE TABLE IF NOT EXISTS user_inventory (\n    guild_id TEXT NOT NULL,\n    user_id TEXT NOT NULL,\n    item_id TEXT NOT NULL,\n    purchased_at TEXT NOT NULL,\n    PRIMARY KEY (guild_id, user_id, item_id)\n);\n\n-- ------------------\n-- おみくじ記録と冪等な実行結果\n-- ------------------\nCREATE TABLE IF NOT EXISTS omikuji_draws (\n    guild_id TEXT NOT NULL,\n    user_id TEXT NOT NULL,\n    draw_date TEXT NOT NULL,\n    result TEXT NOT NULL,\n    PRIMARY KEY (guild_id, user_id, draw_date)\n);\n\nCREATE TABLE IF NOT EXISTS star_feature_actions (\n    event_key TEXT PRIMARY KEY,\n    result_json TEXT NOT NULL,\n    created_at TEXT NOT NULL\n);\n",
  },
  {
    version: 3,
    sql: "-- ------------------\n-- 003 所持品へのロール付与状態の追加\n-- ------------------\n-- user_inventory へ role_status（pending / fulfilled）と role_id を追加し、既存行は pending・空文字列で埋まる。\n-- ALTER TABLE は再実行できないため、適用記録がある DB では二度と流れない前提である。\n\nALTER TABLE user_inventory\n    ADD COLUMN role_status TEXT NOT NULL DEFAULT 'pending'\n    CHECK (role_status IN ('pending', 'fulfilled'));\nALTER TABLE user_inventory\n    ADD COLUMN role_id TEXT NOT NULL DEFAULT '';\n",
  },
  {
    version: 4,
    sql: "-- ------------------\n-- 004 旧所持品の付与済みへの寄せ\n-- ------------------\n-- 003 適用時刻より前に購入され、role_id が空のまま pending の行を fulfilled へ更新する。\n-- 003 以降に購入された付与待ちの行には触れず、行の追加や削除もしない。\n\nUPDATE user_inventory\n   SET role_status='fulfilled'\n WHERE role_status='pending'\n   AND role_id=''\n   AND purchased_at < (\n       SELECT applied_at FROM schema_migrations WHERE version=3\n   );\n",
  },
  {
    version: 5,
    sql: '-- ------------------\n-- 005 サイト通知カーソル\n-- ------------------\n-- 通知種別ごとの最終処理 ID を持つ site_notify_cursors を作り、kind を主キーにする。\n-- IF NOT EXISTS のため、既にカーソルがある DB の値は保たれる。\n\nCREATE TABLE IF NOT EXISTS site_notify_cursors (\n    kind TEXT PRIMARY KEY,\n    last_id INTEGER NOT NULL DEFAULT 0,\n    updated_at TEXT NOT NULL\n);\n',
  },
  {
    version: 6,
    sql: '-- ------------------\n-- 006 乱用スコアと日次利用量\n-- ------------------\n-- メンバーごとの abuse_scores と、サーバーの日次・種別ごとの premium_usage を作る。\n-- どちらも複合主キーで、既存データへの変換は行わない。\n\nCREATE TABLE IF NOT EXISTS abuse_scores (\n    guild_id TEXT NOT NULL,\n    user_id TEXT NOT NULL,\n    score INTEGER NOT NULL DEFAULT 0,\n    updated_at TEXT NOT NULL,\n    PRIMARY KEY (guild_id, user_id)\n);\n\nCREATE TABLE IF NOT EXISTS premium_usage (\n    guild_id TEXT NOT NULL,\n    day TEXT NOT NULL,\n    kind TEXT NOT NULL,\n    amount INTEGER NOT NULL DEFAULT 0,\n    PRIMARY KEY (guild_id, day, kind)\n);\n',
  },
  {
    version: 7,
    sql: "-- ------------------\n-- 007 許可・遮断サーバーの登録先\n-- ------------------\n-- DB 管理の許可リスト trusted_guilds と遮断リスト blocked_guilds を作る。\n-- 環境変数の許可リストとは別管理で、この migration では既存サーバーをどちらへも登録しない。\n\nCREATE TABLE IF NOT EXISTS trusted_guilds (\n    guild_id TEXT PRIMARY KEY,\n    added_by TEXT NOT NULL DEFAULT '',\n    created_at TEXT NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS blocked_guilds (\n    guild_id TEXT PRIMARY KEY,\n    reason TEXT NOT NULL DEFAULT '',\n    added_by TEXT NOT NULL DEFAULT '',\n    created_at TEXT NOT NULL\n);\n",
  },
  {
    version: 8,
    sql: '-- ------------------\n-- 008 招待リンクと参加記録\n-- ------------------\n-- invite_links と invite_joins を作り、発行者・参加時刻・招待者で引くための索引を足す。\n-- code と inviter_id と left_at は不明・在籍中を null で表すため、NULL 許容で作る。\n\nCREATE TABLE IF NOT EXISTS invite_links (\n    guild_id TEXT NOT NULL,\n    code TEXT NOT NULL,\n    owner_id TEXT NOT NULL,\n    channel_id TEXT NOT NULL,\n    created_at TEXT NOT NULL,\n    PRIMARY KEY (guild_id, code)\n);\nCREATE INDEX IF NOT EXISTS idx_invite_links_owner ON invite_links(guild_id, owner_id);\n\nCREATE TABLE IF NOT EXISTS invite_joins (\n    join_id TEXT PRIMARY KEY,\n    guild_id TEXT NOT NULL,\n    member_id TEXT NOT NULL,\n    code TEXT,\n    inviter_id TEXT,\n    joined_at TEXT NOT NULL,\n    left_at TEXT\n);\nCREATE INDEX IF NOT EXISTS idx_invite_joins_guild ON invite_joins(guild_id, joined_at);\nCREATE INDEX IF NOT EXISTS idx_invite_joins_inviter ON invite_joins(guild_id, inviter_id);\n',
  },
  {
    version: 9,
    sql: "-- ------------------\n-- 009 募集と参加者\n-- ------------------\n-- recruitments と recruitment_participants を作り、募集メッセージの参照と参加順の取得に索引を足す。\n-- status は open / closed の2値で、定員（capacity）は1以上50以下に制限する。\n\nCREATE TABLE IF NOT EXISTS recruitments (\n    recruitment_id TEXT PRIMARY KEY,\n    guild_id TEXT NOT NULL,\n    channel_id TEXT NOT NULL DEFAULT '',\n    message_id TEXT NOT NULL DEFAULT '',\n    creator_id TEXT NOT NULL,\n    title TEXT NOT NULL,\n    schedule TEXT NOT NULL DEFAULT '',\n    body TEXT NOT NULL,\n    note TEXT NOT NULL DEFAULT '',\n    capacity INTEGER NOT NULL CHECK (capacity >= 1 AND capacity <= 50),\n    status TEXT NOT NULL DEFAULT 'open'\n        CHECK (status IN ('open', 'closed')),\n    created_at TEXT NOT NULL,\n    closed_at TEXT\n);\nCREATE INDEX IF NOT EXISTS idx_recruitments_guild\n    ON recruitments(guild_id, created_at);\n\nCREATE TABLE IF NOT EXISTS recruitment_participants (\n    recruitment_id TEXT NOT NULL\n        REFERENCES recruitments(recruitment_id) ON DELETE CASCADE,\n    user_id TEXT NOT NULL,\n    joined_at TEXT NOT NULL,\n    PRIMARY KEY (recruitment_id, user_id)\n);\nCREATE INDEX IF NOT EXISTS idx_recruitment_participants_order\n    ON recruitment_participants(recruitment_id, joined_at);\n",
  },
]);

{
  const seen = new Set<number>();
  for (const migration of MIGRATIONS) {
    if (!Number.isSafeInteger(migration.version) || migration.version < 1) {
      throw new Error(`invalid migration version: ${migration.version}`);
    }
    if (seen.has(migration.version)) {
      throw new Error(`duplicate migration version: ${migration.version}`);
    }
    seen.add(migration.version);
  }
}
