import assert from 'node:assert/strict';
import {test} from 'node:test';
import {GuildSettings} from '../src/platform/guild-settings.js';
import {
  HeartbeatSender,
  sendHeartbeat,
} from '../src/surfaces/notify/heartbeat.js';
import {
  fetchSiteContactsPage,
  postSiteContactTicket,
  shouldNotifySiteItem,
  type SiteContactItem,
} from '../src/surfaces/notify/site-notify.js';
import {
  CONTACT_INTAKE_MAX_ATTEMPTS,
  formatContactTicketMessages,
  pollContactIntake,
  type ContactIntakeDeps,
} from '../src/surfaces/general/contact-intake.js';
import {
  canUseStaffOperation,
  memberRoleIds,
  requiredStaffRank,
  saveStaffRoleConfig,
  staffRankOf,
  staffRoleConfigOf,
} from '../src/surfaces/shared/staff-roles.js';

const GUILD = '100000000000000001';

function fakeSettings(): GuildSettings {
  const rows = new Map<string, Map<string, string>>();
  const store = {
    getGuildFeatureSettings(guildId: string) {
      return rows.get(guildId) ?? new Map<string, string>();
    },
    setGuildFeatureSetting(guildId: string, key: string, value: string) {
      const map = rows.get(guildId) ?? new Map<string, string>();
      map.set(key, value);
      rows.set(guildId, map);
    },
    deleteGuildFeatureSetting(guildId: string, key: string) {
      rows.get(guildId)?.delete(key);
    },
  };
  return new GuildSettings(store as never);
}

function fakeInteraction(roleIds: string[], bitfield = 0n): never {
  return {
    memberPermissions: {bitfield},
    member: {roles: roleIds},
  } as never;
}

test('staff roles: 未登録の間は ManageGuild / Administrator だけが管理操作できる', () => {
  const settings = fakeSettings();
  assert.equal(staffRoleConfigOf(settings, GUILD), null);
  assert.equal(
    canUseStaffOperation(settings, GUILD, fakeInteraction([]), 1),
    false,
  );
  assert.equal(
    canUseStaffOperation(settings, GUILD, fakeInteraction([], 32n), 4),
    true,
  );
  assert.equal(
    canUseStaffOperation(settings, GUILD, fakeInteraction([], 8n), 4),
    true,
  );
});

test('staff roles: 登録後は配分の格付けで判定し、上位は下位を含む', () => {
  const settings = fakeSettings();
  saveStaffRoleConfig(settings, GUILD, {
    tsukishu: 'r-tsukishu',
    kinji: 'r-kinji',
    tsukiji: 'r-tsukiji',
    yoimori: 'r-yoimori',
    yaji: 'r-yaji',
    yaei: 'r-yaei',
  });
  const can = (roles: string[], rank: number, bitfield = 0n) =>
    canUseStaffOperation(
      settings,
      GUILD,
      fakeInteraction(roles, bitfield),
      rank,
    );
  // 夜衛は rank1 のみ
  assert.equal(can(['r-yaei'], 1), true);
  assert.equal(can(['r-yaei'], 2), false);
  assert.equal(can(['r-yaei'], 3), false);
  assert.equal(can(['r-yaei'], 4), false);
  // 夜司は rank2 まで
  assert.equal(can(['r-yaji'], 1), true);
  assert.equal(can(['r-yaji'], 2), true);
  assert.equal(can(['r-yaji'], 3), false);
  // 宵守・月司は rank3 まで
  assert.equal(can(['r-yoimori'], 3), true);
  assert.equal(can(['r-tsukiji'], 3), true);
  assert.equal(can(['r-yoimori'], 4), false);
  // 近侍・月主は全部
  assert.equal(can(['r-kinji'], 4), true);
  assert.equal(can(['r-tsukishu'], 4), true);
  // 役職なしでも ManageGuild は全部
  assert.equal(can([], 4, 32n), true);
  // 無関係なロールは不可
  assert.equal(can(['r-other'], 1), false);
});

