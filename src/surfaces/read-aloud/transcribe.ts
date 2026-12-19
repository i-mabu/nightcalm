import {EndBehaviorType} from '@discordjs/voice';
import type {VoiceConnection} from '@discordjs/voice';
import prism from 'prism-media';
import {logger} from '../../platform/logger.js';

/**
 * ------------------
 * モノラルPCMのWAV包み
 * ------------------
 * 16bitモノラルのサンプル列へ44バイトの RIFF ヘッダーを付ける。sampleRate は
 * そのまま書き込むだけで検証しないため、呼び出し側が実際のレートと一致させる。
 */
export function encodeWavPcm16Mono(
  samples: Int16Array,
  sampleRate: number,
): Buffer {
  const dataSize = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    buffer.writeInt16LE(samples[i]!, 44 + i * 2);
  }
  return buffer;
}

/**
 * ------------------
 * 48kHzステレオから16kHzモノラルへの変換
 * ------------------
 * 左右の平均でモノラル化し、3サンプル平均で16kHzへ落とす。末尾の半端な
 * フレームとサンプルは切り捨て、whisper が受け付ける形式に寄せる。
 */
export function downmixStereo48kToMono16k(pcm: Buffer): Int16Array {
  const frames = Math.floor(pcm.length / 4);
  const mono48 = new Int32Array(frames);
  for (let i = 0; i < frames; i++) {
    const left = pcm.readInt16LE(i * 4);
    const right = pcm.readInt16LE(i * 4 + 2);
    mono48[i] = Math.round((left + right) / 2);
  }
  const outLength = Math.floor(frames / 3);
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const sum = mono48[i * 3]! + mono48[i * 3 + 1]! + mono48[i * 3 + 2]!;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(sum / 3)));
  }
  return out;
}

/**
 * ------------------
 * 文字起こしエンジンの口
 * ------------------
 * WAVバイト列を受け取り、認識結果の文字列を返す最小の約束。空文字は
 * 発言として投稿しない合図として扱われる。
 */
export interface SttEngine {
  transcribe(wav: Buffer): Promise<string>;
}

/**
 * ------------------
 * whisper系サーバーへの文字起こし依頼
 * ------------------
 * /inference へ multipart で音声と言語（既定 ja）を送る。応答は1MiBを上限に読み、
 * 打ち切りは既定180秒で、text が文字列でなければ空文字として返す。
 */
export class WhisperSttEngine implements SttEngine {
  private readonly baseUrl: string;
  private readonly language: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(args: {
    baseUrl: string;
    language?: string;
    fetchFn?: typeof fetch;

    timeoutMs?: number;
  }) {
    this.baseUrl = args.baseUrl.replace(/\/+$/, '');
    this.language = args.language ?? 'ja';
    this.fetchFn = args.fetchFn ?? fetch;
    this.timeoutMs =
      args.timeoutMs !== undefined &&
      Number.isFinite(args.timeoutMs) &&
      args.timeoutMs > 0
        ? args.timeoutMs
        : 180_000;
  }

  async transcribe(wav: Buffer): Promise<string> {
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(wav)], {type: 'audio/wav'}),
      'audio.wav',
    );
    form.append('response_format', 'json');
    form.append('language', this.language);
    const response = await this.fetchFn(`${this.baseUrl}/inference`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(
        `文字起こしエンジンがエラー（HTTP ${response.status}）を返しました`,
      );
    }

    const declared = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > 1_048_576) {
      throw new Error('文字起こしエンジンの応答が大きすぎます');
    }
    const text = await response.text();
    if (text.length > 1_048_576)
      throw new Error('文字起こしエンジンの応答が大きすぎます');
    let data: {text?: unknown};
    try {
      data = JSON.parse(text) as {text?: unknown};
    } catch {
      throw new Error('文字起こしエンジンの応答形式が不正です');
    }
    return typeof data.text === 'string' ? data.text.trim() : '';
  }
}

/**
 * ------------------
 * 文字起こし統括の依存一式
 * ------------------
 * 表示名の解決・Bot判定・投稿先への送信は外から注入し、この層は受信と変換に専念する。
 * displayName が null のメンバーは名前不明として投稿される。
 */
export interface VoiceTranscriberDeps {
  botId: string;

  engine: SttEngine;

  displayName: (guildId: string, userId: string) => string | null;

  isBotUser: (guildId: string, userId: string) => boolean;

  post: (guildId: string, channelId: string, content: string) => Promise<void>;
}

/**
 * ------------------
 * メンション記法の無効化
 * ------------------
 * @everyone・@here とユーザー・ロール・チャンネルのメンションへゼロ幅空白を挟み、
 * 認識結果や表示名経由で通知が飛ばないようにする。Markdown の無効化は含まない。
 */
