-- ------------------
-- 006 乱用スコアと日次利用量
-- ------------------
-- メンバーごとの abuse_scores と、サーバーの日次・種別ごとの premium_usage を作る。
-- どちらも複合主キーで、既存データへの変換は行わない。

CREATE TABLE IF NOT EXISTS abuse_scores (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE IF NOT EXISTS premium_usage (
    guild_id TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    amount INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, day, kind)
);
