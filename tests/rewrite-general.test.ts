import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolveGameConfig, GAME_DEFAULTS} from '../src/domains/economy/game.js';
import {
  gamePoints,
  playDice,
  playRps,
  playSlots,
} from '../src/domains/economy/games.js';
import {computeRanking, findUsedInvite} from '../src/domains/invite/invite.js';
import {inviteUrl} from '../src/domains/invite/invite-embeds.js';
import {normalizeLlamaBaseUrl} from '../src/surfaces/general/ai.js';
import {
  buildTranscriptLines,
  chunkTranscript,
  openTicketChannel,
} from '../src/surfaces/general/tickets.js';
import {
  GameSessionStore,
  newSessionBase,
} from '../src/surfaces/general/games-session.js';
import {auditAdminAction} from '../src/surfaces/shared/audit.js';
import {setLogSink} from '../src/platform/logger.js';
import {KeyedMutex} from '../src/surfaces/shared/keyed-mutex.js';
import {replyEphemeral} from '../src/surfaces/shared/reply.js';
import {formatMemberMessage} from '../src/surfaces/shared/shared.js';
import {GuildState} from '../src/surfaces/shared/state.js';
import {InviteTracker} from '../src/surfaces/shared/invite-tracker.js';
import type {GuildDeps} from '../src/surfaces/shared/deps.js';

test('resolveGameConfig: 範囲外・小数の保存値を丸める', () => {
  const config = resolveGameConfig({
    points_per_message: 1.9,
    cooldown_seconds: -5,
    daily_limit: 10 ** 9,
    lottery_cost: -10,
    lottery_prize: Number.NaN,
    lottery_chance: 250,
  });
  assert.equal(config.points_per_message, 1);
  assert.equal(config.cooldown_seconds, 0);
  assert.equal(config.daily_limit, 100000);
  assert.equal(config.lottery_cost, 1);
  assert.equal(config.lottery_prize, GAME_DEFAULTS.lottery_prize);
  assert.equal(config.lottery_chance, 100);
  assert.deepEqual(resolveGameConfig([1, 2, 3]), GAME_DEFAULTS);
});

test('乱数が範囲外でもゲーム結果が壊れない', () => {
  assert.deepEqual(
    playDice(() => 1),
    {player: 6, bot: 6, result: 'draw'},
  );
  assert.deepEqual(
    playDice(() => -1),
    {player: 1, bot: 1, result: 'draw'},
  );
  assert.equal(playSlots(() => Number.NaN).reels.length, 3);
  assert.throws(() => playRps('lizard' as never), /unknown rps choice/);
  assert.throws(
    () => gamePoints('constructor' as never, 'win'),
    /unknown result/,
  );
});

test('computeRanking: limit の異常値を丸め、集計が一致する', () => {
  const joins = [
    {
      id: '1',
      guildId: 'g',
      memberId: 'm1',
      code: 'a',
      inviterId: 'u1',
      joinedAt: 1,
      leftAt: null,
    },
    {
      id: '2',
      guildId: 'g',
      memberId: 'm2',
      code: 'a',
      inviterId: 'u1',
      joinedAt: 2,
      leftAt: 3,
    },
    {
      id: '3',
      guildId: 'g',
      memberId: 'm3',
      code: 'b',
      inviterId: 'u2',
      joinedAt: 4,
      leftAt: null,
    },
    {
      id: '4',
      guildId: 'x',
      memberId: 'm4',
      code: 'b',
      inviterId: 'u2',
      joinedAt: 5,
      leftAt: null,
    },
  ];
  assert.deepEqual(computeRanking(joins, 'g', -1), []);
  assert.deepEqual(computeRanking(joins, 'g', 10), [
    {userId: 'u1', total: 2, active: 1, left: 1},
    {userId: 'u2', total: 1, active: 1, left: 0},
  ]);
});

