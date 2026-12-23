import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {ChatInputCommandInteraction, Client} from 'discord.js';
import {openDatabase, type Store} from '../src/platform/database/index.js';
import {truncateLines, truncateWithEllipsis} from '../src/platform/text.js';
import {GuildSettings} from '../src/platform/guild-settings.js';
import {buildGuildsReport} from '../src/domains/access/owner.js';
import {GuildState} from '../src/surfaces/shared/state.js';
import type {GuildDeps} from '../src/surfaces/shared/deps.js';
import {
  BACKSTAGE_COMMANDS,
  buildGeneralCommands,
} from '../src/surfaces/shared/commands.js';
import {dispatchBackstageCommand} from '../src/surfaces/general/dispatcher.js';
import {handleOwnerCommand} from '../src/surfaces/general/owner.js';
import {buildLogEmbed} from '../src/surfaces/backstage/log.js';

const OWNER_ID = 'owner-1';
const ALLOWED = '100000000000000001';

function memoryStore(): Store {
  return openDatabase({path: ':memory:', allowedGuildIds: [ALLOWED]});
}

function makeDeps(store: Store, onLeave?: () => void): GuildDeps {
  const client = {
    application: null,
    ws: {ping: 42},
    rest: {put: async () => []},
    guilds: {
      cache: new Map(),
      fetch: async (id: string) => ({
        id,
        leave: async () => onLeave?.(),
      }),
    },
  } as unknown as Client;
  return {
    store,
    settings: new GuildSettings(store),
    state: new GuildState(),
    client,
    llamaBaseUrl: 'http://127.0.0.1:8080',
    ownerUserId: OWNER_ID,
    opsWebhookUrl: null,
    fetchFn: async () => new Response(null, {status: 204}),
  };
}

function fakeInteraction(args: {
  commandName: string;
  guildId?: string;
  userId?: string;
  subcommand?: string;
  strings?: Record<string, string | null>;
  permissions?: bigint;
  confirm?: boolean;
  onGuildLeave?: () => void;
}): {interaction: ChatInputCommandInteraction; replies: string[]} {
  const replies: string[] = [];
  const guildId = args.guildId ?? ALLOWED;
  const interaction = {
    commandName: args.commandName,
    guildId,
    guild: {
      id: guildId,
      name: 'テストギルド',
      ownerId: 'guild-owner-1',
      memberCount: 42,
      leave: async () => args.onGuildLeave?.(),
    },
    channelId: 'c1',
    id: 'ix1',
    user: {id: args.userId ?? OWNER_ID},
    memberPermissions: {bitfield: args.permissions ?? 32n},
    inGuild: () => true,
    deferred: false,
    replied: false,
    options: {
      getSubcommand: (required?: boolean) => {
        if (args.subcommand === undefined) {
          if (required === false) return null;
          throw new Error('no subcommand');
        }
        return args.subcommand;
      },
      getString: (name: string, required?: boolean) => {
        const value = args.strings?.[name] ?? null;
        if (required && value === null) throw new Error('missing option');
        return value;
      },
      getChannel: () => null,
      getUser: () => null,
    },
    reply: async (payload: {content: string}) => {
      replies.push(payload.content);
    },
    deferReply: async () => {},
    editReply: async (payload: {content: string}) => {
      replies.push(payload.content);
    },
    fetchReply: async () => ({
      awaitMessageComponent: async () => ({
        customId: args.confirm === false ? 'confirm:no' : 'confirm:yes',
        user: {id: args.userId ?? OWNER_ID},
        deferUpdate: async () => {},
      }),
    }),
  };
  return {
    interaction: interaction as unknown as ChatInputCommandInteraction,
    replies,
  };
}

test('truncateLines: 上限に収め、省略件数を付ける', () => {
  const lines = Array.from(
    {length: 100},
    (_, i) => `- 項目${i} ${'あ'.repeat(30)}`,
  );
  const text = truncateLines(lines, 500, '一覧:');
  assert.ok(
    Array.from(text).length <= 500,
    `length=${Array.from(text).length}`,
  );
  assert.match(text, /…ほか\d+件/);
  assert.ok(text.startsWith('一覧:\n- 項目0'));
});

test('truncateLines: 全て収まれば省略注記なし、1行が長すぎても切る', () => {
  assert.equal(truncateLines(['a', 'b'], 100), 'a\nb');
  const text = truncateLines(['x'.repeat(500)], 100);
  assert.ok(Array.from(text).length <= 100);
});

test('truncateWithEllipsis: サロゲートペアを割らない', () => {
  assert.equal(truncateWithEllipsis('😀😀😀', 2), '😀…');
  assert.equal(truncateWithEllipsis('abc', 10), 'abc');
});

test('buildLogEmbed: Embed 上限へ一括切り詰めする', () => {
  const embed = buildLogEmbed({
    title: 't'.repeat(300),
    color: 0,
    description: 'd'.repeat(5000),
    fields: [{name: 'n'.repeat(300), value: 'v'.repeat(2000)}],
  }).toJSON();
  assert.ok(Array.from(embed.title ?? '').length <= 256);
  assert.ok(Array.from(embed.description ?? '').length <= 4096);
  assert.ok(Array.from(embed.fields![0]!.name).length <= 256);
  assert.ok(Array.from(embed.fields![0]!.value).length <= 1024);
});

