import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase, type Store} from '../src/platform/database/index.js';

interface Fixture {
  store: Store;
  dir: string;
  path: string;
  advanceMs: (ms: number) => void;
  setRandomInt: (value: number) => void;
  setRandomIdHook: (hook: ((prefix: string) => string) | null) => void;
  cleanup: () => void;
}

function openFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'nightcalm-rewrite-db-'));
  const path = join(dir, 'test.sqlite3');
  let current = new Date('2026-11-28T12:00:00.000Z');
  let idCounter = 0;
  let randomValue = 0;
  let randomIdHook: ((prefix: string) => string) | null = null;
  const store = openDatabase({
    path,
    hooks: {
      clock: () => current,
      randomId: (prefix: string) =>
        randomIdHook !== null
          ? randomIdHook(prefix)
          : `${prefix}test-${++idCounter}`,
      randomInt: () => randomValue,
    },
  });
  return {
    store,
    dir,
    path,
    advanceMs: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
    setRandomInt: (value: number) => {
      randomValue = value;
    },
    setRandomIdHook: hook => {
      randomIdHook = hook;
    },
    cleanup: () => {
      store.close();
      rmSync(dir, {recursive: true, force: true});
    },
  };
}

function fund(
  f: Fixture,
  guildId: string,
  userId: string,
  amount: number,
): void {
  f.store.adjustGamePoints({
    guildId,
    userId,
    eventId: `fund-${guildId}-${userId}-${amount}`,
    amount,
    reason: 'test funding',
  });
}

test('書き込み取引は読み取り前に書き込みロックを取る（BUSY_SNAPSHOT 回避）', () => {
  const f = openFixture();
  const other = openDatabase({path: f.path});
  try {
    other.raw.pragma('busy_timeout = 0');

    let otherWriteError: unknown = null;
    f.setRandomIdHook(prefix => {
      try {
        other.upsertGuild({guildId: 'g-other', name: 'other'});
      } catch (error) {
        otherWriteError = error;
      }
      return `${prefix}hooked`;
    });
    const result = f.store.earnPoints({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'ev-lock',
      points: 5,
      cooldownSeconds: 0,
      dailyLimit: 100,
    });
    assert.equal(result.earned, 5);
    assert.ok(otherWriteError instanceof Error);
    assert.match(otherWriteError.message, /locked|busy/i);
  } finally {
    other.close();
    f.cleanup();
  }
});