test('findUsedInvite: 壊れた使用回数は判定材料にしない', () => {
  const before = new Map([
    ['a', {code: 'a', uses: 1, inviterId: 'u1', channelId: null}],
  ]);
  const after = new Map([
    ['a', {code: 'a', uses: Number.NaN, inviterId: 'u1', channelId: null}],
    ['b', {code: 'b', uses: -3, inviterId: 'u2', channelId: null}],
  ]);
  assert.equal(findUsedInvite(before, after), null);
  assert.equal(inviteUrl('a/b]c'), 'https://discord.gg/a%2Fb%5Dc');
});

test('formatMemberMessage: ユーザー名の placeholder を再置換しない', () => {
  const text = formatMemberMessage(
    '{username} が {server} に参加',
    '42',
    '{server}{user}',
    '本鯖',
  );
  assert.equal(text, '{server}{user} が 本鯖 に参加');
});

test('replyEphemeral: メンションを全抑制して応答する', async () => {
  let payload: Record<string, unknown> | undefined;
  const interaction = {
    reply: async (arg: Record<string, unknown>) => {
      payload = arg;
    },
  };
  await replyEphemeral(interaction as never, '@everyone 商品');
  assert.deepEqual(payload?.allowedMentions, {parse: []});
});

test('normalizeLlamaBaseUrl: 末尾スラッシュと不正スキームを処理する', () => {
  assert.equal(
    normalizeLlamaBaseUrl('http://localhost:8080///'),
    'http://localhost:8080',
  );
  assert.throws(() => normalizeLlamaBaseUrl('file:///etc/passwd'), /http\(s\)/);
  assert.throws(() => normalizeLlamaBaseUrl('not a url'), /valid URL/);
});

test('auditAdminAction: fields で中核項目を上書きできない', () => {
  const lines: string[] = [];
  setLogSink({write: line => lines.push(line)});
  try {
    auditAdminAction({
      action: 'owner.allow_add',
      actorId: 'owner1',
      fields: {action: 'spoofed', actor_id: 'someone', amount: 5},
    });
  } finally {
    setLogSink(null);
  }
  const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.equal(entry.action, 'owner.allow_add');
  assert.equal(entry.actor_id, 'owner1');
  assert.equal(entry.amount, 5);
});

test('GuildState: forgetMember と表示名キャッシュの上限', () => {
  const state = new GuildState();
  state.setMemberName('g', 'u1', '名前');
  state.memberRoles.set(GuildState.key('g', 'u1'), new Set(['r1']));
  state.voiceChannels.set(GuildState.key('g', 'u1'), 'vc1');
  state.forgetMember('g', 'u1');
  assert.equal(state.memberNames.size, 0);
  assert.equal(state.memberRoles.size, 0);
  assert.equal(state.voiceChannels.size, 0);
});

test('KeyedMutex: 同じキーは直列、失敗しても後続が走る', async () => {
  const mutex = new KeyedMutex();
  const order: string[] = [];
  const slow = mutex.run('k', async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
    order.push('slow');
    throw new Error('boom');
  });
  const next = mutex.run('k', async () => {
    order.push('next');
    return 42;
  });
  await assert.rejects(slow, /boom/);
  assert.equal(await next, 42);
  assert.deepEqual(order, ['slow', 'next']);
  assert.equal(mutex.size, 0);
});

test('GameSessionStore: 上限で古いものを追い出し、期限切れは返さない', () => {
  const store = new GameSessionStore(2);
  store.put('m1', {kind: 'menu', ...newSessionBase('u1', 'g')});
  store.put('m2', {kind: 'menu', ...newSessionBase('u2', 'g')});
  store.put('m3', {kind: 'menu', ...newSessionBase('u3', 'g')});
  assert.equal(store.size, 2);
  assert.equal(store.get('m1'), null);
  assert.equal(store.get('m3')?.userId, 'u3');
  store.put('old', {
    kind: 'menu',
    userId: 'u9',
    guildId: 'g',
    expiresAt: Date.now() - 1,
  });
  assert.equal(store.get('old'), null);
  store.delete('m2');
  store.delete('m3');
});

