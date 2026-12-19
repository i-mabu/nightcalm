import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/platform/database/index.js';
import {
  buildRecruitmentButtons,
  buildRecruitmentEmbed,
  buildRecruitModal,
  parseRecruitCapacity,
} from '../src/surfaces/general/recruit.js';

function makeStore() {
  let tick = 0;
  return openDatabase({
    path: ':memory:',
    hooks: {
      clock: () => new Date(Date.UTC(2026, 11, 16, 13, 0, tick++)),
      randomId: prefix => `${prefix}test1`,
    },
  });
}

function createSample(store: ReturnType<typeof makeStore>, capacity = 2) {
  return store.createRecruitment({
    guildId: 'g1',
    creatorId: 'creator',
    title: 'VALORANT カスタム募集',
    schedule: '今日 21:00〜',
    body: '内容：カスタム\n参加条件：なし\nVC：集合VC',
    note: '初心者歓迎',
    capacity,
  });
}

test('parseRecruitCapacity: 数字・全角・「人」付きを通し、不正を弾く', () => {
  assert.equal(parseRecruitCapacity('4'), 4);
  assert.equal(parseRecruitCapacity(' ４人 '), 4);
  assert.equal(parseRecruitCapacity('50'), 50);
  assert.equal(parseRecruitCapacity('0'), null);
  assert.equal(parseRecruitCapacity('51'), null);
  assert.equal(parseRecruitCapacity('-1'), null);
  assert.equal(parseRecruitCapacity('2.5'), null);
  assert.equal(parseRecruitCapacity('たくさん'), null);
  assert.equal(parseRecruitCapacity(''), null);
});

test('募集の作成と参照: 入力がそのまま保存され open で始まる', () => {
  const store = makeStore();
  const recruitment = createSample(store);
  assert.equal(recruitment.status, 'open');
  assert.equal(recruitment.capacity, 2);
  assert.equal(recruitment.channelId, '');
  assert.deepEqual(store.getRecruitment(recruitment.id), recruitment);
  assert.equal(store.getRecruitment('missing'), null);
  assert.deepEqual(store.listRecruitmentParticipants(recruitment.id), []);
  store.close();
});

test('募集の作成: 定員が範囲外なら例外になる', () => {
  const store = makeStore();
  assert.throws(() => createSample(store, 0), /capacity/);
  assert.throws(() => createSample(store, 51), /capacity/);
  store.close();
});

test('参加: 定員まで入れて、超過は full・再参加は already になる', () => {
  const store = makeStore();
  const recruitment = createSample(store, 2);
  const first = store.joinRecruitment(recruitment.id, 'u1');
  assert.equal(first.outcome, 'joined');
  assert.deepEqual(first.participants, ['u1']);
  const second = store.joinRecruitment(recruitment.id, 'u2');
  assert.equal(second.outcome, 'joined');
  assert.deepEqual(second.participants, ['u1', 'u2']);
  const over = store.joinRecruitment(recruitment.id, 'u3');
  assert.equal(over.outcome, 'full');
  assert.deepEqual(over.participants, ['u1', 'u2']);
  const again = store.joinRecruitment(recruitment.id, 'u1');
  assert.equal(again.outcome, 'already');
  const missing = store.joinRecruitment('missing', 'u9');
  assert.equal(missing.outcome, 'not_found');
  assert.equal(missing.recruitment, null);
  store.close();
});

test('辞退: 空きが出れば再び参加でき、未参加の辞退は not_joined', () => {
  const store = makeStore();
  const recruitment = createSample(store, 1);
  store.joinRecruitment(recruitment.id, 'u1');
  assert.equal(store.joinRecruitment(recruitment.id, 'u2').outcome, 'full');
  const left = store.leaveRecruitment(recruitment.id, 'u1');
  assert.equal(left.outcome, 'left');
  assert.deepEqual(left.participants, []);
  assert.equal(store.joinRecruitment(recruitment.id, 'u2').outcome, 'joined');
  assert.equal(
    store.leaveRecruitment(recruitment.id, 'u1').outcome,
    'not_joined',
  );
  assert.equal(store.leaveRecruitment('missing', 'u1').outcome, 'not_found');
  store.close();
});

