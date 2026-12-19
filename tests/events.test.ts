import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EventBus} from '../src/platform/events.js';

test('events: 購読したハンドラへペイロードが届き、解除で止まる', async () => {
  const bus = new EventBus();
  const seen: string[] = [];
  const off = bus.on('bot.ready', payload => {
    seen.push(payload.botId);
  });
  await bus.emit('bot.ready', {botId: 'general'});
  off();
  await bus.emit('bot.ready', {botId: 'tsuyu'});
  assert.deepEqual(seen, ['general']);
  assert.equal(bus.listenerCount('bot.ready'), 0);
});

test('events: ハンドラの例外は他のハンドラと発行元へ伝播しない', async () => {
  const bus = new EventBus();
  const seen: number[] = [];
  bus.on('points.changed', () => {
    throw new Error('boom');
  });
  bus.on('points.changed', payload => {
    seen.push(payload.balance);
  });
  await bus.emit('points.changed', {
    guildId: 'g1',
    userId: 'u1',
    delta: 1,
    balance: 2,
    reason: 'test',
  });
  assert.deepEqual(seen, [2]);
});

test('events: 購読の無いイベントは何もしない', async () => {
  const bus = new EventBus();
  await bus.emit('health.failed', {botId: 'general'});
  assert.equal(bus.listenerCount('health.failed'), 0);
});