test('chunkTranscript: サロゲートペアを割らず、不正 size でも止まる', () => {
  const chunks = chunkTranscript('😀'.repeat(10), 5);
  for (const chunk of chunks) assert.ok(chunk.length <= 5);
  assert.equal(chunks.join(''), '😀'.repeat(10));
  assert.deepEqual(chunkTranscript('abc', 0), ['a', 'b', 'c']);
  const lines = buildTranscriptLines([
    {timestamp: 't', authorName: '悪意\n[偽造] 運営', content: '本文'},
  ]);
  assert.equal(lines[0], '[t] 悪意 [偽造] 運営: 本文');
});

test('openTicketChannel: 同時開設でもチャンネルは1件だけ作る', async () => {
  let created = 0;
  const settingsData = new Map<string, unknown>([
    ['ticket.config', {category_id: 'cat1', staff_role_id: 'role1'}],
  ]);
  const guild = {
    channels: {
      create: async () => {
        created++;
        await new Promise(resolve => setTimeout(resolve, 10));
        return {id: `ch${created}`};
      },
    },
  };
  const deps = {
    settings: {
      getAll: () => new Map(settingsData),
      set: (_guildId: string, key: string, value: unknown) =>
        settingsData.set(key, value),
    },
    state: new GuildState(),
    client: {
      guilds: {cache: new Map([['g1', guild]]), fetch: async () => guild},
      channels: {
        fetch: async () => ({
          type: 0,
          isTextBased: () => true,
          isDMBased: () => false,
          send: async () => ({id: 'msg1'}),
        }),
      },
    },
  } as unknown as GuildDeps;
  const [first, second] = await Promise.all([
    openTicketChannel(deps, 'g1', 'u1', 'general', 'e1'),
    openTicketChannel(deps, 'g1', 'u1', 'general', 'e2'),
  ]);
  assert.equal(created, 1);
  assert.equal(first.channelId, 'ch1');
  assert.equal(second.channelId, 'ch1');
});

test('InviteTracker: 同時参加を直列化し、重複参加を二重記録しない', async () => {
  const joins: {
    memberId: string;
    code: string | null;
    leftAt: number | null;
  }[] = [];
  let uses = 0;
  const invite = () => ({
    code: 'abc',
    uses,
    inviterId: 'inviter1',
    channelId: 'c1',
  });
  const guild = {
    id: 'g1',
    invites: {
      fetch: async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        const snapshot = new Map([['abc', invite()]]);
        return Object.assign(snapshot, {
          values: snapshot.values.bind(snapshot),
        });
      },
    },
  };
  const deps = {
    store: {
      isAllowedGuild: () => true,
      listInviteLinks: () => [],
      removeInviteLink: () => true,
      listInviteJoins: () =>
        joins.map((join, i) => ({
          id: String(i),
          guildId: 'g1',
          memberId: join.memberId,
          code: join.code,
          inviterId: 'inviter1',
          joinedAt: 1,
          leftAt: join.leftAt,
        })),
      hasOpenInviteJoin: (_guildId: string, memberId: string) =>
        joins.some(join => join.memberId === memberId && join.leftAt === null),
      inviteStats: () => ({total: 0, active: 0, left: 0}),
      recordInviteJoin: (join: {memberId: string; code: string | null}) => {
        joins.push({memberId: join.memberId, code: join.code, leftAt: null});
      },
      closeInviteJoin: () => null,
      getInviteLinkByCode: () => null,
    },
    settings: {getAll: () => new Map(), get: () => ''},
    client: {user: {id: 'bot1'}},
  } as unknown as GuildDeps;
  const tracker = new InviteTracker(deps);
  await tracker.syncGuild(guild as never);
  uses = 1;
  const member = {id: 'm1', guild};
  await Promise.all([
    tracker.handleMemberAdd(member as never),
    tracker.handleMemberAdd(member as never),
  ]);
  assert.equal(joins.length, 1);
  assert.equal(joins[0]?.code, 'abc');
});