export function neutralizeMentions(text: string): string {
  return text
    .replaceAll('@everyone', '@\u200beveryone')
    .replaceAll('@here', '@\u200bhere')
    .replace(/<(@[!&]?|#)/g, '<\u200b$1');
}

function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_~|>#[\]()])/g, '\\$1');
}

/**
 * ------------------
 * 文字起こし投稿の分割
 * ------------------
 * 先頭に発言者名を付け、1投稿1900文字以内へコードポイント単位で割る。
 * 名前は Markdown も無効化するが本文はメンション無効化のみで、空の本文では名前だけの投稿になる。
 */
export function transcriptionPosts(name: string, text: string): string[] {
  const prefix = `🗣️ **${escapeMarkdown(neutralizeMentions(name))}**: `;
  const body = neutralizeMentions(text);
  const posts: string[] = [];
  let rest = body;
  let first = true;
  while (rest.length > 0) {
    const head = first ? prefix : '';
    const budget = 1900 - head.length;
    if (Array.from(rest).length <= budget) {
      posts.push(head + rest);
      break;
    }
    const chunk = Array.from(rest).slice(0, budget).join('');
    posts.push(head + chunk);
    rest = rest.slice(chunk.length);
    first = false;
  }
  return posts.length > 0 ? posts : [prefix.trimEnd()];
}

interface ActiveTranscription {
  connection: VoiceConnection;
  channelId: string;
  onSpeakingStart: (userId: string) => void;
  inFlight: Set<string>;
  disposers: Set<() => void>;
  postChain: Promise<void>;
}

const MIN_PCM_BYTES = 57_600;
const MAX_PCM_BYTES = 192_000 * 120;

/**
 * ------------------
 * 発言受信から投稿までの統括
 * ------------------
 * サーバーごとに1接続だけを購読し、メンバーごとの発言を1.2秒の無音で区切る。
 * 0.3秒未満と120秒超の発言は捨て、認識と投稿はサーバー単位で直列化して順序を保つ。
 */
export class VoiceTranscriber {
  private readonly active = new Map<string, ActiveTranscription>();

  constructor(private readonly deps: VoiceTranscriberDeps) {}

  isActive(guildId: string): boolean {
    return this.active.has(guildId);
  }

  channelId(guildId: string): string | null {
    return this.active.get(guildId)?.channelId ?? null;
  }

  start(guildId: string, connection: VoiceConnection, channelId: string): void {
    const existing = this.active.get(guildId);
    if (existing && existing.connection === connection) {
      existing.channelId = channelId;
      return;
    }
    this.stop(guildId);
    const entry: ActiveTranscription = {
      connection,
      channelId,
      inFlight: new Set<string>(),
      disposers: new Set<() => void>(),
      postChain: Promise.resolve(),
      onSpeakingStart: (userId: string) => {
        this.handleSpeakingStart(guildId, userId);
      },
    };
    this.active.set(guildId, entry);
    connection.receiver.speaking.on('start', entry.onSpeakingStart);
    logger.info('transcription_started', {
      bot_id: this.deps.botId,
      guild_id: guildId,
      channel_id: channelId,
    });
  }

  stop(guildId: string): void {
    const entry = this.active.get(guildId);
    if (!entry) return;
    this.active.delete(guildId);
    entry.connection.receiver.speaking.off('start', entry.onSpeakingStart);
    for (const dispose of [...entry.disposers]) {
      try {
        dispose();
      } catch {
        // ------------------
        // 既に壊れた受信ストリームの後始末失敗で、残りの停止処理を止めない
        // ------------------
      }
    }
    entry.disposers.clear();
    logger.info('transcription_stopped', {
      bot_id: this.deps.botId,
      guild_id: guildId,
    });
  }

  private handleSpeakingStart(guildId: string, userId: string): void {
    const entry = this.active.get(guildId);
    if (!entry) return;
    if (entry.inFlight.has(userId)) return;
    if (this.deps.isBotUser(guildId, userId)) return;
    entry.inFlight.add(userId);

    const opusStream = entry.connection.receiver.subscribe(userId, {
      end: {behavior: EndBehaviorType.AfterSilence, duration: 1200},
    });
    const decoder = new prism.opus.Decoder({
      rate: 48000,
      channels: 2,
      frameSize: 960,
    });
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let overflow = false;
    let settled = false;
    const deadline = setTimeout(() => {
      overflow = true;
      opusStream.destroy();
      decoder.destroy();
    }, 125_000);
    deadline.unref?.();
    const dispose = () => {
      overflow = true;
      opusStream.destroy();
      decoder.destroy();
    };
    entry.disposers.add(dispose);
    decoder.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_PCM_BYTES) {
        overflow = true;
        return;
      }
      chunks.push(chunk);
    });
    const finish = (failed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      entry.disposers.delete(dispose);
      entry.inFlight.delete(userId);
      if (failed || overflow || totalBytes < MIN_PCM_BYTES) return;
      if (this.active.get(guildId) !== entry) return;
      const pcm = Buffer.concat(chunks);
      const channelId = entry.channelId;
      entry.postChain = entry.postChain.then(async () => {
        if (this.active.get(guildId) !== entry) return;
        await this.transcribeAndPost(guildId, channelId, userId, pcm);
      });
    };
    decoder.on('end', () => finish(false));
    decoder.on('error', (error: Error) => {
      logger.warn('transcription_decode_failed', {
        bot_id: this.deps.botId,
        guild_id: guildId,
        user_id: userId,
        error: error.message,
      });
      finish(true);
    });
    opusStream.on('error', () => {
      decoder.destroy();
      finish(true);
    });
    opusStream.pipe(decoder);
  }

  private async transcribeAndPost(
    guildId: string,
    channelId: string,
    userId: string,
    pcm: Buffer,
  ): Promise<void> {
    try {
      const wav = encodeWavPcm16Mono(downmixStereo48kToMono16k(pcm), 16000);
      const text = await this.deps.engine.transcribe(wav);
      if (!text) return;
      const name = this.deps.displayName(guildId, userId) ?? '（名前不明）';
      for (const post of transcriptionPosts(name, text)) {
        await this.deps.post(guildId, channelId, post);
      }
    } catch (error) {
      logger.warn('transcription_failed', {
        bot_id: this.deps.botId,
        guild_id: guildId,
        user_id: userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
