import assert from 'node:assert/strict';
import {mkdtemp, readdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {normalizeAutoRole} from '../src/surfaces/backstage/autorole.js';
import {buildLogEmbed} from '../src/surfaces/backstage/log.js';
import {
  MessageCache,
  formatBytes,
} from '../src/surfaces/backstage/message-cache.js';
import {moveSticky} from '../src/surfaces/backstage/sticky.js';
import {threadLogSettingKey} from '../src/surfaces/backstage/thread-log.js';
import {
  parseVcAutoCounters,
  parseVcAutoLobbies,
  parseVcAutoTemps,
  tempVoiceChannelName,
  toKanjiNumeral,
} from '../src/surfaces/backstage/vc-auto.js';
import {
  resolveVoiceLogChannel,
  voiceLogSettingKey,
} from '../src/surfaces/backstage/voice-log.js';
import {
  fetchSiteNotifyPage,
  formatSiteNotification,
  pollSiteNotifyKind,
  type SiteNotificationItem,
  type SiteNotifyDeps,
} from '../src/surfaces/notify/site-notify.js';
import {
  applyDictionary,
  mergeDictionaryEntries,
} from '../src/surfaces/read-aloud/dictionary.js';
import {
  AudioCache,
  AudioSynthesizer,
  VoicevoxEngine,
} from '../src/surfaces/read-aloud/engine.js';
import {SpeechQueue} from '../src/surfaces/read-aloud/queue.js';
import {ReadAloudVoiceService} from '../src/surfaces/read-aloud/service.js';
import {resolveReadAloudSettings} from '../src/surfaces/read-aloud/settings.js';
import {
  WhisperSttEngine,
  neutralizeMentions,
  transcriptionPosts,
} from '../src/surfaces/read-aloud/transcribe.js';
import {
  PresenceCycle,
  formatElapsedMinutes,
  presencePhase,
} from '../src/features/presence/presence.js';
import {openDatabase} from '../src/platform/database/index.js';
import type {DictionaryEntry} from '../src/platform/database/index.js';

test('queue: clear 直後に積んだ項目が処理されずに残らない', async () => {
  const processed: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const queue = new SpeechQueue({
    processItem: async item => {
      if (item.text === 'first') await gate;
      processed.push(item.text);
    },
  });
  queue.enqueue({text: 'first'});
  queue.enqueue({text: 'dropped'});
  queue.clear();
  queue.enqueue({text: 'after-clear'});
  release();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(processed, ['first', 'after-clear']);
});

test('queue: onItemError が例外を投げても後続が処理される', async () => {
  const processed: string[] = [];
  const queue = new SpeechQueue({
    processItem: async item => {
      if (item.text === 'bad') throw new Error('boom');
      processed.push(item.text);
    },
    onItemError: () => {
      throw new Error('logger boom');
    },
  });
  queue.enqueue({text: 'bad'});
  queue.enqueue({text: 'good'});
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(processed, ['good']);
});

function entry(word: string, reading: string): DictionaryEntry {
  return {entryId: `entry_${word}`, word, reading};
}

test('dictionary: 置換結果へ後続エントリが再マッチしない（連鎖置換防止）', () => {
  const entries = mergeDictionaryEntries([[entry('A', 'B'), entry('B', 'C')]]);
  assert.equal(applyDictionary('AとB', entries), 'BとC');
});

test('settings: 壊れた JSON・範囲外の値を安全に解決する', () => {
  const source = {
    getReadAloudSettings(scope: string) {
      if (scope === 'global') return {settingsJson: 'null', revision: 1};
      if (scope === 'guild') {
        return {
          settingsJson: JSON.stringify({
            speed: 99,
            volume: -1,
            speaker_id: -3,
            enabled: true,
          }),
          revision: 1,
        };
      }
      return {settingsJson: '[]', revision: 1};
    },
  };
  const resolved = resolveReadAloudSettings(source, 'g1', 'u1');
  assert.equal(resolved.settings.enabled, true);
  assert.equal(resolved.settings.speed, 2.0);
  assert.equal(resolved.settings.volume, 0.0);
  assert.equal(resolved.settings.speaker_id, 1);
});

test('autorole: 文字列でない保存値は未設定として落とす', () => {
  assert.deepEqual(
    normalizeAutoRole({user_role_id: 123 as never, bot_role_id: '  '}),
    {},
  );
  assert.deepEqual(normalizeAutoRole('broken' as never), {});
  assert.deepEqual(normalizeAutoRole({role_id: ' r1 '}), {user_role_id: 'r1'});
});

test('logs: 未知の種別は設定キーにならない', () => {
  assert.equal(voiceLogSettingKey('message_edit', ''), 'message_edit');
  assert.equal(voiceLogSettingKey('../../autorole', ''), '');
  assert.equal(
    voiceLogSettingKey('voice_category', ' cat1 '),
    'voice.category.cat1',
  );
  assert.equal(threadLogSettingKey('thread', ''), 'thread');
  assert.equal(threadLogSettingKey('autorole', ''), '');
});

test('voice-log: 壊れた保存値は送信先として使わない', () => {
  const settings = new Map<string, unknown>([
    ['log.voice.channel.ch1', 12345],
    ['log.voice', 'all'],
  ]);
  assert.equal(resolveVoiceLogChannel(settings, 'ch1', '', 'join'), 'all');
});

test('log embed: 合計6000字上限に収まる', () => {
  const embed = buildLogEmbed({
    title: 't'.repeat(300),
    color: -1,
    description: 'd'.repeat(5000),
    fields: Array.from({length: 25}, (_, i) => ({
      name: `n${i}`.repeat(100),
      value: 'v'.repeat(2000),
    })),
  }).toJSON();
  const total =
    (embed.title?.length ?? 0) +
    (embed.description?.length ?? 0) +
    (embed.fields ?? []).reduce(
      (sum, f) => sum + f.name.length + f.value.length,
      0,
    );
  assert.ok(total <= 6000, `total=${total}`);
  assert.equal(buildLogEmbed({title: '', color: 0}).toJSON().title, 'ログ');
});

test('message-cache: 編集で最新扱いになり、取得結果は複製', () => {
  const cache = new MessageCache({maxEntries: 2});
  const base = {
    guildId: 'g1',
    channelId: 'c1',
    authorId: 'u1',
    authorName: '名前',
    content: '本文',
    attachmentCount: 0,
  };
  cache.put({...base, messageId: 'm1'});
  cache.put({...base, messageId: 'm2'});
  cache.updateContent('g1', 'c1', 'm1', '編集後');
  cache.put({...base, messageId: 'm3'});
  assert.equal(cache.get('g1', 'c1', 'm2'), null);
  const got = cache.get('g1', 'c1', 'm1');
  assert.equal(got?.content, '編集後');
  got!.content = '書き換え';
  assert.equal(cache.get('g1', 'c1', 'm1')?.content, '編集後');
  assert.equal(formatBytes(Number.NaN), '0B');
  assert.equal(new MessageCache({maxEntries: 0}).size, 0);
});

test('vc-auto: 壊れた保存値を検証して取り出す', () => {
  assert.deepEqual(parseVcAutoLobbies('broken'), []);
  assert.deepEqual(
    parseVcAutoLobbies([
      {lobby_id: 'l1', category_id: 5, mode: 'numbered'},
      {x: 1},
      null,
    ]),
    [{lobby_id: 'l1', category_id: '', mode: 'numbered'}],
  );
  assert.deepEqual(
    parseVcAutoTemps([{channel_id: 'c1'}, {channel_id: 'c2', owner_id: 'u1'}]),
    [{channel_id: 'c2', owner_id: 'u1'}],
  );
  assert.deepEqual(parseVcAutoCounters({a: 3, b: -1, c: 'x'}), {a: 3});
  assert.equal(toKanjiNumeral(100_000_000), '100000000');
  assert.ok(!tempVoiceChannelName('😀'.repeat(100)).includes('�'));
});

test('sticky: 確保に失敗したら削除も投稿もしない', async () => {
  let sends = 0;
  let deletes = 0;
  const deps = {
    client: {
      channels: {
        fetch: async () => ({
          isTextBased: () => true,
          isDMBased: () => false,
          send: async () => {
            sends += 1;
            return {id: 'new1'};
          },
          messages: {
            delete: async () => {
              deletes += 1;
            },
          },
        }),
      },
    },
    store: {
      getStickyMessage: () => ({
        guildId: 'g1',
        channelId: 'c1',
        messageId: 'old1',
        content: '固定',
      }),
      updateStickyMessageId: () => {
        throw new Error('already claimed');
      },
    },
  };
  const result = await moveSticky(deps as never, {
    guildId: 'g1',
    channelId: 'c1',
    messageId: 'old1',
    content: '固定',
  });
  assert.equal(result, null);
  assert.equal(sends, 0);
  assert.equal(deletes, 0);
});

function siteItem(
  id: number,
  overrides: Partial<SiteNotificationItem> = {},
): SiteNotificationItem {
  return {
    id,
    number: `A-${id}`,
    displayName: `user${id}`,
    summary: '概要',
    createdAt: '2026-12-13',
    ...overrides,
  };
}

test('site-notify: 空欄・長文フィールドでも送信可能な形にする', () => {
  const message = formatSiteNotification(
    'application',
    siteItem(1, {summary: '', displayName: 'あ'.repeat(3000)}),
  );
  assert.equal(message.fields[2]?.value, '（なし）');
  assert.ok(Array.from(message.fields[1]!.value).length <= 1024);
});

test('site-notify: latestId が巻き戻ったらカーソルを合わせ直す', async () => {
  let cursor: number | null = 100;
  const notified: number[] = [];
  const deps: SiteNotifyDeps = {
    fetchPage: async () => ({items: [siteItem(3)], latestId: 3}),
    getCursor: () => cursor,
    setCursor: (_kind, lastId) => {
      cursor = lastId;
    },
    notify: async (_kind, item) => {
      notified.push(item.id);
    },
  };
  const outcome = await pollSiteNotifyKind(deps, 'application');
  assert.equal(outcome.initialized, true);
  assert.equal(cursor, 3);
  assert.deepEqual(notified, []);
});

test('site-notify: 重複 id は1回だけ通知する', async () => {
  let cursor: number | null = 0;
  const notified: number[] = [];
  const deps: SiteNotifyDeps = {
    fetchPage: async () => ({
      items: [siteItem(1), siteItem(1), siteItem(2)],
      latestId: 2,
    }),
    getCursor: () => cursor,
    setCursor: (_kind, lastId) => {
      cursor = lastId;
    },
    notify: async (_kind, item) => {
      notified.push(item.id);
    },
  };
  await pollSiteNotifyKind(deps, 'contact');
  assert.deepEqual(notified, [1, 2]);
});

test('site-notify: 不正な接続先と小数 id を弾く', async () => {
  await assert.rejects(
    () => fetchSiteNotifyPage('file:///etc/passwd', 's', 'contact', 0),
    /ベースURLが不正です/,
  );
  const fakeFetch = (async () =>
    new Response(JSON.stringify({items: [siteItem(1.5)], latestId: 2}), {
      status: 200,
    })) as typeof fetch;
  await assert.rejects(
    () =>
      fetchSiteNotifyPage('https://example.com/', 's', 'contact', 0, fakeFetch),
    /通知項目の形式が不正です/,
  );
});

test('presence: 負の時刻・非有限値でも壊れない', () => {
  assert.equal(presencePhase(-60_000), 1);
  assert.equal(presencePhase(Number.NaN), 0);
  assert.equal(formatElapsedMinutes(Number.NaN), '0分');
  const sent: string[] = [];
  const cycle = new PresenceCycle({
    displayName: 'あ'.repeat(300),
    watching: '見守り中',
    send: activity => sent.push(activity.name),
    clock: {
      now: () => 0,
      setTimeout: () => 1,
      clearTimeout: () => undefined,
    },
  });
  cycle.markReady();
  assert.ok(Array.from(sent[0]!).length <= 128);
});

function fakeWav(): Buffer {
  const audio = Buffer.alloc(100, 0);
  audio.write('RIFF', 0, 'ascii');
  audio.write('WAVE', 8, 'ascii');
  return audio;
}

test('engine: 壊れた話者エントリを落として返す', async () => {
  const engine = new VoicevoxEngine({
    baseUrl: 'http://voicevox.test',
    fetchFn: (async () =>
      new Response(
        JSON.stringify([
          {
            name: 'ずんだもん',
            styles: [
              {id: 3, name: 'ノーマル'},
              {id: 'x', name: '壊'},
            ],
          },
          {name: 123, styles: []},
          null,
        ]),
        {status: 200},
      )) as typeof fetch,
  });
  assert.deepEqual(await engine.listSpeakers(), [
    {id: 3, character: 'ずんだもん', style: 'ノーマル'},
  ]);
});

test('audio-cache: キーのパス脱出を弾き、壊れたキャッシュを消す', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nightcalm-rewrite-cache-'));
  const cache = new AudioCache({dir, maxBytes: 1024 * 1024, ttlMs: 60_000});
  await assert.rejects(
    () => cache.put('../evil', fakeWav()),
    /音声キャッシュのキーが不正です/,
  );
  const key = cache.keyFor({
    engine: 'e',
    text: 't',
    speakerId: 1,
    speed: 1,
    volume: 1,
    revision: 'r',
  });
  await writeFile(join(dir, `${key}.wav`), Buffer.alloc(100, 1));
  assert.equal(await cache.get(key), null);
  assert.deepEqual(await readdir(dir), []);
});