test('staff roles: 部分登録では未登録役職は許可されず、clear で従来判定へ戻る', () => {
  const settings = fakeSettings();
  saveStaffRoleConfig(settings, GUILD, {yaei: 'r-yaei'});
  assert.equal(staffRankOf(staffRoleConfigOf(settings, GUILD), ['r-yaei']), 1);
  assert.equal(
    canUseStaffOperation(settings, GUILD, fakeInteraction(['r-yaei']), 2),
    false,
  );
  saveStaffRoleConfig(settings, GUILD, {});
  assert.equal(staffRoleConfigOf(settings, GUILD), null);
  assert.equal(
    canUseStaffOperation(settings, GUILD, fakeInteraction(['r-yaei']), 1),
    false,
  );
});

test('staff roles: GuildMember 形式の保持ロールも取り出せる', () => {
  const interaction = {
    member: {
      roles: {
        cache: new Map([
          ['r-yaei', {}],
          ['r-x', {}],
        ]),
      },
    },
  } as never;
  assert.deepEqual(memberRoleIds(interaction), ['r-yaei', 'r-x']);
});

test('staff roles: コマンド配分表が決定どおり', () => {
  // 夜衛（rank1）
  assert.equal(requiredStaffRank('sticky', 'set'), 1);
  assert.equal(requiredStaffRank('invite', 'recent'), 1);
  assert.equal(requiredStaffRank('game-logs', ''), 1);
  assert.equal(requiredStaffRank('game-stats', ''), 1);
  assert.equal(requiredStaffRank('blacklist', 'add'), 1);
  assert.equal(requiredStaffRank('blacklist', 'remove'), 1);
  // 文字起こしは開始・停止・状態ともメンバー全員
  assert.equal(requiredStaffRank('transcribe', 'start'), null);
  assert.equal(requiredStaffRank('transcribe', 'stop'), null);
  assert.equal(requiredStaffRank('transcribe', 'status'), null);
  // 夜司（rank2）
  assert.equal(requiredStaffRank('tsukigakure', 'room'), 2);
  assert.equal(requiredStaffRank('tsukigakure', 'vc'), 2);
  // 宵守・月司（rank3）
  assert.equal(requiredStaffRank('game-points', ''), 3);
  // 近侍・月主のみ（rank4）＝設定変更全部
  for (const [name, sub] of [
    ['staff-roles', 'set'],
    ['staff-roles', 'clear'],
    ['ticket', 'panel'],
    ['tsukigakure', 'panel'],
    ['invite', 'panel'],
    ['welcome', 'set'],
    ['goodbye', 'set'],
    ['autorole', 'add'],
    ['role-panel', ''],
    ['logs', 'set'],
    ['vc-auto', 'set'],
    ['game-config', ''],
    ['shop', 'add'],
    ['guild-config', 'set'],
    ['dictionary', 'add'],
  ] as const) {
    assert.equal(requiredStaffRank(name, sub), 4, `${name} ${sub}`);
  }
  // 一般メンバー向けは対象外
  for (const name of ['ping', 'omikuji', 'points', 'recruit', 'ai']) {
    assert.equal(requiredStaffRank(name, ''), null, name);
  }
  assert.equal(requiredStaffRank('ticket', 'close'), null);
  assert.equal(requiredStaffRank('shop', 'list'), null);
  assert.equal(requiredStaffRank('invite', 'stats'), null);
  // 読み上げ系は実挙動どおり配分表にも載せる（共通化しても締め出さない）
  for (const name of ['join', 'leave', 'say', 'speakers']) {
    assert.equal(requiredStaffRank(name, ''), null, name);
  }
  for (const sub of ['show', 'set', 'reset']) {
    assert.equal(requiredStaffRank('config', sub), null, `config ${sub}`);
  }
  assert.equal(requiredStaffRank('guild-config', 'show'), null);
  assert.equal(requiredStaffRank('guild-config', 'reset'), 4);
  // 辞書は自分用が全員可、サーバー用の登録・削除だけ近侍・月主
  for (const sub of ['add', 'remove']) {
    assert.equal(requiredStaffRank('dictionary', sub, 'user'), null);
    assert.equal(requiredStaffRank('dictionary', sub, 'guild'), 4);
    assert.equal(requiredStaffRank('dictionary', sub), 4);
  }
  assert.equal(requiredStaffRank('dictionary', 'list', 'user'), null);
  assert.equal(requiredStaffRank('dictionary', 'list', 'guild'), null);
});

