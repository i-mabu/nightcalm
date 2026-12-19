import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openDatabase} from '../src/platform/database/index.js';
import type {AudioSynthesizer} from '../src/surfaces/read-aloud/engine.js';
import {ReadAloudVoiceService} from '../src/surfaces/read-aloud/service.js';

function makeService(): {service: ReadAloudVoiceService; synthesized: number} {
  const store = openDatabase({path: ':memory:'});
  const counter = {synthesized: 0};
  const synthesizer = {
    synthesize: async () => {
      counter.synthesized += 1;
      return Buffer.alloc(0);
    },
  } as unknown as AudioSynthesizer;
  const service = new ReadAloudVoiceService({
    botId: 'read_aloud_a',
    store,
    synthesizer,
    transcriber: null,
  });
  return {service, synthesized: counter.synthesized};
}

test('speak without a session throws the parity error', async () => {
  const {service} = makeService();
  await assert.rejects(
    () => service.speak('g1', 'テスト'),
    /ボイスチャンネルに接続していません。先に \/join で接続してください/,
  );
});

test('maybeReadMessage without a session is a no-op', async () => {
  const {service, synthesized} = makeService();
  await service.maybeReadMessage('g1', 'u1', 'こんにちは');
  await service.maybeReadMessage('', 'u1', 'こんにちは');
  await service.maybeReadMessage('g1', 'u1', '   ');
  assert.equal(synthesized, 0);
});

test('leave and leaveIfAlone without a session are no-ops', async () => {
  const {service} = makeService();
  await service.leave('g1');
  await service.leaveIfAlone('g1', 0);
  assert.equal(service.isConnected('g1'), false);
  assert.equal(service.sessionChannelId('g1'), null);
});

test('join validates guild and channel ids', async () => {
  const {service} = makeService();
  await assert.rejects(
    () => service.join('', 'c1', (() => ({})) as never),
    /サーバーとチャンネルの情報が不足しています/,
  );
});