test('openDatabase は WAL と busy_timeout を設定し、未初期化 DB の migration 一覧は空', () => {
  const f = openFixture();
  try {
    assert.equal(f.store.raw.pragma('journal_mode', {simple: true}), 'wal');
    assert.equal(f.store.raw.pragma('busy_timeout', {simple: true}), 5000);
    assert.equal(f.store.appliedMigrations().length, 9);
  } finally {
    f.cleanup();
  }
  const dir = mkdtempSync(join(tmpdir(), 'nightcalm-rewrite-db-'));
  const unmigrated = openDatabase({
    path: join(dir, 'fresh.sqlite3'),
    migrate: false,
  });
  try {
    assert.deepEqual(unmigrated.appliedMigrations(), []);
  } finally {
    unmigrated.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('小数や NaN の金額は INTEGER 列へ入る前に弾かれる', () => {
  const f = openFixture();
  try {
    assert.throws(() =>
      f.store.earnPoints({
        guildId: 'g1',
        userId: 'u1',
        eventId: 'ev-float',
        points: 1.5,
        cooldownSeconds: 0,
        dailyLimit: 100,
      }),
    );
    fund(f, 'g1', 'u1', 100);
    assert.throws(() =>
      f.store.drawLottery({
        guildId: 'g1',
        userId: 'u1',
        eventId: 'lot-float',
        cost: 10.5,
        prize: 50,
        chance: 50,
      }),
    );
    assert.throws(() =>
      f.store.settleGame({
        guildId: 'g1',
        userId: 'u1',
        eventId: 'game-float',
        game: 'slots',
        outcome: 'win',
        delta: 2.5,
      }),
    );
    assert.throws(() =>
      f.store.upsertShopItem('g1', {
        itemId: 'item-1',
        name: 'x',
        price: 9.9,
        roleId: 'r1',
      }),
    );
    assert.throws(() => f.store.setSiteNotifyCursor('application', Number.NaN));
    assert.throws(() => f.store.setSiteNotifyCursor('application', -1));
    assert.equal(f.store.getPointBalance('g1', 'u1'), 100);
  } finally {
    f.cleanup();
  }
});

test('負数の limit は無制限にならず最小件数へ丸められる', () => {
  const f = openFixture();
  try {
    for (let i = 0; i < 3; i++) {
      f.store.adjustGamePoints({
        guildId: 'g1',
        userId: 'u1',
        eventId: `adj-${i}`,
        amount: 1,
        reason: 'x',
      });
    }
    assert.equal(f.store.listPointLedger('g1', 'u1', -1).length, 1);
    f.store.appendAuditLog({actor: 'a', action: 'x'});
    f.store.appendAuditLog({actor: 'a', action: 'y'});
    assert.equal(f.store.listAuditLogs(-5).length, 1);
    f.store.recordInviteJoin({
      id: 'j1',
      guildId: 'g1',
      memberId: 'm1',
      code: null,
      inviterId: null,
      joinedAt: 1000,
      leftAt: null,
    });
    f.store.recordInviteJoin({
      id: 'j2',
      guildId: 'g1',
      memberId: 'm2',
      code: null,
      inviterId: null,
      joinedAt: 2000,
      leftAt: null,
    });
    assert.equal(f.store.recentInviteJoins('g1', -1).length, 1);
  } finally {
    f.cleanup();
  }
});

test('サイト通知カーソルは後退しない', () => {
  const f = openFixture();
  try {
    f.store.setSiteNotifyCursor('application', 42);
    f.store.setSiteNotifyCursor('application', 10);
    assert.equal(f.store.getSiteNotifyCursor('application'), 42);
    f.store.setSiteNotifyCursor('application', 43);
    assert.equal(f.store.getSiteNotifyCursor('application'), 43);
  } finally {
    f.cleanup();
  }
});

test('同じ eventId を別ユーザーが再利用しても他人の結果を返さない', () => {
  const f = openFixture();
  try {
    fund(f, 'g1', 'u1', 100);
    fund(f, 'g1', 'u2', 100);
    const first = f.store.drawLottery({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'shared-event',
      cost: 10,
      prize: 50,
      chance: 100,
    });
    assert.equal(first.won, true);

    assert.deepEqual(
      f.store.drawLottery({
        guildId: 'g1',
        userId: 'u1',
        eventId: 'shared-event',
        cost: 10,
        prize: 50,
        chance: 100,
      }),
      first,
    );

    assert.throws(
      () =>
        f.store.drawLottery({
          guildId: 'g1',
          userId: 'u2',
          eventId: 'shared-event',
          cost: 10,
          prize: 50,
          chance: 100,
        }),
      /another guild or user/,
    );
    assert.equal(f.store.getPointBalance('g1', 'u2'), 100);
  } finally {
    f.cleanup();
  }
});

test('壊れた保存済み結果は型キャストで素通りせず例外になる', () => {
  const f = openFixture();
  try {
    fund(f, 'g1', 'u1', 100);
    f.store.raw
      .prepare(
        'INSERT INTO star_feature_actions(event_key, result_json, created_at) VALUES(?, ?, ?)',
      )
      .run(
        'lottery:broken',
        '{"points":{"balance":"many"}}',
        '2026-11-28T12:00:00.000000000Z',
      );
    assert.throws(
      () =>
        f.store.drawLottery({
          guildId: 'g1',
          userId: 'u1',
          eventId: 'broken',
          cost: 10,
          prize: 50,
          chance: 50,
        }),
      /stored lottery result/,
    );
  } finally {
    f.cleanup();
  }
});

test('ゲーム名の検証と LIKE ワイルドカードの無効化、統計の整合', () => {
  const f = openFixture();
  try {
    fund(f, 'g1', 'u1', 100);
    assert.throws(() =>
      f.store.settleGame({
        guildId: 'g1',
        userId: 'u1',
        eventId: 'bad-game',
        game: 'slots2',
        outcome: 'win',
        delta: 1,
      }),
    );
    f.store.settleGame({
      guildId: 'g1',
      userId: 'u1',
      eventId: 'ok-game',
      game: 'slots',
      outcome: 'win',
      delta: 5,
    });

    assert.equal(f.store.listGameLedger('g1', {game: '%'}).length, 0);
    assert.equal(f.store.listGameLedger('g1', {game: 'slots'}).length, 1);

    f.store.raw
      .prepare(
        `INSERT INTO point_ledger(transaction_id, event_key, guild_id, user_id, delta, reason, created_at)
         VALUES('pt-malformed', 'malformed', 'g1', 'u1', 7, 'game:slots:unknown', ?)`,
      )
      .run('2026-11-28T12:00:00.000000000Z');
    const stats = f.store.getGameStats('g1');
    assert.equal(stats.total.games, 1);
    assert.equal(stats.byGame[0]?.games, 1);
    const ranking = f.store.getGameRanking('g1', 10);
    assert.equal(ranking[0]?.userId, 'u1');
    assert.equal(ranking[0]?.wins, 1);
    assert.equal(ranking[0]?.games, 1);
  } finally {
    f.cleanup();
  }
});

test('許可ギルド追加は重複・ブロック中でも例外にせず false を返す', () => {
  const f = openFixture();
  try {
    assert.equal(f.store.addAllowedGuild('g1', 'owner'), true);
    assert.equal(f.store.addAllowedGuild('g1', 'owner'), false);
    f.store.blockGuild('g2', 'reason', 'owner');
    assert.equal(f.store.addAllowedGuild('g2', 'owner'), false);
    assert.equal(f.store.isAllowedGuild('g2'), false);
    assert.throws(() => f.store.addAllowedGuild('', 'owner'));
    assert.throws(() => f.store.blockGuild('', 'reason', 'owner'));
  } finally {
    f.cleanup();
  }
});

test('専用招待リンクは1人1件に保たれる', () => {
  const f = openFixture();
  try {
    f.store.addInviteLink({
      guildId: 'g1',
      code: 'aaa',
      ownerId: 'u1',
      channelId: 'c1',
      createdAt: 1000,
    });
    f.store.addInviteLink({
      guildId: 'g1',
      code: 'bbb',
      ownerId: 'u1',
      channelId: 'c1',
      createdAt: 2000,
    });
    assert.equal(f.store.listInviteLinks('g1').length, 1);
    assert.equal(f.store.getInviteLinkByOwner('g1', 'u1')?.code, 'bbb');
    assert.equal(f.store.getInviteLinkByCode('g1', 'aaa'), null);
    assert.throws(() =>
      f.store.recordInviteJoin({
        id: 'j-bad',
        guildId: 'g1',
        memberId: 'm1',
        code: null,
        inviterId: null,
        joinedAt: 2000,
        leftAt: 1000,
      }),
    );
  } finally {
    f.cleanup();
  }
});

test('読み上げ設定の null JSON を弾き、辞書削除で revision が進む', () => {
  const f = openFixture();
  try {
    assert.throws(
      () => f.store.putReadAloudSettings('global', 'global', 'null', 'actor'),
      /読み上げ設定の形式が不正です/,
    );
    assert.throws(() =>
      f.store.putReadAloudSettings('global', 'global', '[1,2]', 'actor'),
    );
    f.store.putDictionaryEntry({
      scope: 'global',
      scopeId: 'global',
      word: '夜凪',
      reading: 'よなぎ',
      actor: 'actor',
    });
    const before = f.store.getDictionary('global', 'global')?.revision ?? 0;
    f.store.deleteDictionaryEntry('global', 'global', '夜凪');
    const after = f.store.getDictionary('global', 'global')?.revision ?? 0;
    assert.equal(after, before + 1);
    assert.throws(
      () => f.store.deleteDictionaryEntry('bogus', 'x', '夜凪'),
      /設定の対象が不正です/,
    );
  } finally {
    f.cleanup();
  }
});

test('recordDispatch は Bot 不一致と壊れた payload を弾く', () => {
  const f = openFixture();
  try {
    const session = {
      botId: 'general',
      sessionId: 's1',
      resumeGatewayUrl: '',
      lastSequence: 1,
      botUserId: 'bot-1',
    };
    const event = {
      eventId: 'ev-1',
      correlationId: 'c1',
      botId: 'other',
      sessionId: 's1',
      sequence: 1,
      eventType: 'MESSAGE_CREATE',
      orderingKey: 'k1',
      occurredAt: '2026-11-28T12:00:00.000000000Z',
      botUserId: 'bot-1',
      payloadJson: '{}',
    };
    assert.throws(
      () => f.store.recordDispatch(session, event),
      /does not match/,
    );
    assert.throws(
      () =>
        f.store.recordDispatch(session, {
          ...event,
          botId: 'general',
          payloadJson: '{',
        }),
      /valid JSON/,
    );
    assert.equal(f.store.listEventInbox('general').length, 0);
  } finally {
    f.cleanup();
  }
});

test('同一 received_at のイベントも順序を守って claim される', () => {
  const f = openFixture();
  try {
    const session = {
      botId: 'general',
      sessionId: 's1',
      resumeGatewayUrl: '',
      lastSequence: 1,
      botUserId: 'bot-1',
    };
    const makeEvent = (eventId: string) => ({
      eventId,
      correlationId: 'c1',
      botId: 'general',
      sessionId: 's1',
      sequence: 1,
      eventType: 'MESSAGE_CREATE',
      orderingKey: 'same-key',
      occurredAt: '2026-11-28T12:00:00.000000000Z',
      botUserId: 'bot-1',
      payloadJson: '{}',
    });

    f.store.recordDispatch(session, makeEvent('ev-b'));
    f.store.recordDispatch(session, makeEvent('ev-a'));
    const first = f.store.claimEvent({
      botId: 'general',
      instanceId: 'w1',
      leaseSeconds: 30,
      maxAttempts: 3,
    });
    assert.equal(first?.event.event_id, 'ev-a');

    assert.equal(
      f.store.claimEvent({
        botId: 'general',
        instanceId: 'w1',
        leaseSeconds: 30,
        maxAttempts: 3,
      }),
      null,
    );
    f.store.ackEvent('general', 'ev-a', first?.leaseToken ?? '');
    const second = f.store.claimEvent({
      botId: 'general',
      instanceId: 'w1',
      leaseSeconds: 30,
      maxAttempts: 3,
    });
    assert.equal(second?.event.event_id, 'ev-b');
    assert.throws(() =>
      f.store.claimEvent({
        botId: 'general',
        instanceId: 'w1',
        leaseSeconds: 0,
        maxAttempts: 3,
      }),
    );
  } finally {
    f.cleanup();
  }
});

test('操作記録は別 Bot / 別操作で上書きできない', () => {
  const f = openFixture();
  try {
    f.store.upsertBot({botId: 'general', displayName: 'general'});
    f.store.upsertBot({botId: 'backstage', displayName: 'backstage'});
    assert.equal(f.store.createOperation('op-1', 'general', 'send'), true);
    f.store.updateOperation({
      id: 'op-1',
      botId: 'general',
      operation: 'send',
      status: 'succeeded',
      responseRef: 'm1',
      errorMessage: '',
    });
    assert.throws(
      () =>
        f.store.updateOperation({
          id: 'op-1',
          botId: 'backstage',
          operation: 'send',
          status: 'failed',
          responseRef: '',
          errorMessage: 'x',
        }),
      /another bot or operation/,
    );
    assert.equal(
      f.store.getOperationResult('op-1', 'general', 'send')?.status,
      'succeeded',
    );
  } finally {
    f.cleanup();
  }
});

test('保持期限の掃除はバッチ境界を超えても全件処理し本文を消す', () => {
  const f = openFixture();
  try {
    f.store.upsertBot({botId: 'general', displayName: 'general'});
    const insert = f.store.raw.prepare(
      `INSERT INTO event_inbox(event_id, correlation_id, bot_id, session_id, sequence,
         event_type, ordering_key, occurred_at, received_at, payload_json, status)
       VALUES(?, 'c1', 'general', 's1', 1, 'MESSAGE_CREATE', 'k', ?, ?, '{"secret":1}', 'pending')`,
    );
    const old = '2026-11-20T12:00:00.000000000Z';
    f.store.raw.transaction(() => {
      for (let i = 0; i < 1100; i++) insert.run(`ev-old-${i}`, old, old);
    })();
    assert.equal(f.store.pruneExpiredEvents(24), 1100);
    assert.equal(f.store.listEventInbox('general').length, 0);
    const letters = f.store.listEventDeadLetters('general', 2000);
    assert.equal(letters.length, 1100);
    assert.ok(letters.every(letter => letter.payload_json === '{}'));
    assert.throws(() => f.store.pruneExpiredEvents(Number.NaN));
  } finally {
    f.cleanup();
  }
});

test('範囲外の乱数を返すフックは抽選結果に漏れない', () => {
  const f = openFixture();
  try {
    f.setRandomInt(99);
    assert.throws(
      () =>
        f.store.drawOmikuji({guildId: 'g1', userId: 'u1', eventId: 'omi-1'}),
      /out of range/,
    );
  } finally {
    f.cleanup();
  }
});
