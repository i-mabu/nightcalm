import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  BACKSTAGE_COMMANDS,
  GENERAL_COMMANDS,
} from '../src/surfaces/shared/commands.js';

interface OptionShape {
  name: string;
  description?: string;
  type: number;
  required?: boolean;
  max_length?: number;
  min_value?: number;
  max_value?: number;
  channel_types?: number[];
  choices?: {name: string; value: string}[];
  options?: OptionShape[];
}

interface CommandShape {
  name: string;
  description: string;
  options?: OptionShape[];
}

const frontCommands = GENERAL_COMMANDS as unknown as CommandShape[];
const backstageCommands = BACKSTAGE_COMMANDS as unknown as CommandShape[];
const commands = [...frontCommands, ...backstageCommands];
const byName = new Map(commands.map(command => [command.name, command]));

function subcommands(command: CommandShape): OptionShape[] {
  return (command.options ?? []).filter(option => option.type === 1);
}

test('星燈（表側）は19件（表側18件＋owner）で、名前と順序が定義と一致する', () => {
  assert.deepEqual(
    frontCommands.map(command => command.name),
    [
      'ping',
      'role-panel',
      'omikuji',
      'points',
      'lottery',
      'shop',
      'buy',
      'ticket',
      'tsukigakure',
      'game',
      'today',
      'random',
      'profile',
      'ranking',
      'ai',
      'invite',
      'recruit',
      'staff-roles',
      'owner',
    ],
  );
});

test('影縫（裏方）は11件で、名前と順序が定義と一致する', () => {
  assert.deepEqual(
    backstageCommands.map(command => command.name),
    [
      'welcome',
      'goodbye',
      'autorole',
      'blacklist',
      'logs',
      'sticky',
      'game-config',
      'vc-auto',
      'game-points',
      'game-logs',
      'game-stats',
    ],
  );
});

test('サブコマンドは合計39件（表側23件＋裏方16件）', () => {
  const total = commands.reduce(
    (sum, command) => sum + subcommands(command).length,
    0,
  );
  assert.equal(total, 39);
  assert.deepEqual(
    Object.fromEntries(
      commands.map(command => [
        command.name,
        subcommands(command).map(sub => sub.name),
      ]),
    ),
    {
      ping: [],
      welcome: ['set', 'disable'],
      goodbye: ['set', 'disable'],
      autorole: ['set', 'disable', 'show'],
      blacklist: ['add', 'remove'],
      logs: ['set', 'disable'],
      sticky: ['set', 'remove'],
      'role-panel': ['remove', 'create'],
      'game-config': [],
      omikuji: [],
      points: [],
      lottery: [],
      shop: ['list', 'add'],
      buy: [],
      'vc-auto': ['set', 'remove', 'list'],
      'game-points': [],
      'game-logs': [],
      'game-stats': [],
      game: [],
      today: [],
      random: [],
      profile: [],
      ranking: [],
      ticket: ['panel', 'close'],
      tsukigakure: ['panel', 'room', 'vc'],
      ai: [],
      invite: ['create', 'stats', 'ranking', 'recent', 'panel'],
      recruit: [],
      'staff-roles': ['set', 'show', 'clear'],
      owner: [
        'status',
        'allow-add',
        'allow-remove',
        'blacklist-add',
        'blacklist-remove',
        'guilds',
      ],
    },
  );
});

test('welcome set: チャンネル（テキストのみ）と本文（最大1,000字）が必須', () => {
  const set = subcommands(byName.get('welcome')!).find(
    sub => sub.name === 'set',
  )!;
  const channel = set.options!.find(option => option.name === 'channel')!;
  assert.equal(channel.type, 7);
  assert.equal(channel.required, true);
  assert.deepEqual(channel.channel_types, [0]);
  const message = set.options!.find(option => option.name === 'message')!;
  assert.equal(message.type, 3);
  assert.equal(message.required, true);
  assert.equal(message.max_length, 1000);
});

test('logs: 種別の選択肢は18件で set / disable 共通', () => {
  for (const subName of ['set', 'disable']) {
    const sub = subcommands(byName.get('logs')!).find(
      item => item.name === subName,
    )!;
    const event = sub.options!.find(option => option.name === 'event')!;
    assert.equal(event.choices!.length, 18);
    assert.equal(event.choices![0]!.value, 'message_edit');
    assert.equal(event.choices![12]!.value, 'voice_channel');
    assert.equal(event.choices![13]!.value, 'thread');
    assert.equal(event.choices![14]!.value, 'thread_category');
    assert.equal(event.choices![15]!.value, 'invite_join');
    assert.equal(event.choices![16]!.value, 'invite_leave');
    assert.equal(event.choices![17]!.value, 'invite_create');
  }
});

