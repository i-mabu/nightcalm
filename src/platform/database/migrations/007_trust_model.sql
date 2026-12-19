-- ------------------
-- 007 許可・遮断サーバーの登録先
-- ------------------
-- DB 管理の許可リスト trusted_guilds と遮断リスト blocked_guilds を作る。
-- 環境変数の許可リストとは別管理で、この migration では既存サーバーをどちらへも登録しない。

CREATE TABLE IF NOT EXISTS trusted_guilds (
    guild_id TEXT PRIMARY KEY,
    added_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blocked_guilds (
    guild_id TEXT PRIMARY KEY,
    reason TEXT NOT NULL DEFAULT '',
    added_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