test('heartbeat: 未設定なら無効で送信しない', async () => {
  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    return new Response(null, {status: 200});
  }) as typeof fetch;
  for (const [baseUrl, secret] of [
    [null, 's'],
    ['https://example.com', null],
    [null, null],
  ] as const) {
    const sender = new HeartbeatSender({
      botId: 'general',
      baseUrl,
      secret,
      isReady: () => true,
      fetchFn,
    });
    assert.equal(sender.enabled, false);
    sender.start();
    await sender.tick();
    sender.stop();
  }
  assert.equal(calls, 0);
});

test('heartbeat: Ready 中だけ正しい宛先・認証・本文で送る', async () => {
  const seen: Array<{url: string; init: RequestInit}> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({url, init});
    return new Response(null, {status: 200});
  }) as unknown as typeof fetch;
  let ready = false;
  const sender = new HeartbeatSender({
    botId: 'read_aloud_a',
    baseUrl: 'https://example.com/',
    secret: 'hb-secret',
    isReady: () => ready,
    fetchFn,
  });
  await sender.tick();
  assert.equal(seen.length, 0);
  ready = true;
  await sender.tick();
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.url, 'https://example.com/api/integration/heartbeat');
  assert.equal(seen[0]!.init.method, 'POST');
  assert.equal(
    (seen[0]!.init.headers as Record<string, string>).authorization,
    'Bearer hb-secret',
  );
  assert.deepEqual(JSON.parse(seen[0]!.init.body as string), {
    bot: 'read_aloud_a',
  });
});

test('heartbeat: 送信失敗でも例外を投げず、次回に回復できる', async () => {
  let fail = true;
  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    if (fail) throw new Error('network down');
    return new Response(null, {status: 500});
  }) as unknown as typeof fetch;
  const sender = new HeartbeatSender({
    botId: 'tsuyu',
    baseUrl: 'https://example.com',
    secret: 's',
    isReady: () => true,
    fetchFn,
  });
  await sender.tick();
  fail = false;
  await sender.tick();
  assert.equal(calls, 2);
  await assert.rejects(
    sendHeartbeat('https://example.com', 's', 'tsuyu', fetchFn),
    /HTTP 500/,
  );
});

function contact(partial: Partial<SiteContactItem>): SiteContactItem {
  return {
    id: 1,
    number: 'C-0001',
    discordId: '200000000000000001',
    displayName: '呼び名',
    category: '一般',
    subject: '件名',
    body: '本文です。',
    wantsReply: true,
    createdAt: '2026-12-23T00:00:00.000Z',
    ticketChannelId: null,
    ...partial,
  };
}

function intakeDeps(
  items: SiteContactItem[],
  latestId: number,
  overrides: Partial<ContactIntakeDeps> = {},
) {
  const state = {
    cursor: null as number | null,
    opened: [] as number[],
    posted: [] as Array<{channelId: string; contactId: number}>,
    written: [] as Array<{contactId: number; channelId: string}>,
    alerts: [] as number[],
  };
  const deps: ContactIntakeDeps = {
    fetchPage: async () => ({items, latestId}),
    getCursor: () => state.cursor,
    setCursor: lastId => {
      state.cursor = Math.max(state.cursor ?? 0, lastId);
      if (lastId < (state.cursor ?? 0)) state.cursor = lastId;
    },
    openTicket: async item => {
      state.opened.push(item.id);
      return `ch-${item.id}`;
    },
    postToTicket: async (channelId, item) => {
      state.posted.push({channelId, contactId: item.id});
    },
    writeBack: async (contactId, channelId) => {
      state.written.push({contactId, channelId});
    },
    alert: async item => {
      state.alerts.push(item.id);
    },
    ...overrides,
  };
  return {deps, state};
}

test('contact intake: 初回はカーソル初期化のみで過去分を取り込まない', async () => {
  const {deps, state} = intakeDeps([contact({id: 3})], 3);
  const outcome = await pollContactIntake(deps, new Map());
  assert.equal(outcome.initialized, true);
  assert.equal(state.cursor, 3);
  assert.deepEqual(state.opened, []);
});

