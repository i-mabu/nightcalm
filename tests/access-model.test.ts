import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  Events,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
} from 'discord.js';
import {loadConfig} from '../src/platform/config.js';
import {openDatabase, type Store} from '../src/platform/database/index.js';
import {GuildSettings} from '../src/platform/guild-settings.js';
import {
  isAllowlistEmpty,
  isConfiguredAllowedGuild,
} from '../src/domains/access/access.js';
import {
  decideGuildAccess,
  installGuildGuard,
} from '../src/domains/access/guild-guard.js';
import {buildOpsMessage, notifyOps} from '../src/domains/access/ops-notify.js';
import {GuildState} from '../src/surfaces/shared/state.js';
import type {GuildDeps} from '../src/surfaces/shared/deps.js';
import {
  BACKSTAGE_COMMANDS,
  buildGeneralCommands,
} from '../src/surfaces/shared/commands.js';
import {READ_ALOUD_COMMANDS} from '../src/surfaces/read-aloud/commands.js';
import {dispatchCommand} from '../src/surfaces/general/dispatcher.js';
import {handleGeneralGuildCreate} from '../src/surfaces/backstage/events.js';
import {InviteTracker} from '../src/surfaces/shared/invite-tracker.js';
import {ReadAloudVoiceService} from '../src/surfaces/read-aloud/service.js';
import {registerReadAloudEvents} from '../src/surfaces/read-aloud/events.js';

const OWNER_ID = 'owner-1';
const CONFIGURED = '100000000000000001';
const OTHER = '200000000000000002';

function memoryStore(allowed: readonly string[] = [CONFIGURED]): Store {
  return openDatabase({path: ':memory:', allowedGuildIds: allowed});
}

