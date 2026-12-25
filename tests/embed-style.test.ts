import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EMBED_COLORS} from '../src/platform/embed-style.js';
import {LOG_COLORS} from '../src/surfaces/backstage/log.js';
import {buildRolePanelEmbed} from '../src/surfaces/backstage/admin.js';
import {
  rankingEmbed,
  recentEmbed,
  statsEmbed,
} from '../src/domains/invite/invite-embeds.js';
import {buildRecruitmentEmbed} from '../src/surfaces/general/recruit.js';
import {resultEmbed} from '../src/surfaces/general/games-views.js';
import {buildTicketPanelEmbed} from '../src/surfaces/general/tickets.js';
import type {RecruitmentRecord} from '../src/platform/database/index.js';

function codePointLength(text: string): number {
  return Array.from(text).length;
}

test('埋め込み色: ログ用色は共通定義に対応付く', () => {
  assert.equal(LOG_COLORS.green, EMBED_COLORS.success);
  assert.equal(LOG_COLORS.red, EMBED_COLORS.danger);
  assert.equal(LOG_COLORS.orange, EMBED_COLORS.orange);
  assert.equal(LOG_COLORS.blue, EMBED_COLORS.primary);
});

test('募集埋め込み: 状態がタイトルに出て、50人でも上限内に全員並ぶ', () => {
  const recruitment: RecruitmentRecord = {
    id: 'r1',
    guildId: 'g1',
    channelId: 'c1',
    messageId: 'm1',
    creatorId: '123456789012345678',
    title: 'テスト募集',
    schedule: '今日 21:00〜',
    body: '内容：テスト',
    note: '初心者歓迎',
    capacity: 50,
    status: 'open',
    createdAt: 0,
    closedAt: null,
  };
  const participants = Array.from(
    {length: 50},
    (_, index) => `1234567890123456${String(index).padStart(2, '0')}`,
  );
  const embed = buildRecruitmentEmbed(recruitment, participants).toJSON();
  assert.match(embed.title ?? '', /^【満員】/);
  assert.equal(embed.color, EMBED_COLORS.warning);
  assert.ok((embed.fields ?? []).length <= 25);
  for (const field of embed.fields ?? []) {
    assert.ok(codePointLength(field.name) <= 256);
    assert.ok(codePointLength(field.value) <= 1024);
  }
  const shown = (embed.fields ?? []).map(field => field.value).join('\n');
  for (const userId of participants) {
    assert.ok(shown.includes(`<@${userId}>`));
  }
});

test('招待埋め込み: スナップショット系に色とタイムスタンプが付く', () => {
  const stats = statsEmbed({
    userId: 'u1',
    stats: {total: 3, active: 2, left: 1},
    link: null,
  }).toJSON();
  assert.equal(stats.color, EMBED_COLORS.primary);
  assert.ok(stats.timestamp);

  const ranking = rankingEmbed([
    {userId: 'u1', total: 3, active: 2, left: 1},
  ]).toJSON();
  assert.equal(ranking.color, EMBED_COLORS.warning);
  assert.ok(ranking.timestamp);

  const recent = recentEmbed([]).toJSON();
  assert.equal(recent.color, EMBED_COLORS.primary);
  assert.ok(recent.timestamp);
  assert.equal(recent.description, 'まだ参加の記録がありません。');
});

test('招待ランキング: 1行が上限を超えても空の説明文にならない', () => {
  const embed = rankingEmbed([
    {userId: 'u'.repeat(5000), total: 1, active: 1, left: 0},
  ]).toJSON();
  assert.ok((embed.description ?? '').length > 0);
  assert.ok(codePointLength(embed.description ?? '') <= 4000);
});

test('ゲーム結果埋め込み: 勝敗色が共通定義で、上限内に収まる', () => {
  const win = resultEmbed({
    title: 'あ'.repeat(300),
    description: 'い'.repeat(5000),
    outcome: 'win',
    delta: 10,
    balance: 100,
    fields: [{name: 'う'.repeat(300), value: 'え'.repeat(2000)}],
  }).toJSON();
  assert.equal(win.color, EMBED_COLORS.success);
  assert.ok(codePointLength(win.title ?? '') <= 256);
  assert.ok(codePointLength(win.description ?? '') <= 4096);
  for (const field of win.fields ?? []) {
    assert.ok(codePointLength(field.name) <= 256);
    assert.ok(codePointLength(field.value) <= 1024);
  }

  const jackpot = resultEmbed({
    title: 'スロット',
    description: 'ジャックポットです。',
    outcome: 'jackpot',
    delta: 50,
    balance: 150,
  }).toJSON();
  assert.equal(jackpot.color, EMBED_COLORS.warning);
});

test('パネル埋め込み: チケット・月隠れ・ロールで題名と色がそろう', () => {
  const ticket = buildTicketPanelEmbed('general').toJSON();
  assert.equal(ticket.title, '🎫 チケット受付');
  assert.equal(ticket.color, EMBED_COLORS.primary);
  assert.match(ticket.description ?? '', /チケットを開いてください/);

  const tsukigakure = buildTicketPanelEmbed('tsukigakure').toJSON();
  assert.equal(tsukigakure.title, '🌙 月隠れ相談受付');
  assert.equal(tsukigakure.color, EMBED_COLORS.muted);
  assert.match(tsukigakure.description ?? '', /非公開で相談できます/);

  const role = buildRolePanelEmbed('  ').toJSON();
  assert.equal(role.title, '🎭 ロールパネル');
  assert.equal(role.color, EMBED_COLORS.primary);
  assert.ok((role.description ?? '').length > 0);
});