test('synthesizer: 同一キーの並行合成を1本に束ねる', async () => {
  let queryCalls = 0;
  const dir = await mkdtemp(join(tmpdir(), 'nightcalm-rewrite-synth-'));
  const synthesizer = new AudioSynthesizer(
    new VoicevoxEngine({
      baseUrl: 'http://voicevox.test',
      fetchFn: (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/audio_query')) {
          queryCalls += 1;
          await new Promise(resolve => setTimeout(resolve, 20));
          return new Response(JSON.stringify({speedScale: 1}), {status: 200});
        }
        return new Response(new Uint8Array(fakeWav()), {status: 200});
      }) as typeof fetch,
    }),
    new AudioCache({dir, maxBytes: 1024 * 1024, ttlMs: 60_000}),
  );
  const request = {
    text: 'テスト',
    speakerId: 1,
    speed: 1,
    volume: 1,
    cacheRevision: 'r',
  };
  const [a, b] = await Promise.all([
    synthesizer.synthesize(request),
    synthesizer.synthesize(request),
  ]);
  assert.equal(queryCalls, 1);
  assert.deepEqual(a, b);
});

test('transcribe: メンション無効化と長文分割', () => {
  assert.ok(!neutralizeMentions('@everyone <@123>').includes('@everyone'));
  const posts = transcriptionPosts('名前**', 'あ'.repeat(5000));
  assert.ok(posts.length >= 3);
  for (const post of posts) assert.ok(post.length <= 1900);
  assert.match(posts[0]!, /名前\\\*\\\*/);
});

