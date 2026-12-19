-- ------------------
-- 009 募集と参加者
-- ------------------
-- recruitments と recruitment_participants を作り、募集メッセージの参照と参加順の取得に索引を足す。
-- status は open / closed の2値で、定員（capacity）は1以上50以下に制限する。

CREATE TABLE IF NOT EXISTS recruitments (
    recruitment_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL DEFAULT '',
    message_id TEXT NOT NULL DEFAULT '',
    creator_id TEXT NOT NULL,
    title TEXT NOT NULL,
    schedule TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    capacity INTEGER NOT NULL CHECK (capacity >= 1 AND capacity <= 50),
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'closed')),
    created_at TEXT NOT NULL,
    closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_recruitments_guild
    ON recruitments(guild_id, created_at);

CREATE TABLE IF NOT EXISTS recruitment_participants (
    recruitment_id TEXT NOT NULL
        REFERENCES recruitments(recruitment_id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (recruitment_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_recruitment_participants_order
    ON recruitment_participants(recruitment_id, joined_at);
