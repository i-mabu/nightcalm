import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BOT_IDS} from '../src/platform/config.js';
import {BOT_STARTERS, stopAll} from '../src/app/main.js';
import type {BotHandle} from '../src/app/runtime.js';

test('BOT_STARTERS covers every bot id exactly once', () => {
  assert.deepEqual(Object.keys(BOT_STARTERS).sort(), [...BOT_IDS].sort());
  for (const id of BOT_IDS) assert.equal(typeof BOT_STARTERS[id], 'function');
});

test('stopAll stops handles in reverse order and survives failures', async () => {
  const order: string[] = [];
  const handle = (botId: BotHandle['botId'], fail = false): BotHandle =>
    ({
      botId,
      stop: async () => {
        order.push(botId);
        if (fail) throw new Error('boom');
      },
    }) as BotHandle;
  await stopAll([
    handle('general'),
    handle('backstage', true),
    handle('tsuyu'),
  ]);
  assert.deepEqual(order, ['tsuyu', 'backstage', 'general']);
});