test('締切と再開: 締切中は参加できず、辞退はでき、再開で戻る', () => {
  const store = makeStore();
  const recruitment = createSample(store, 2);
  store.joinRecruitment(recruitment.id, 'u1');
  const closed = store.setRecruitmentStatus(recruitment.id, 'closed');
  assert.equal(closed?.recruitment.status, 'closed');
  assert.notEqual(closed?.recruitment.closedAt, null);
  assert.equal(store.joinRecruitment(recruitment.id, 'u2').outcome, 'closed');
  assert.equal(store.leaveRecruitment(recruitment.id, 'u1').outcome, 'left');
  const reopened = store.setRecruitmentStatus(recruitment.id, 'open');
  assert.equal(reopened?.recruitment.status, 'open');
  assert.equal(reopened?.recruitment.closedAt, null);
  assert.equal(store.joinRecruitment(recruitment.id, 'u2').outcome, 'joined');
  assert.equal(store.setRecruitmentStatus('missing', 'closed'), null);
  store.close();
});

test('投稿先の記録と削除: メッセージIDを書き戻し、削除で参加者も消える', () => {
  const store = makeStore();
  const recruitment = createSample(store);
  store.joinRecruitment(recruitment.id, 'u1');
  assert.equal(store.setRecruitmentMessage(recruitment.id, 'c1', 'm1'), true);
  const saved = store.getRecruitment(recruitment.id);
  assert.equal(saved?.channelId, 'c1');
  assert.equal(saved?.messageId, 'm1');
  assert.equal(store.deleteRecruitment(recruitment.id), true);
  assert.equal(store.getRecruitment(recruitment.id), null);
  assert.deepEqual(store.listRecruitmentParticipants(recruitment.id), []);
  store.close();
});

test('モーダル: テンプレート5項目を持ち、内容欄に雛形が入る', () => {
  const json = buildRecruitModal().toJSON();
  assert.equal(json.custom_id, 'recruit:create');
  const rows = json.components as Array<{
    components: Array<{custom_id?: string; value?: string}>;
  }>;
  const inputs = rows.map(row => row.components[0]);
  assert.deepEqual(
    inputs.map(input => input?.custom_id),
    ['title', 'schedule', 'body', 'capacity', 'note'],
  );
  const body = inputs[2];
  assert.match(body?.value ?? '', /参加条件：/);
});

test('埋め込みとボタン: 満員で参加ボタンが無効化され、締切表示になる', () => {
  const store = makeStore();
  const recruitment = createSample(store, 2);
  const open = buildRecruitmentEmbed(recruitment, ['u1']).toJSON();
  assert.match(open.title ?? '', /^/);
  const openButtons = buildRecruitmentButtons(recruitment, ['u1']).toJSON();
  assert.equal(openButtons.components[0]?.disabled, false);

  const full = buildRecruitmentEmbed(recruitment, ['u1', 'u2']).toJSON();
  assert.match(full.title ?? '', /^/);
  const fullButtons = buildRecruitmentButtons(recruitment, [
    'u1',
    'u2',
  ]).toJSON();
  assert.equal(fullButtons.components[0]?.disabled, true);
  assert.equal(
    (fullButtons.components[0] as {label?: string} | undefined)?.label,
    '満員です',
  );
  assert.equal(fullButtons.components[1]?.disabled, false);

  const closed = {...recruitment, status: 'closed' as const};
  const closedEmbed = buildRecruitmentEmbed(closed, ['u1']).toJSON();
  assert.match(closedEmbed.title ?? '', /^/);
  const closedButtons = buildRecruitmentButtons(closed, ['u1']).toJSON();
  assert.equal(closedButtons.components[0]?.disabled, true);
  assert.equal(closedButtons.components[1]?.disabled, true);
  assert.equal(
    (closedButtons.components[2] as {label?: string} | undefined)?.label,
    '再開する',
  );
  store.close();
});
