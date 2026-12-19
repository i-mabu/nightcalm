-- ------------------
-- 005 サイト通知カーソル
-- ------------------
-- 通知種別ごとの最終処理 ID を持つ site_notify_cursors を作り、kind を主キーにする。
-- IF NOT EXISTS のため、既にカーソルがある DB の値は保たれる。

CREATE TABLE IF NOT EXISTS site_notify_cursors (
    kind TEXT PRIMARY KEY,
    last_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
