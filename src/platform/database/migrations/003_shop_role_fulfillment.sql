-- ------------------
-- 003 所持品へのロール付与状態の追加
-- ------------------
-- user_inventory へ role_status（pending / fulfilled）と role_id を追加し、既存行は pending・空文字列で埋まる。
-- ALTER TABLE は再実行できないため、適用記録がある DB では二度と流れない前提である。

ALTER TABLE user_inventory
    ADD COLUMN role_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (role_status IN ('pending', 'fulfilled'));
ALTER TABLE user_inventory
    ADD COLUMN role_id TEXT NOT NULL DEFAULT '';