test('buildGuildsReport: 許可・ブラックリスト・参加中未許可を分けて出す', () => {
  const store = memoryStore();
  try {
    store.upsertGuild({guildId: ALLOWED, name: '設定許可'});
    store.upsertGuild({guildId: '200000000000000010', name: 'DB許可'});
    store.addAllowedGuild('200000000000000010', OWNER_ID);
    store.upsertGuild({guildId: '200000000000000011', name: 'ブロック'});
    store.blockGuild('200000000000000011', 'test', OWNER_ID);
    const text = buildGuildsReport(store, [ALLOWED, '200000000000000012']);
    assert.match(text, /許可ギルド（2件）/);
    assert.match(text, /設定許可.*\[設定\]/);
    assert.match(text, /DB許可.*\[DB\]/);
    assert.match(text, /ブラックリスト（1件）/);
    assert.match(text, /参加中だが許可されていないギルド（1件/);
    assert.ok(text.includes('200000000000000012'));
  } finally {
    store.close();
  }
});

test('definitions: 役職保持者にも見えるよう default_member_permissions は付けない', () => {
  for (const command of BACKSTAGE_COMMANDS) {
    assert.equal(command.default_member_permissions, undefined, command.name);
  }
  const general = buildGeneralCommands();
  const byName = new Map(general.map(command => [command.name, command]));
  assert.equal(byName.get('role-panel')!.default_member_permissions, undefined);
  assert.equal(
    byName.get('staff-roles')!.default_member_permissions,
    undefined,
  );
  assert.equal(byName.get('owner')!.default_member_permissions, undefined);
  assert.equal(byName.get('ping')!.default_member_permissions, undefined);

  assert.equal(general.length, 19);
  assert.ok(!byName.has('features'));
});

test('backstage dispatcher: ブラックリストは無応答、未許可は拒否、許可ギルドで権限なしは拒否', async () => {
  const store = memoryStore();
  try {
    let leaves = 0;
    const deps = makeDeps(store, () => leaves++);

    store.blockGuild('200000000000000020', 'test', OWNER_ID);
    const blocked = fakeInteraction({
      commandName: 'welcome',
      subcommand: 'disable',
      guildId: '200000000000000020',
      userId: 'admin-1',
      onGuildLeave: () => leaves++,
    });
    assert.equal(
      await dispatchBackstageCommand(deps, blocked.interaction),
      'silent',
    );
    assert.equal(blocked.replies.length, 0);
    assert.equal(leaves, 1);

    const unknown = fakeInteraction({
      commandName: 'welcome',
      subcommand: 'disable',
      guildId: '200000000000000021',
      userId: 'admin-1',
      onGuildLeave: () => leaves++,
    });
    assert.equal(
      await dispatchBackstageCommand(deps, unknown.interaction),
      'denied',
    );
    assert.match(unknown.replies[0]!, /非公開/);
    assert.equal(leaves, 2);

    const denied = fakeInteraction({
      commandName: 'welcome',
      subcommand: 'disable',
      guildId: ALLOWED,
      userId: 'member-1',
      permissions: 0n,
    });
    assert.equal(
      await dispatchBackstageCommand(deps, denied.interaction),
      'denied',
    );
    assert.match(denied.replies[0]!, /サーバー管理/);
  } finally {
    store.close();
  }
});

test('owner blacklist-add: 確認をキャンセルすると登録しない', async () => {
  const store = memoryStore();
  try {
    const deps = makeDeps(store);
    const cancelled = fakeInteraction({
      commandName: 'owner',
      subcommand: 'blacklist-add',
      strings: {guild_id: '200000000000000030'},
      confirm: false,
    });
    await handleOwnerCommand(deps, cancelled.interaction);
    assert.equal(store.isBlockedGuild('200000000000000030'), false);
    assert.ok(cancelled.replies.some(reply => reply.includes('キャンセル')));

    const confirmed = fakeInteraction({
      commandName: 'owner',
      subcommand: 'blacklist-add',
      strings: {guild_id: '200000000000000030'},
      confirm: true,
    });
    await handleOwnerCommand(deps, confirmed.interaction);
    assert.equal(store.isBlockedGuild('200000000000000030'), true);
  } finally {
    store.close();
  }
});

test('owner status: 稼働状態を返し、非オーナーは拒否される', async () => {
  const store = memoryStore();
  try {
    const deps = makeDeps(store);
    const ok = fakeInteraction({commandName: 'owner', subcommand: 'status'});
    await handleOwnerCommand(deps, ok.interaction);
    assert.match(ok.replies[0]!, /稼働状態/);
    assert.match(ok.replies[0]!, /DB: 正常/);
    assert.match(ok.replies[0]!, /ログレベル:/);

    const denied = fakeInteraction({
      commandName: 'owner',
      subcommand: 'status',
      userId: 'someone-else',
    });
    await handleOwnerCommand(deps, denied.interaction);
    assert.match(denied.replies[0]!, /オーナーのみ/);
  } finally {
    store.close();
  }
});