test('transcribe: STT 取得にタイムアウト信号を付ける', async () => {
  let seenSignal: unknown = null;
  const engine = new WhisperSttEngine({
    baseUrl: 'http://127.0.0.1:8081',
    fetchFn: async (_url, init) => {
      seenSignal = init?.signal;
      return new Response(JSON.stringify({text: ' ok '}), {status: 200});
    },
  });
  assert.equal(await engine.transcribe(Buffer.from([0])), 'ok');
  assert.ok(seenSignal instanceof AbortSignal);
});

test('service: User 設定へ文字起こし設定を複製しない', () => {
  const store = openDatabase({path: ':memory:'});
  try {
    const service = new ReadAloudVoiceService({
      botId: 'read_aloud_a',
      store,
      synthesizer: {} as never,
      transcriber: null,
    });
    service.updateSettings({
      scope: 'guild',
      guildId: 'g1',
      userId: 'admin',
      actor: 'admin',
      patch: {
        transcribe_enabled: true,
        transcribe_channel_id: '123456789012345678',
      },
    });
    service.updateSettings({
      scope: 'user',
      guildId: 'g1',
      userId: 'u1',
      actor: 'u1',
      patch: {speed: 1.2},
    });

    service.updateSettings({
      scope: 'guild',
      guildId: 'g1',
      userId: 'admin',
      actor: 'admin',
      patch: {transcribe_enabled: false, transcribe_channel_id: null},
    });
    const resolved = service.resolvedSettings('g1', 'u1');
    assert.equal(resolved.transcribe_enabled, false);
    assert.equal(resolved.transcribe_channel_id, null);
    assert.equal(resolved.speed, 1.2);
  } finally {
    store.close();
  }
});

test('service: 話者一覧の並行取得を束ね、複製を返す', async () => {
  const store = openDatabase({path: ':memory:'});
  try {
    let calls = 0;
    const service = new ReadAloudVoiceService({
      botId: 'read_aloud_a',
      store,
      synthesizer: {
        listSpeakers: async () => {
          calls += 1;
          await new Promise(resolve => setTimeout(resolve, 10));
          return [{id: 1, character: 'ずんだもん', style: 'ノーマル'}];
        },
      } as never,
      transcriber: null,
    });
    const [a, b] = await Promise.all([
      service.listSpeakers(),
      service.listSpeakers(),
    ]);
    assert.equal(calls, 1);
    a[0]!.character = '書き換え';
    assert.equal(b[0]?.character, 'ずんだもん');
    assert.equal((await service.listSpeakers())[0]?.character, 'ずんだもん');
  } finally {
    store.close();
  }
});