test('invite: サブコマンド構成とチャンネル種別が移植元どおり', () => {
  const invite = byName.get('invite')!;
  assert.deepEqual(
    subcommands(invite).map(sub => sub.name),
    ['create', 'stats', 'ranking', 'recent', 'panel'],
  );
  const create = subcommands(invite).find(sub => sub.name === 'create')!;
  const createChannel = create.options!.find(
    option => option.name === 'channel',
  )!;
  assert.equal(createChannel.required, false);

  assert.deepEqual(createChannel.channel_types, [0, 5, 2, 13]);
  const panel = subcommands(invite).find(sub => sub.name === 'panel')!;
  const panelChannel = panel.options!.find(
    option => option.name === 'channel',
  )!;
  assert.equal(panelChannel.required, false);
  assert.deepEqual(panelChannel.channel_types, [0, 5]);
  const stats = subcommands(invite).find(sub => sub.name === 'stats')!;
  const user = stats.options!.find(option => option.name === 'user')!;
  assert.equal(user.required, false);
});

test('role-panel create: ロールは role1 のみ必須、ラベルは最大80字', () => {
  const create = subcommands(byName.get('role-panel')!).find(
    sub => sub.name === 'create',
  )!;
  const role1 = create.options!.find(option => option.name === 'role1')!;
  const role5 = create.options!.find(option => option.name === 'role5')!;
  assert.equal(role1.type, 8);
  assert.equal(role1.required, true);
  assert.equal(role5.required, false);
  const label3 = create.options!.find(option => option.name === 'label3')!;
  assert.equal(label3.max_length, 80);
});

test('game-config: 6オプションの範囲が旧定義どおり', () => {
  const options = byName.get('game-config')!.options!;
  const ranges = Object.fromEntries(
    options.map(option => [option.name, [option.min_value, option.max_value]]),
  );
  assert.deepEqual(ranges, {
    points_per_message: [1, 1000],
    cooldown_seconds: [0, 86400],
    daily_limit: [1, 100000],
    lottery_cost: [1, 100000],
    lottery_prize: [0, 1000000],
    lottery_chance: [0, 100],
  });
});

test('vc-auto set: ロビーは音声/ステージ、生成先はカテゴリー', () => {
  const set = subcommands(byName.get('vc-auto')!).find(
    sub => sub.name === 'set',
  )!;
  const lobby = set.options!.find(option => option.name === 'lobby')!;
  assert.deepEqual(lobby.channel_types, [2, 13]);
  const category = set.options!.find(option => option.name === 'category')!;
  assert.deepEqual(category.channel_types, [4]);

  assert.equal(category.required, false);
});

test('vc-auto set: 命名方式の選択肢とベース名オプションがある', () => {
  const set = subcommands(byName.get('vc-auto')!).find(
    sub => sub.name === 'set',
  )!;
  const mode = set.options!.find(option => option.name === 'mode')!;
  assert.equal(mode.required, false);
  assert.deepEqual(
    (mode.choices ?? []).map(choice => choice.value),
    ['username', 'numbered'],
  );
  const base = set.options!.find(option => option.name === 'base')!;
  assert.equal(base.required, false);
});

test('ticket panel: 記録先フォーラムは任意でフォーラム種別のみ', () => {
  const panel = subcommands(byName.get('ticket')!).find(
    sub => sub.name === 'panel',
  )!;
  const record = panel.options!.find(
    option => option.name === 'record_channel',
  )!;
  assert.equal(record.required, false);
  assert.deepEqual(record.channel_types, [15]);
});

test('ai: prompt は必須で最大500字', () => {
  const prompt = byName
    .get('ai')!
    .options!.find(option => option.name === 'prompt')!;
  assert.equal(prompt.required, true);
  assert.equal(prompt.max_length, 500);
});

test('invite recent/panel と ai: 説明文が役職配分と保留中を伝える', () => {
  const invite = byName.get('invite')!;
  const recent = subcommands(invite).find(sub => sub.name === 'recent')!;
  const panel = subcommands(invite).find(sub => sub.name === 'panel')!;
  assert.match(recent.description ?? '', /夜衛以上の役職/);
  assert.match(panel.description ?? '', /近侍・月主の役職/);
  for (const sub of [recent, panel]) {
    assert.doesNotMatch(sub.description ?? '', /サーバー管理権限が必要）/);
  }
  assert.match(byName.get('ai')!.description, /保留中/);
});
