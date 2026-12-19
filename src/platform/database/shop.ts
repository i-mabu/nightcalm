import type {DbContext} from './context.js';
import {
  assertSavedActionOwner,
  getStarFeatureAction,
  putStarFeatureAction,
  savedPointResult,
} from './points-economy.js';
import type {PointResult} from './points-economy.js';
import {
  parseSavedJson,
  savedBoolean,
  savedNumber,
  savedRecord,
  savedString,
  writeTransaction,
} from './shared.js';
import type {ShopItemRow, UserInventoryRow} from './rows.js';

/**
 * ------------------
 * ショップ商品の定義
 * ------------------
 * itemId は英数字とハイフンのみ50文字まで、price は1以上のポイント価格である。
 * roleId は購入確定後に付与するロールで、販売可否の enabled はこの型に含めない。
 */
export interface ShopItem {
  itemId: string;
  name: string;
  price: number;
  roleId: string;
}

/**
 * ------------------
 * ショップ商品の登録・更新
 * ------------------
 * shop_items へ (guild_id, item_id) 主キーで upsert し、更新時は enabled を1へ戻して再販売にする。
 * created_at は初回値を保ち、名前は100コードポイントまで、価格は安全な正整数に限る。
 * 条件を満たさない商品定義は例外にし、既存行は変更しない。
 */
export function upsertShopItem(
  ctx: DbContext,
  guildId: string,
  item: ShopItem,
): void {
  if (
    guildId === '' ||
    item.itemId === '' ||
    item.itemId.length > 50 ||
    item.name.trim() === '' ||
    [...item.name].length > 100 ||
    !Number.isSafeInteger(item.price) ||
    item.price < 1 ||
    item.roleId === ''
  ) {
    throw new Error(
      'shop item requires item_id, name, positive price and role_id',
    );
  }
  if (!/^[A-Za-z0-9-]+$/.test(item.itemId)) {
    throw new Error(
      'shop item_id may contain only ASCII letters, numbers and hyphens',
    );
  }
  ctx
    .prepare(
      `INSERT INTO shop_items(guild_id, item_id, name, price, role_id, enabled, created_at) VALUES(?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(guild_id, item_id) DO UPDATE SET name = excluded.name, price = excluded.price,
         role_id = excluded.role_id, enabled = 1`,
    )
    .run(guildId, item.itemId, item.name, item.price, item.roleId, ctx.now());
}

/**
 * ------------------
 * ショップ商品行の参照
 * ------------------
 * 販売停止中の商品も含めて行を返し、未登録の itemId は null になる。
 */