test('contact intake: Discord ID ありだけ取り込み、無しと書き戻し済みは飛ばす', async () => {
  const items = [
    contact({id: 1}),
    contact({id: 2, discordId: null, number: 'C-0002'}),
    contact({id: 3, ticketChannelId: 'ch-old', number: 'C-0003'}),
    contact({id: 4, number: 'C-0004'}),
  ];
  const {deps, state} = intakeDeps(items, 4);
  state.cursor = 0;
  const outcome = await pollContactIntake(deps, new Map());
  assert.equal(outcome.imported, 2);
  assert.equal(outcome.skipped, 2);
  assert.deepEqual(state.opened, [1, 4]);
  assert.deepEqual(state.written, [
    {contactId: 1, channelId: 'ch-1'},
    {contactId: 4, channelId: 'ch-4'},
  ]);
  assert.equal(state.cursor, 4);
});

test('contact intake: 開設失敗はカーソルを進めず、上限で知らせて飛ばす', async () => {
  const items = [contact({id: 1}), contact({id: 2, number: 'C-0002'})];
  const {deps, state} = intakeDeps(items, 2, {
    openTicket: async item => {
      if (item.id === 1) throw new Error('ticket.config未設定');
      return `ch-${item.id}`;
    },
  });
  state.cursor = 0;
  const attempts = new Map<number, number>();
  const first = await pollContactIntake(deps, attempts);
  assert.equal(first.failed, true);
  assert.equal(state.cursor, 0);
  assert.deepEqual(state.opened, []);
  let outcome = first;
  for (let i = 1; i < CONTACT_INTAKE_MAX_ATTEMPTS; i++) {
    outcome = await pollContactIntake(deps, attempts);
  }
  assert.equal(outcome.failed, false);
  assert.deepEqual(state.alerts, [1]);
  assert.equal(state.cursor, 2);
  assert.deepEqual(
    state.written.map(entry => entry.contactId),
    [2],
  );
});

test('contact intake: 文面に受付番号とメンションが入り、長い本文は分割される', () => {
  const messages = formatContactTicketMessages(
    contact({body: 'あ'.repeat(5000)}),
  );
  assert.match(messages[0]!, /C-0001/);
  assert.match(messages[0]!, /<@200000000000000001>/);
  assert.ok(messages.length >= 4);
  for (const message of messages) assert.ok(message.length <= 2000);
});

test('contact intake: 長いヘッダー項目は切り詰められ2000字を超えない', () => {
  const messages = formatContactTicketMessages(
    contact({
      displayName: 'あ'.repeat(500),
      category: 'い'.repeat(500),
      subject: 'う'.repeat(500),
      body: '本文',
    }),
  );
  assert.ok(messages[0]!.length <= 2000);
  assert.match(messages[0]!, /…/);
});

test('contacts API: 取得と書き戻し（409は成功扱い）', async () => {
  const seen: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    seen.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.includes('/ticket')) return new Response(null, {status: 409});
    return new Response(
      JSON.stringify({items: [contact({id: 5})], latestId: 5}),
      {status: 200, headers: {'content-type': 'application/json'}},
    );
  }) as unknown as typeof fetch;
  const page = await fetchSiteContactsPage(
    'https://example.com',
    'secret',
    2,
    fetchFn,
  );
  assert.equal(page.latestId, 5);
  assert.equal(page.items[0]!.discordId, '200000000000000001');
  await postSiteContactTicket(
    'https://example.com',
    'secret',
    5,
    'ch-5',
    fetchFn,
  );
  assert.deepEqual(seen, [
    'GET https://example.com/api/integration/contacts?after=2',
    'POST https://example.com/api/integration/contacts/5/ticket',
  ]);
});

test('月結の通知範囲: 参加申請は常時、問い合わせは Discord ID 無しだけ', () => {
  const item = {
    id: 1,
    number: 'C-0001',
    displayName: '呼び名',
    summary: '概要',
    createdAt: '2026-12-23T00:00:00.000Z',
  };
  assert.equal(shouldNotifySiteItem('application', item), true);
  assert.equal(
    shouldNotifySiteItem('application', {...item, discordId: '123'}),
    true,
  );
  assert.equal(
    shouldNotifySiteItem('contact', {...item, discordId: null}),
    true,
  );
  assert.equal(
    shouldNotifySiteItem('contact', {...item, discordId: '123'}),
    false,
  );
  // discordId 未掲載の旧応答は取りこぼし防止で通知する
  assert.equal(shouldNotifySiteItem('contact', item), true);
});
