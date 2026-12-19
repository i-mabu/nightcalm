-- ------------------
-- 004 旧所持品の付与済みへの寄せ
-- ------------------
-- 003 適用時刻より前に購入され、role_id が空のまま pending の行を fulfilled へ更新する。
-- 003 以降に購入された付与待ちの行には触れず、行の追加や削除もしない。

UPDATE user_inventory
   SET role_status='fulfilled'
 WHERE role_status='pending'
   AND role_id=''
   AND purchased_at < (
       SELECT applied_at FROM schema_migrations WHERE version=3
   );
