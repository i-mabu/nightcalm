import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openDatabase, type Store} from '../src/platform/database/index.js';
import {GuildSettings} from '../src/platform/guild-settings.js';
import {
  formatGameConfigSummary,
  gameConfigOf,
  resolveGameConfig,
  GAME_DEFAULTS,
} from '../src/domains/economy/game.js';

test('resolveGameConfig: 未保存なら初期値、保存分だけ上書きする', () => {
  assert.deepEqual(resolveGameConfig(null), GAME_DEFAULTS);
  assert.deepEqual(resolveGameConfig(undefined), GAME_DEFAULTS);
  const merged = resolveGameConfig({
    lottery_cost: 30,
    lottery_chance: 5,
    points_per_message: 'x',
  });
  assert.equal(merged.lottery_cost, 30);
  assert.equal(merged.lottery_chance, 5);

  assert.equal(merged.points_per_message, GAME_DEFAULTS.points_per_message);
  assert.equal(merged.daily_limit, GAME_DEFAULTS.daily_limit);
});

test('formatGameConfigSummary: 設定内容を単位付きで表示する', () => {
  assert.equal(
    formatGameConfigSummary({...GAME_DEFAULTS}),
    'ゲーム設定を保存しました。メッセージ1回: 1pt / クールダウン: 60秒 / 1日の上限: 50pt / 抽選: 10pt（当選確率: 20%、当選時の追加報酬: 50pt）。',
  );
});

test('gameConfigOf: GuildSettings 経由の往復', () => {
  const store = openDatabase({path: ':memory:'});
  try {
    const settings = new GuildSettings(store);
    assert.deepEqual(gameConfigOf(settings.getAll('g1')), GAME_DEFAULTS);
    settings.set('g1', 'game', {...GAME_DEFAULTS, daily_limit: 10});
    assert.equal(gameConfigOf(settings.getAll('g1')).daily_limit, 10);
  } finally {
    store.close();
  }
});

function openStore(randomValue: {value: number}): {
  store: Store;
  advanceMs: (ms: number) => void;
} {
  let current = new Date('2026-11-28T12:00:00.000Z');
  let idCounter = 0;
  const store = openDatabase({
    path: ':memory:',
    hooks: {
      clock: () => current,
      randomId: (prefix: string) => `${prefix}fixed-${++idCounter}`,
      randomInt: () => randomValue.value,
    },
  });
  return {
    store,
    advanceMs: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

test('報酬→残高→抽選（当選）→おみくじは1日1回', () => {
  const random = {value: 0};
  const {store, advanceMs} = openStore(random);
  try {
    const game = {...GAME_DEFAULTS};

    const earned = store.earnPoints({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'm1',
      points: game.points_per_message,
      cooldownSeconds: game.cooldown_seconds,
      dailyLimit: game.daily_limit,
    });
    assert.deepEqual(earned, {balance: 1, earned: 1});
    const again = store.earnPoints({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'm1',
      points: 1,
      cooldownSeconds: 60,
      dailyLimit: 50,
    });
    assert.equal(again.earned, 0);

    const cooled = store.earnPoints({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'm2',
      points: 1,
      cooldownSeconds: 60,
      dailyLimit: 50,
    });
    assert.equal(cooled.earned, 0);
    advanceMs(61_000);

    for (let i = 0; i < 20; i++) {
      store.earnPoints({
        guildId: 'g1',
        userId: 'u1',
        eventId: `bulk-${i}`,
        points: 1,
        cooldownSeconds: 0,
        dailyLimit: 50,
      });
    }
    assert.equal(store.getPointBalance('g1', 'u1'), 21);

    const lottery = store.drawLottery({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'l1',
      cost: game.lottery_cost,
      prize: game.lottery_prize,
      chance: game.lottery_chance,
    });
    assert.equal(lottery.won, true);
    assert.equal(lottery.points.balance, 61);

    const fortune = store.drawOmikuji({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'o1',
    });
    assert.equal(typeof fortune, 'string');
    assert.throws(
      () => store.drawOmikuji({guildId: 'g1', userId: 'u1', eventId: 'o2'}),
      /omikuji already drawn today/,
    );
  } finally {
    store.close();
  }
});

test('購入: 残高不足は例外、購入後は pending → 完了で確定する', () => {
  const random = {value: 0};
  const {store} = openStore(random);
  try {
    store.upsertShopItem('g1', {
      itemId: 'role-a',
      name: '特別ロール',
      price: 30,
      roleId: 'r1',
    });

    assert.throws(
      () =>
        store.buyShopItem({
          guildId: 'g1',
          userId: 'u9',
          itemId: 'role-a',
          eventId: 'b0',
        }),
      /insufficient points/,
    );
    store.earnPoints({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'seed',
      points: 50,
      cooldownSeconds: 0,
      dailyLimit: 50,
    });
    const bought = store.buyShopItem({
      guildId: 'g1',
      userId: 'u1',
      itemId: 'role-a',
      eventId: 'b1',
    });
    assert.equal(bought.rolePending, true);
    assert.equal(bought.points.balance, 20);

    const retry = store.buyShopItem({
      guildId: 'g1',
      userId: 'u1',
      itemId: 'role-a',
      eventId: 'b2',
    });
    assert.equal(retry.rolePending, true);
    assert.equal(retry.points.balance, 20);
    store.completeShopRoleGrant('g1', 'u1', 'role-a');
    assert.throws(
      () =>
        store.buyShopItem({
          guildId: 'g1',
          userId: 'u1',
          itemId: 'role-a',
          eventId: 'b3',
        }),
      /shop item already owned/,
    );

    assert.deepEqual(
      store.listShopItems('g1').map(item => item.itemId),
      ['role-a'],
    );
  } finally {
    store.close();
  }
});