function makeDeps(
  store: Store,
  onLeave?: (guildId: string) => void,
): GuildDeps {
  const client = {
    application: null,
    ws: {ping: 42},
    guilds: {
      cache: new Map(),
      fetch: async (id: string) => ({id, leave: async () => onLeave?.(id)}),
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
  };
}

function fakeInteraction(args: {
  commandName: string;
  guildId?: string;
  userId?: string;
  subcommand?: string;
  strings?: Record<string, string | null>;
  confirm?: boolean;
  onGuildLeave?: () => void;
}): {interaction: ChatInputCommandInteraction; replies: string[]} {
  const replies: string[] = [];
  const guildId = args.guildId ?? CONFIGURED;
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
    memberPermissions: {bitfield: 32n},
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

function fakeGuild(id: string, onLeave: () => void): Guild {
  return {
    id,
    name: `ギルド${id}`,
    ownerId: 'guild-owner-1',
    memberCount: 10,
    leave: async () => onLeave(),
  } as unknown as Guild;
}

test('config: ALLOWED が正、TRUSTED はフォールバック、両方あれば ALLOWED 優先', () => {
  assert.deepEqual(loadConfig({}).allowedGuildIds, []);
  assert.deepEqual(
    loadConfig({NIGHTCALM_TRUSTED_GUILD_IDS: CONFIGURED}).allowedGuildIds,
    [CONFIGURED],
  );
  assert.deepEqual(
    loadConfig({
      NIGHTCALM_ALLOWED_GUILD_IDS: OTHER,
      NIGHTCALM_TRUSTED_GUILD_IDS: CONFIGURED,
    }).allowedGuildIds,
    [OTHER],
  );

  assert.deepEqual(
    loadConfig({NIGHTCALM_ALLOWED_GUILD_IDS: `${CONFIGURED}, ${CONFIGURED}`})
      .allowedGuildIds,
    [CONFIGURED],
  );
});

test('config: 旧 premium 環境変数は読まれず、不正な許可 ID は起動エラー', () => {
  const config = loadConfig({
    NIGHTCALM_PREMIUM_GUILDS: CONFIGURED,
    P1228_PREMIUM_GUILDS: CONFIGURED,
    P1228_PUBLIC_PREMIUM_GUILDS: CONFIGURED,
  });
  assert.deepEqual(config.allowedGuildIds, []);
  assert.throws(
    () => loadConfig({NIGHTCALM_ALLOWED_GUILD_IDS: 'not-an-id'}),
    /NIGHTCALM_ALLOWED_GUILD_IDS/,
  );
  assert.throws(
    () => loadConfig({NIGHTCALM_TRUSTED_GUILD_IDS: '123'}),
    /NIGHTCALM_TRUSTED_GUILD_IDS/,
  );
});

test('store: 設定ギルドは常に許可で、外せずブラックリストにも入らない', () => {
  const store = memoryStore();
  try {
    assert.equal(isConfiguredAllowedGuild([CONFIGURED], CONFIGURED), true);
    assert.equal(store.isAllowedGuild(CONFIGURED), true);
    assert.equal(store.isConfiguredAllowedGuild(CONFIGURED), true);
    assert.equal(store.removeAllowedGuild(CONFIGURED), false);
    assert.equal(store.blockGuild(CONFIGURED, 'test', OWNER_ID), false);
    assert.equal(store.isAllowedGuild(CONFIGURED), true);
    assert.deepEqual(
      store
        .listAllowedGuilds()
        .map(entry => [entry.guild_id, entry.is_configured]),
      [[CONFIGURED, true]],
    );
  } finally {
    store.close();
  }
});

test('store: DB 追加分は許可され、ブラックリストが優先し、解除で戻る', () => {
  const store = memoryStore([]);
  try {
    assert.equal(isAllowlistEmpty(store), true);
    assert.equal(store.isAllowedGuild(OTHER), false);
    assert.equal(store.addAllowedGuild(OTHER, OWNER_ID), true);
    assert.equal(store.addAllowedGuild(OTHER, OWNER_ID), false);
    assert.equal(store.isAllowedGuild(OTHER), true);
    assert.equal(isAllowlistEmpty(store), false);

    assert.equal(store.blockGuild(OTHER, 'test', OWNER_ID), true);
    assert.equal(store.isAllowedGuild(OTHER), false);
    assert.deepEqual(store.listAllowedGuilds(), []);

    assert.equal(store.addAllowedGuild(OTHER, OWNER_ID), false);

    assert.equal(store.unblockGuild(OTHER), true);
    assert.equal(store.isAllowedGuild(OTHER), true);
    assert.equal(store.removeAllowedGuild(OTHER), true);
    assert.equal(store.isAllowedGuild(OTHER), false);
    assert.equal(isAllowlistEmpty(store), true);
  } finally {
    store.close();
  }
});

test('decideGuildAccess: 設定 > ブラックリスト > DB 許可 > 未知', () => {
  const store = memoryStore();
  try {
    assert.equal(decideGuildAccess(store, CONFIGURED), 'allowed');
    assert.equal(decideGuildAccess(store, OTHER), 'unknown');
    store.addAllowedGuild(OTHER, OWNER_ID);
    assert.equal(decideGuildAccess(store, OTHER), 'allowed');
    store.blockGuild(OTHER, 'test', OWNER_ID);
    assert.equal(decideGuildAccess(store, OTHER), 'blocked');
  } finally {
    store.close();
  }
});

test('guard: GuildCreate で未知・ブロックは退出＋通報、許可は残る', async () => {
  const store = memoryStore();
  try {
    store.blockGuild(OTHER, 'test', OWNER_ID);
    const handlers = new Map<string, (guild: Guild) => void>();
    const client = {
      on: (event: string, handler: (guild: Guild) => void) =>
        handlers.set(event, handler),
      once: () => {},
      guilds: {cache: new Map()},
    } as unknown as Client;
    const notified: string[] = [];
    const stop = installGuildGuard({
      client,
      store,
      botId: 'general',
      opsWebhookUrl: 'https://example.invalid/hook',
      fetchFn: async (_url, init) => {
        notified.push(String(init?.body ?? ''));
        return new Response(null, {status: 204});
      },
    });
    const onGuildCreate = handlers.get(Events.GuildCreate)!;
    const leaves: string[] = [];
    onGuildCreate(fakeGuild(CONFIGURED, () => leaves.push(CONFIGURED)));
    onGuildCreate(fakeGuild(OTHER, () => leaves.push(OTHER)));
    onGuildCreate(
      fakeGuild('200000000000000003', () => leaves.push('200000000000000003')),
    );
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(leaves.sort(), [OTHER, '200000000000000003'].sort());
    assert.equal(notified.length, 2);
    assert.ok(notified.some(body => body.includes('blocked_guild_left')));
    assert.ok(notified.some(body => body.includes('unknown_guild_left')));
    stop();
  } finally {
    store.close();
  }
});

test('guard: READY 直後の走査で参加中の未許可ギルドから退出する', async () => {
  const store = memoryStore();
  try {
    const leaves: string[] = [];
    const guilds = new Map<string, Guild>([
      [CONFIGURED, fakeGuild(CONFIGURED, () => leaves.push(CONFIGURED))],
      [OTHER, fakeGuild(OTHER, () => leaves.push(OTHER))],
    ]);
    let onReady: (() => void) | null = null;
    const client = {
      on: () => {},
      once: (_event: string, handler: () => void) => {
        onReady = handler;
      },
      guilds: {cache: guilds},
    } as unknown as Client;
    const stop = installGuildGuard({
      client,
      store,
      botId: 'general',
      opsWebhookUrl: null,
    });
    onReady!();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(leaves, [OTHER]);
    stop();
  } finally {
    store.close();
  }
});

test('dispatcher: 許可ギルドでは通常どおり応答する', async () => {
  const store = memoryStore();
  try {
    const deps = makeDeps(store);
    const ping = fakeInteraction({commandName: 'ping', userId: 'member-1'});
    assert.equal(await dispatchCommand(deps, ping.interaction), 'ok');
    assert.match(ping.replies[0]!, /Pong/);
  } finally {
    store.close();
  }
});

test('dispatcher: 未許可ギルドは非公開の案内で拒否して退出する', async () => {
  const store = memoryStore();
  try {
    let leaves = 0;
    const deps = makeDeps(store);
    const ping = fakeInteraction({
      commandName: 'ping',
      guildId: OTHER,
      userId: 'member-1',
      onGuildLeave: () => leaves++,
    });
    assert.equal(await dispatchCommand(deps, ping.interaction), 'denied');
    assert.match(ping.replies[0]!, /非公開/);
    assert.equal(leaves, 1);
  } finally {
    store.close();
  }
});

test('dispatcher: ブラックリストは無応答で退出（オーナーでも）', async () => {
  const store = memoryStore();
  try {
    store.blockGuild(OTHER, 'test', OWNER_ID);
    let leaves = 0;
    const deps = makeDeps(store);
    const owner = fakeInteraction({
      commandName: 'owner',
      subcommand: 'status',
      guildId: OTHER,
      onGuildLeave: () => leaves++,
    });
    assert.equal(await dispatchCommand(deps, owner.interaction), 'silent');
    assert.equal(owner.replies.length, 0);
    assert.equal(leaves, 1);
  } finally {
    store.close();
  }
});

test('dispatcher: オーナーは未許可ギルドからでも allow-add できる', async () => {
  const store = memoryStore([]);
  try {
    const deps = makeDeps(store);
    const add = fakeInteraction({
      commandName: 'owner',
      subcommand: 'allow-add',
      guildId: OTHER,
      strings: {guild_id: OTHER},
    });
    assert.equal(await dispatchCommand(deps, add.interaction), 'ok');
    assert.equal(store.isAllowedGuild(OTHER), true);
    assert.match(add.replies[0]!, /許可リストへ追加/);

    const denied = fakeInteraction({
      commandName: 'owner',
      subcommand: 'status',
      userId: 'someone-else',
    });
    assert.equal(await dispatchCommand(deps, denied.interaction), 'denied');
    assert.match(denied.replies[0]!, /オーナーのみ/);
  } finally {
    store.close();
  }
});

test('owner: allow-remove / blacklist-add は設定ギルドを拒否し、guilds が一覧を出す', async () => {
  const store = memoryStore();
  try {
    const deps = makeDeps(store);
    const remove = fakeInteraction({
      commandName: 'owner',
      subcommand: 'allow-remove',
      strings: {guild_id: CONFIGURED},
    });
    assert.equal(await dispatchCommand(deps, remove.interaction), 'ok');
    assert.match(remove.replies[0]!, /設定の許可ギルド/);

    const block = fakeInteraction({
      commandName: 'owner',
      subcommand: 'blacklist-add',
      strings: {guild_id: CONFIGURED},
    });
    assert.equal(await dispatchCommand(deps, block.interaction), 'ok');
    assert.match(block.replies[0]!, /設定の許可ギルド/);
    assert.equal(store.isBlockedGuild(CONFIGURED), false);

    store.addAllowedGuild(OTHER, OWNER_ID);
    const guilds = fakeInteraction({
      commandName: 'owner',
      subcommand: 'guilds',
    });
    assert.equal(await dispatchCommand(deps, guilds.interaction), 'ok');
    assert.match(guilds.replies[0]!, /許可ギルド（2件）/);
    assert.ok(guilds.replies[0]!.includes(OTHER));
  } finally {
    store.close();
  }
});

test('owner: allow-remove 確認後は許可が外れて退出する', async () => {
  const store = memoryStore([]);
  try {
    store.addAllowedGuild(OTHER, OWNER_ID);
    const leaves: string[] = [];
    const deps = makeDeps(store, guildId => leaves.push(guildId));
    const remove = fakeInteraction({
      commandName: 'owner',
      subcommand: 'allow-remove',
      guildId: CONFIGURED,
      strings: {guild_id: OTHER},
      confirm: true,
    });
    assert.equal(await dispatchCommand(deps, remove.interaction), 'ok');
    assert.equal(store.isAllowedGuild(OTHER), false);
    assert.deepEqual(leaves, [OTHER]);
  } finally {
    store.close();
  }
});

test('ops: レポート文は種別を含み、未設定・失敗では false', async () => {
  const message = buildOpsMessage({
    kind: 'unknown_guild_left',
    guildId: OTHER,
    guildName: '未知ギルド',
    occurredAt: new Date('2026-12-12T00:00:00.000Z'),
  });
  assert.match(message, /アクセス制御の通知/);
  assert.match(message, /unknown_guild_left/);
  assert.ok(message.includes(OTHER));
  assert.equal(
    await notifyOps({
      webhookUrl: null,
      notification: {kind: 'blocked_guild_left', guildId: OTHER},
    }),
    false,
  );
  assert.equal(
    await notifyOps({
      webhookUrl: 'https://example.invalid/hook',
      notification: {kind: 'blocked_guild_left', guildId: OTHER},
      fetchFn: async () => new Response(null, {status: 500}),
    }),
    false,
  );
  assert.equal(
    await notifyOps({
      webhookUrl: 'https://example.invalid/hook',
      notification: {kind: 'blocked_guild_left', guildId: OTHER},
      fetchFn: async () => new Response(null, {status: 204}),
    }),
    true,
  );
});

test('handleGeneralGuildCreate: 許可ギルドだけ記録する', async () => {
  const store = memoryStore();
  try {
    const deps = makeDeps(store);
    await handleGeneralGuildCreate(
      deps,
      fakeGuild(CONFIGURED, () => {}),
    );
    await handleGeneralGuildCreate(
      deps,
      fakeGuild(OTHER, () => {}),
    );
    assert.notEqual(store.getGuild(CONFIGURED), null);
    assert.equal(store.getGuild(OTHER), null);
  } finally {
    store.close();
  }
});

test('invite tracker: 未許可ギルドでは参加記録をしない', async () => {
  const store = memoryStore();
  try {
    const deps = makeDeps(store);
    const tracker = new InviteTracker(deps);
    let fetched = false;
    const member = {
      id: 'member-1',
      guild: {
        id: OTHER,
        invites: {
          fetch: async () => {
            fetched = true;
            return new Map();
          },
        },
      },
    };
    await tracker.handleMemberAdd(member as never);
    assert.equal(fetched, false);
    assert.deepEqual(store.listInviteJoins(OTHER), []);
  } finally {
    store.close();
  }
});

test('read-aloud: 未許可ギルドのインタラクションは拒否して退出する', async () => {
  const store = memoryStore();
  try {
    const service = new ReadAloudVoiceService({
      botId: 'read_aloud_a',
      store,
      synthesizer: {} as never,
      transcriber: null,
    });
    assert.equal(service.isAllowedGuild(CONFIGURED), true);
    assert.equal(service.isAllowedGuild(OTHER), false);

    const handlers = new Map<string, (interaction: unknown) => void>();
    const client = {
      on: (event: string, handler: (interaction: unknown) => void) =>
        handlers.set(event, handler),
    } as unknown as Client;
    registerReadAloudEvents({botId: 'read_aloud_a', client, service});

    const replies: string[] = [];
    let leaves = 0;
    const interaction = {
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      commandName: 'say',
      guildId: OTHER,
      channelId: 'c1',
      id: 'ix1',
      user: {id: 'member-1'},
      guild: {id: OTHER, leave: async () => leaves++},
      options: {
        getSubcommand: () => null,
        getString: () => 'こんにちは',
        getChannel: () => null,
      },
      reply: async (payload: {content: string}) => {
        replies.push(payload.content);
      },
    };
    handlers.get(Events.InteractionCreate)!(interaction);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(replies[0]!, /非公開/);
    assert.equal(leaves, 1);
  } finally {
    store.close();
  }
});

test('コマンド定義: general 19 / backstage 11 / read-aloud 8、/features は無い', () => {
  const general = buildGeneralCommands();
  assert.equal(general.length, 19);
  assert.equal(BACKSTAGE_COMMANDS.length, 11);
  assert.equal(READ_ALOUD_COMMANDS.length, 8);
  const names = [...general, ...BACKSTAGE_COMMANDS, ...READ_ALOUD_COMMANDS].map(
    command => command.name,
  );
  assert.ok(!names.includes('features'));
  const owner = general.find(
    command => command.name === 'owner',
  )! as unknown as {
    options?: {name: string}[];
  };
  const subcommands = (owner.options ?? []).map(option => option.name);
  assert.deepEqual(subcommands, [
    'status',
    'allow-add',
    'allow-remove',
    'blacklist-add',
    'blacklist-remove',
    'guilds',
  ]);
});