export function getShopItem(
  ctx: DbContext,
  guildId: string,
  itemId: string,
): ShopItemRow | null {
  return (
    (ctx
      .prepare('SELECT * FROM shop_items WHERE guild_id = ? AND item_id = ?')
      .get(guildId, itemId) as ShopItemRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 販売中商品の一覧
 * ------------------
 * enabled が1の商品だけを item_id 昇順で ShopItem 形へ写して返す。
 */
export function listShopItems(ctx: DbContext, guildId: string): ShopItem[] {
  const rows = ctx
    .prepare(
      'SELECT item_id, name, price, role_id FROM shop_items WHERE guild_id = ? AND enabled = 1 ORDER BY item_id',
    )
    .all(guildId) as Array<
    Pick<ShopItemRow, 'item_id' | 'name' | 'price' | 'role_id'>
  >;
  return rows.map(row => ({
    itemId: row.item_id,
    name: row.name,
    price: row.price,
    roleId: row.role_id,
  }));
}

/**
 * ------------------
 * 商品の販売可否の切り替え
 * ------------------
 * enabled 列へ1または0を書く。対象商品が無くても例外にはならない。
 */
export function setShopItemEnabled(
  ctx: DbContext,
  guildId: string,
  itemId: string,
  enabled: boolean,
): void {
  ctx
    .prepare(
      'UPDATE shop_items SET enabled = ? WHERE guild_id = ? AND item_id = ?',
    )
    .run(enabled ? 1 : 0, guildId, itemId);
}

/**
 * ------------------
 * 所持品行の参照
 * ------------------
 * (guild_id, user_id, item_id) で user_inventory を引き、未所持なら null を返す。
 */
export function getInventoryItem(
  ctx: DbContext,
  guildId: string,
  userId: string,
  itemId: string,
): UserInventoryRow | null {
  return (
    (ctx
      .prepare(
        'SELECT * FROM user_inventory WHERE guild_id = ? AND user_id = ? AND item_id = ?',
      )
      .get(guildId, userId, itemId) as UserInventoryRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 所持品の一覧
 * ------------------
 * 対象メンバーの所持行を item_id 昇順で、ロール付与状態込みで返す。
 */
export function listInventory(
  ctx: DbContext,
  guildId: string,
  userId: string,
): UserInventoryRow[] {
  return ctx
    .prepare(
      'SELECT * FROM user_inventory WHERE guild_id = ? AND user_id = ? ORDER BY item_id',
    )
    .all(guildId, userId) as UserInventoryRow[];
}

/**
 * ------------------
 * ロール付与待ちの一覧
 * ------------------
 * 対象サーバーで role_status が pending の所持行を、購入時刻の昇順で返す。
 */
export function listPendingRoleGrants(
  ctx: DbContext,
  guildId: string,
): UserInventoryRow[] {
  return ctx
    .prepare(
      "SELECT * FROM user_inventory WHERE guild_id = ? AND role_status = 'pending' ORDER BY purchased_at",
    )
    .all(guildId) as UserInventoryRow[];
}

/**
 * ------------------
 * 購入処理の結果
 * ------------------
 * 購入した商品と購入後のポイント残高、ロール付与が未完了かどうかを束ねる。
 * rolePending が true の間は、呼び出し側がロール付与と completeShopRoleGrant を担う。
 */
export interface BuyResult {
  item: ShopItem;
  points: PointResult;

  rolePending: boolean;
}

/**
 * ------------------
 * ショップ商品の購入
 * ------------------
 * 即時取引の中で、所持品登録・台帳への減算・残高更新・結果保存をまとめて行う。
 * 同じ eventId の再実行は保存済み結果を返し、別サーバー・別メンバーの eventId 流用は例外にする。
 * 既に所持していて付与待ちなら課金せず rolePending の結果を返し、付与済み・販売停止・残高不足・商品不在はいずれも例外で取引をロールバックする。
 */
export function buyShopItem(
  ctx: DbContext,
  args: {guildId: string; userId: string; itemId: string; eventId: string},
): BuyResult {
  const {guildId, userId, itemId, eventId} = args;
  if (guildId === '' || userId === '' || itemId === '' || eventId === '') {
    throw new Error('guild_id, user_id, item_id and event_id are required');
  }
  return writeTransaction(ctx, (): BuyResult => {
    const saved = getStarFeatureAction(ctx, `shop:${eventId}`);
    if (saved !== null) {
      assertSavedActionOwner(ctx, `shop:${eventId}`, guildId, userId);

      const parsed = parseSavedJson(saved.result_json, 'shop purchase');
      const item = savedRecord(parsed, 'item', 'shop purchase');
      return {
        item: {
          itemId: savedString(item, 'item_id', 'shop purchase'),
          name: savedString(item, 'name', 'shop purchase'),
          price: savedNumber(item, 'price', 'shop purchase'),
          roleId: savedString(item, 'role_id', 'shop purchase'),
        },
        points: savedPointResult(parsed, 'shop purchase'),
        rolePending: savedBoolean(parsed, 'role_pending', 'shop purchase'),
      };
    }
    const row = getShopItem(ctx, guildId, itemId);
    if (row === null) throw new Error('shop item not found');
    const item: ShopItem = {
      itemId: row.item_id,
      name: row.name,
      price: row.price,
      roleId: row.role_id,
    };

    const balance = ctx
      .prepare(
        'SELECT balance FROM point_accounts WHERE guild_id = ? AND user_id = ?',
      )
      .get(guildId, userId) as {balance: number} | undefined;

    const owned = getInventoryItem(ctx, guildId, userId, itemId);
    if (owned !== null) {
      if (owned.role_status !== 'pending')
        throw new Error('shop item already owned');

      if (owned.role_id !== '') item.roleId = owned.role_id;
      return {
        item,
        points: {balance: balance?.balance ?? 0, earned: 0},
        rolePending: true,
      };
    }
    if (row.enabled !== 1) throw new Error('shop item is disabled');
    const currentBalance = balance?.balance ?? 0;
    if (currentBalance < item.price) throw new Error('insufficient points');

    ctx
      .prepare(
        `INSERT INTO user_inventory(guild_id, user_id, item_id, purchased_at, role_status, role_id)
         VALUES(?, ?, ?, ?, 'pending', ?)`,
      )
      .run(guildId, userId, itemId, ctx.now(), item.roleId);
    ctx
      .prepare(
        `INSERT INTO point_ledger(transaction_id, event_key, guild_id, user_id, delta, reason, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ctx.randomId('pt_'),
        `shop:${eventId}`,
        guildId,
        userId,
        -item.price,
        `shop purchase: ${itemId}`,
        ctx.now(),
      );
    ctx
      .prepare(
        'UPDATE point_accounts SET balance = balance - ? WHERE guild_id = ? AND user_id = ?',
      )
      .run(item.price, guildId, userId);
    const points: PointResult = {
      balance: currentBalance - item.price,
      earned: 0,
    };
    putStarFeatureAction(
      ctx,
      `shop:${eventId}`,
      JSON.stringify({
        item: {
          item_id: item.itemId,
          name: item.name,
          price: item.price,
          role_id: item.roleId,
        },
        points,
        role_pending: true,
      }),
    );
    return {item, points, rolePending: true};
  });
}

/**
 * ------------------
 * ロール付与完了の記録
 * ------------------
 * pending の所持行を fulfilled へ移す。既に fulfilled なら成功として何もしない。
 * 所持行自体が無ければ例外にし、付与済みでない異常状態も例外で知らせる。
 */
export function completeShopRoleGrant(
  ctx: DbContext,
  guildId: string,
  userId: string,
  itemId: string,
): void {
  if (guildId === '' || userId === '' || itemId === '') {
    throw new Error('guild_id, user_id and item_id are required');
  }
  const result = ctx
    .prepare(
      `UPDATE user_inventory SET role_status = 'fulfilled'
       WHERE guild_id = ? AND user_id = ? AND item_id = ? AND role_status = 'pending'`,
    )
    .run(guildId, userId, itemId);
  if (result.changes === 1) return;
  const owned = getInventoryItem(ctx, guildId, userId, itemId);
  if (owned === null) throw new Error('shop inventory not found');
  if (owned.role_status !== 'fulfilled') {
    throw new Error('shop inventory is not pending role fulfillment');
  }
}
