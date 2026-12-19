-- ------------------
-- 008 招待リンクと参加記録
-- ------------------
-- invite_links と invite_joins を作り、発行者・参加時刻・招待者で引くための索引を足す。
-- code と inviter_id と left_at は不明・在籍中を null で表すため、NULL 許容で作る。

CREATE TABLE IF NOT EXISTS invite_links (
    guild_id TEXT NOT NULL,
    code TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (guild_id, code)
);
CREATE INDEX IF NOT EXISTS idx_invite_links_owner ON invite_links(guild_id, owner_id);

CREATE TABLE IF NOT EXISTS invite_joins (
    join_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    code TEXT,
    inviter_id TEXT,
    joined_at TEXT NOT NULL,
    left_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_invite_joins_guild ON invite_joins(guild_id, joined_at);
CREATE INDEX IF NOT EXISTS idx_invite_joins_inviter ON invite_joins(guild_id, inviter_id);
