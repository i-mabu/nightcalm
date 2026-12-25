import assert from 'node:assert/strict';
import {test} from 'node:test';
import {READ_ALOUD_COMMANDS} from '../src/surfaces/read-aloud/commands.js';

type CommandJson = {
  name: string;
  description?: string;
  options?: Array<Record<string, unknown>>;
};

const commands = READ_ALOUD_COMMANDS as unknown as CommandJson[];

test('read-aloud commands match the legacy definitions', () => {
  assert.deepEqual(
    commands.map(command => command.name),
    [
      'join',
      'leave',
      'say',
      'config',
      'guild-config',
      'dictionary',
      'speakers',
      'transcribe',
    ],
  );
  const join = commands[0];
  assert.equal(join?.description, 'ボイスチャンネルに接続します');
  assert.equal(join?.options?.length, 1);
  const channel = join?.options?.[0];
  assert.equal(channel?.['name'], 'channel');
  assert.equal(channel?.['description'], '接続先のボイスチャンネル');
  assert.equal(channel?.['type'], 7);
  assert.equal(channel?.['required'], true);
  assert.deepEqual(channel?.['channel_types'], [2, 13]);

  const leave = commands[1];
  assert.equal(leave?.description, '接続中のボイスチャンネルから退出します');
  assert.deepEqual(leave?.options ?? [], []);

  const say = commands[2];
  assert.equal(say?.description, '入力した文章を読み上げます');
  const text = say?.options?.[0];
  assert.equal(text?.['name'], 'text');
  assert.equal(text?.['description'], '読み上げる文章（1000字まで）');
  assert.equal(text?.['type'], 3);
  assert.equal(text?.['required'], true);
  assert.equal(text?.['max_length'], 1000);
});

test('completion commands (config / guild-config / dictionary / speakers) are defined', () => {
  const config = commands[3];
  const configSubs = (config?.options ?? []).map(option => option['name']);
  assert.deepEqual(configSubs, ['show', 'set', 'reset']);
  const setOptions = (
    (config?.options?.[1]?.['options'] ?? []) as Array<Record<string, unknown>>
  ).map(option => option['name']);
  assert.deepEqual(setOptions, ['enabled', 'speaker', 'speed', 'volume']);
  const speaker = (
    (config?.options?.[1]?.['options'] ?? []) as Array<Record<string, unknown>>
  )[1];
  assert.equal(speaker?.['autocomplete'], true);

  const guildConfig = commands[4];
  assert.deepEqual(
    (guildConfig?.options ?? []).map(option => option['name']),
    ['show', 'set', 'reset'],
  );

  const dictionary = commands[5];
  assert.deepEqual(
    (dictionary?.options ?? []).map(option => option['name']),
    ['add', 'remove', 'list'],
  );

  const speakers = commands[6];
  assert.equal(speakers?.name, 'speakers');
  assert.deepEqual(speakers?.options ?? [], []);

  const transcribe = commands[7];
  assert.equal(transcribe?.name, 'transcribe');
  assert.deepEqual(
    (transcribe?.options ?? []).map(option => option['name']),
    ['start', 'stop', 'status'],
  );
  const startChannel = (
    (transcribe?.options?.[0]?.['options'] ?? []) as Array<
      Record<string, unknown>
    >
  )[0];
  assert.equal(startChannel?.['name'], 'channel');
  assert.equal(startChannel?.['required'], false);
  assert.deepEqual(startChannel?.['channel_types'], [0]);
});

test('read-aloud descriptions state the staff ranks that can run them', () => {
  const byName = new Map(commands.map(command => [command.name, command]));
  assert.match(
    byName.get('guild-config')?.description ?? '',
    /近侍・月主の役職/,
  );
  const dictionary = byName.get('dictionary');
  const add = (dictionary?.options ?? []).find(
    option => option['name'] === 'add',
  );
  const target = (
    (add?.['options'] ?? []) as Array<Record<string, unknown>>
  ).find(option => option['name'] === 'target');
  assert.match(String(target?.['description'] ?? ''), /近侍・月主の役職/);
  const transcribe = byName.get('transcribe');
  for (const name of ['start', 'stop']) {
    const sub = (transcribe?.options ?? []).find(
      option => option['name'] === name,
    );
    assert.match(String(sub?.['description'] ?? ''), /メンバー全員が使えます/);
  }
  const descriptions = JSON.stringify(commands);
  assert.doesNotMatch(
    descriptions,
    /にはサーバー管理権限|（サーバー管理権限が必要）/,
  );
});
