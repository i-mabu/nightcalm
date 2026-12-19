import assert from 'node:assert/strict';
import {test} from 'node:test';
import {GuildSettings} from '../src/platform/guild-settings.js';
import {GuildState} from '../src/surfaces/shared/state.js';
import {
  expectedGameErrorMessage,
  formatMemberMessage,
  hasServerAdminPermission,
  isAdminCommand,
  truncateToCodePoints,
} from '../src/surfaces/shared/shared.js';
import {openDatabase} from '../src/platform/database/index.js';

test('hasServerAdminPermission: Administrator / Manage Server のどちらかで可', () => {
  assert.equal(hasServerAdminPermission(8n), true);
  assert.equal(hasServerAdminPermission(32n), true);
  assert.equal(hasServerAdminPermission(8n | 1024n), true);
  assert.equal(hasServerAdminPermission(1024n), false);
  assert.equal(hasServerAdminPermission(0n), false);
  assert.equal(hasServerAdminPermission(null), false);
  assert.equal(hasServerAdminPermission(undefined), false);
});

test('isAdminCommand: 一般コマンドと shop list / ticket close は一般可', () => {
  for (const name of ['omikuji', 'points', 'lottery', 'buy', 'ai']) {
    assert.equal(isAdminCommand(name, ''), false, name);
  }
  assert.equal(isAdminCommand('shop', 'list'), false);
  assert.equal(isAdminCommand('shop', 'add'), true);
  assert.equal(isAdminCommand('ticket', 'close'), false);
  assert.equal(isAdminCommand('ticket', 'panel'), true);
  assert.equal(isAdminCommand('welcome', 'set'), true);
  assert.equal(isAdminCommand('tsukigakure', 'room'), true);
});

test('formatMemberMessage: placeholder を置換する', () => {
  const text = formatMemberMessage(
    '{user} さん、{server} へようこそ！（{username} / {user_id}）',
    '42',
    'taro',
    'テスト鯖',
  );
  assert.equal(text, '<@42> さん、テスト鯖 へようこそ！（taro / 42）');
});

test('formatMemberMessage: 2,000コードポイントで切り詰める', () => {
  const text = formatMemberMessage('あ'.repeat(3000), '1', 'u', 's');
  assert.equal(Array.from(text).length, 2000);
});

test('truncateToCodePoints: サロゲートペアを割らない', () => {
  assert.equal(truncateToCodePoints('a𐮷b', 2), 'a𐮷');
});

test('expectedGameErrorMessage: 既知エラーを文面へ、未知は undefined', () => {
  assert.equal(
    expectedGameErrorMessage(new Error('insufficient points')),
    '実行できませんでした。ポイントが足りません。残高を確認して、もう一度お試しください。',
  );
  assert.equal(
    expectedGameErrorMessage(new Error('omikuji already drawn today')),
    'おみくじを引けませんでした。本日はすでに引いています。日付が変わってから、もう一度お試しください。',
  );
  assert.equal(
    expectedGameErrorMessage(new Error('shop item already owned')),
    '購入できませんでした。この商品はすでに購入済みです。別の商品をお選びください。',
  );
  assert.equal(
    expectedGameErrorMessage(new Error('shop item not found')),
    '購入できませんでした。指定された商品が見つかりません。商品IDを確認して、もう一度お試しください。',
  );
  assert.equal(
    expectedGameErrorMessage(new Error('shop item is disabled')),
    '購入できませんでした。この商品は現在販売されていません。販売中の商品をお選びください。',
  );
  assert.equal(expectedGameErrorMessage(new Error('boom')), undefined);
});

test('GuildSettings: 保存・取得・無効化と、旧形式 null の読み替え', () => {
  const store = openDatabase({path: ':memory:'});
  try {
    const settings = new GuildSettings(store);
    assert.equal(settings.get('g1', 'autorole', null), null);

    settings.set('g1', 'autorole', {user_role_id: 'r1'});
    assert.deepEqual(settings.get('g1', 'autorole', null), {
      user_role_id: 'r1',
    });

    store.setGuildFeatureSetting('g1', 'member_join', 'null');
    assert.equal(settings.get('g1', 'member_join', null), null);

    settings.set('g1', 'autorole', null);
    assert.equal(settings.get('g1', 'autorole', null), null);
    assert.equal(store.getGuildFeatureSettings('g1').has('autorole'), false);

    settings.set('g1', 'log.message_edit', 'c9');
    assert.equal(settings.get('g1', 'log.message_edit', ''), 'c9');
  } finally {
    store.close();
  }
});

test('GuildState: 在室数カウントとギルド単位の破棄', () => {
  const state = new GuildState();
  state.voiceChannels.set('g1:u1', 'vc1');
  state.voiceChannels.set('g1:u2', 'vc1');
  state.voiceChannels.set('g1:u3', 'vc2');
  state.voiceChannels.set('g2:u1', 'vc1');
  assert.equal(state.countOccupants('g1', 'vc1'), 2);
  assert.equal(state.countOccupants('g1', 'vc2'), 1);
  assert.equal(state.countOccupants('g1', 'none'), 0);

  state.setMemberName('g1', 'u1', 'たろう');
  assert.equal(state.memberName('g1', 'u1', '?'), 'たろう');
  assert.equal(state.memberName('g1', 'u9', '?'), '?');

  state.guildNames.set('g1', 'テスト鯖');
  state.memberRoles.set('g1:u1', new Set(['r1']));
  state.channelParents.set('g1:vc1', 'cat1');
  state.clearGuild('g1');
  assert.equal(state.guildNames.has('g1'), false);
  assert.equal(state.memberRoles.size, 0);
  assert.equal(state.channelParents.size, 0);

  assert.equal(state.voiceChannels.size, 1);
  assert.equal(state.countOccupants('g2', 'vc1'), 1);
});
