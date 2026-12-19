import {createHash, randomUUID} from 'node:crypto';
import {
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import {join} from 'node:path';

/**
 * ------------------
 * WAVヘッダーの簡易判定
 * ------------------
 * 44バイト以上で RIFF / WAVE の印があるかだけを見る。fmt や data の中身までは
 * 検証しないため、壊れた音声の最終判定は再生側に委ねる。
 */
export function isWav(audio: Buffer): boolean {
  return (
    audio.byteLength >= 44 &&
    audio.toString('ascii', 0, 4) === 'RIFF' &&
    audio.toString('ascii', 8, 12) === 'WAVE'
  );
}

/**
 * ------------------
 * 話速・音量の範囲内への丸め
 * ------------------
 * 有限でない値は下限に倒し、それ以外は下限と上限の間へ収める。
 * 合成クエリへの反映とキャッシュキーの正規化で同じ丸め方を共用する。
 */
export function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.min(maximum, value));
}

const MAX_JSON_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;

const MAX_SYNTHESIS_CHARS = 10_000;

async function readResponseCapped(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('音声合成エンジンの応答が大きすぎます');
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes)
      throw new Error('音声合成エンジンの応答が大きすぎます');
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('音声合成エンジンの応答が大きすぎます');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * ------------------
 * 話速の下限
 * ------------------
 * 0.5倍。これより遅い指定は合成時もキャッシュキーでも0.5として扱う。
 */
export const SPEED_MIN = 0.5;
/**
 * ------------------
 * 話速の上限
 * ------------------
 * 2.0倍。これより速い指定は合成時もキャッシュキーでも2.0として扱う。
 */
export const SPEED_MAX = 2.0;
/**
 * ------------------
 * 音量の下限
 * ------------------
 * 0.0（無音）。負の指定は合成時もキャッシュキーでも0.0として扱う。
 */
export const VOLUME_MIN = 0.0;
/**
 * ------------------
 * 音量の上限
 * ------------------
 * 2.0倍。これより大きい指定は合成時もキャッシュキーでも2.0として扱う。
 */
export const VOLUME_MAX = 2.0;

/**
 * ------------------
 * 差し替え可能な fetch
 * ------------------
 * VOICEVOX への通信口。テストでは偽の fetch を注入して、実エンジンなしに
 * 応答の検証やタイムアウトの扱いを確認できるようにする。
 */
export type FetchFn = typeof fetch;

/**
 * ------------------
 * VOICEVOX接続の指定
 * ------------------
 * baseUrl は接続先で、末尾スラッシュは生成時に落とす。問い合わせ系は20秒、
 * 合成は60秒が既定の打ち切りで、queryTimeoutMs と synthesisTimeoutMs で上書きできる。
 */
export interface VoicevoxEngineOptions {
  baseUrl: string;

  fetchFn?: FetchFn;

  queryTimeoutMs?: number;

  synthesisTimeoutMs?: number;
}

/**
 * ------------------
 * 話者スタイル1件分の表示情報
 * ------------------
 * VOICEVOX のキャラクター配下のスタイルを平らにした形。id が設定に保存される話者IDで、
 * character と style は一覧表示と検索に使う。
 */
export interface SpeakerStyle {
  id: number;

  character: string;

  style: string;
}

/**
 * ------------------
 * VOICEVOX HTTPクライアント
 * ------------------
 * 話者一覧の取得と、audio_query から synthesis までの2段合成を受け持つ。応答は
 * JSON 5MiB・音声64MiBを上限に読み、超過や形式不正は例外にして呼び出し側へ伝える。
 */
export class VoicevoxEngine {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly queryTimeoutMs: number;
  private readonly synthesisTimeoutMs: number;

  constructor(options: VoicevoxEngineOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? fetch;
    this.queryTimeoutMs = options.queryTimeoutMs ?? 20_000;
    this.synthesisTimeoutMs = options.synthesisTimeoutMs ?? 60_000;
  }

  get engineId(): string {
    return this.baseUrl;
  }

  async listSpeakers(): Promise<SpeakerStyle[]> {
    const response = await this.fetchFn(new URL(`${this.baseUrl}/speakers`), {
      method: 'GET',
      signal: AbortSignal.timeout(this.queryTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(
        `音声合成エンジンから話者一覧を取得できませんでした（HTTP ${response.status}）`,
      );
    }
    const parsed = JSON.parse(
      (await readResponseCapped(response, MAX_JSON_BYTES)).toString('utf8'),
    ) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error('音声合成エンジンの話者一覧の形式が不正です');
    }
    const speakers: SpeakerStyle[] = [];
    for (const character of parsed.slice(0, 1_000)) {
      if (!character || typeof character !== 'object') continue;
      const record = character as {name?: unknown; styles?: unknown};
      if (typeof record.name !== 'string' || !Array.isArray(record.styles))
        continue;
      for (const style of record.styles.slice(0, 100)) {
        if (!style || typeof style !== 'object') continue;
        const styleRecord = style as {id?: unknown; name?: unknown};
        if (
          typeof styleRecord.id !== 'number' ||
          !Number.isInteger(styleRecord.id) ||
          styleRecord.id < 0 ||
          typeof styleRecord.name !== 'string'
        ) {
          continue;
        }
        speakers.push({
          id: styleRecord.id,
          character: record.name.slice(0, 100),
          style: styleRecord.name.slice(0, 100),
        });
      }
    }
    return speakers.sort((a, b) => a.id - b.id);
  }

  async synthesize(
    text: string,
    speakerId: number,
    speed: number,
    volume: number,
  ): Promise<Buffer> {
    if (!text.trim()) throw new Error('読み上げる文章が空です');
    if (Array.from(text).length > MAX_SYNTHESIS_CHARS) {
      throw new Error('読み上げる文章が長すぎます');
    }
    if (!Number.isInteger(speakerId) || speakerId < 0) {
      throw new Error('話者IDが不正です');
    }
    const queryUrl = new URL(`${this.baseUrl}/audio_query`);
    queryUrl.searchParams.set('text', text);
    queryUrl.searchParams.set('speaker', String(speakerId));
    const queryResponse = await this.fetchFn(queryUrl, {
      method: 'POST',
      signal: AbortSignal.timeout(this.queryTimeoutMs),
    });
    if (!queryResponse.ok) {
      throw new Error(
        `音声合成の前処理に失敗しました（HTTP ${queryResponse.status}）`,
      );
    }
    const query = JSON.parse(
      (await readResponseCapped(queryResponse, MAX_JSON_BYTES)).toString(
        'utf8',
      ),
    ) as Record<string, unknown>;
    if (!query || typeof query !== 'object' || Array.isArray(query)) {
      throw new Error('音声合成エンジンの応答形式が不正です');
    }
    query['speedScale'] = clamp(speed, SPEED_MIN, SPEED_MAX);
    query['volumeScale'] = clamp(volume, VOLUME_MIN, VOLUME_MAX);

    const synthesisUrl = new URL(`${this.baseUrl}/synthesis`);
    synthesisUrl.searchParams.set('speaker', String(speakerId));
    const synthesisResponse = await this.fetchFn(synthesisUrl, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(query),
      signal: AbortSignal.timeout(this.synthesisTimeoutMs),
    });
    if (!synthesisResponse.ok) {
      throw new Error(
        `音声合成に失敗しました（HTTP ${synthesisResponse.status}）`,
      );
    }
    const audio = await readResponseCapped(synthesisResponse, MAX_AUDIO_BYTES);
    if (!isWav(audio))
      throw new Error(
        '音声合成エンジンから有効な音声データを受け取れませんでした',
      );
    return audio;
  }
}

/**
 * ------------------
 * 音声キャッシュの保持条件
 * ------------------
 * dir は保存先、maxBytes は合計容量の上限、ttlMs は最終アクセスからの保持期間。
 * 不正な値は生成時に512MiBと24時間へ倒し、now はテストで時刻を固定するための注入である。
 */
export interface AudioCacheOptions {
  dir: string;

  maxBytes: number;

  ttlMs: number;

  now?: () => number;
}

/**
 * ------------------
 * 音声キャッシュキーの材料
 * ------------------
 * エンジン接続先・本文・話者・話速・音量・revision の全てが一致したときだけ同じ音声とみなす。
 * revision には設定と辞書の版を入れ、辞書変更で古い読みを引かないようにする。
 */
export interface CacheKeyParams {
  engine: string;

  text: string;

  speakerId: number;

  speed: number;

  volume: number;

  revision: string;
}

interface CacheFile {
  path: string;
  size: number;
  modifiedAt: number;
}

/**
 * ------------------
 * 合成音声のファイルキャッシュ
 * ------------------
 * キーの SHA-256 をファイル名にし、一時ファイルへ書いてから rename で差し替える。
 * 期限切れ・容量超過・WAVでないファイルは取得時に消して未ヒット扱いにし、容量整理では古い順に追い出す。
 */
export class AudioCache {
  private readonly now: () => number;
  private readonly options: AudioCacheOptions;

  constructor(options: AudioCacheOptions) {
    this.options = {
      ...options,
      maxBytes:
        Number.isFinite(options.maxBytes) && options.maxBytes > 0
          ? Math.floor(options.maxBytes)
          : 512 * 1024 * 1024,
      ttlMs:
        Number.isFinite(options.ttlMs) && options.ttlMs > 0
          ? Math.floor(options.ttlMs)
          : 24 * 60 * 60 * 1000,
    };
    this.now = options.now ?? (() => Date.now());
  }

  keyFor(params: CacheKeyParams): string {
    const normalized = {
      engine: params.engine,
      text: params.text,
      speakerId: params.speakerId,
      speed: clamp(params.speed, SPEED_MIN, SPEED_MAX),
      volume: clamp(params.volume, VOLUME_MIN, VOLUME_MAX),
      revision: params.revision,
    };
    return createHash('sha256')
      .update(JSON.stringify(normalized))
      .digest('hex');
  }

  private pathFor(key: string): string {
    if (!/^[0-9a-f]{64}$/.test(key))
      throw new Error('音声キャッシュのキーが不正です');
    return join(this.options.dir, `${key}.wav`);
  }

  get maxBytes(): number {
    return this.options.maxBytes;
  }

  async get(key: string): Promise<Buffer | null> {
    const path = this.pathFor(key);
    try {
      const info = await stat(path);
      if (
        !info.isFile() ||
        info.size < 44 ||
        info.size > this.options.maxBytes ||
        this.now() - info.mtimeMs > this.options.ttlMs
      ) {
        await unlink(path).catch(() => undefined);
        return null;
      }
      const audio = await readFile(path);
      if (audio.byteLength > this.options.maxBytes || !isWav(audio)) {
        await unlink(path).catch(() => undefined);
        return null;
      }

      const now = new Date(this.now());
      await utimes(path, now, now).catch(() => undefined);
      return audio;
    } catch {
      return null;
    }
  }

  async put(key: string, audio: Buffer): Promise<void> {
    if (!isWav(audio))
      throw new Error('音声キャッシュへ保存するデータが音声形式ではありません');
    const path = this.pathFor(key);
    await mkdir(this.options.dir, {recursive: true, mode: 0o770});
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, audio, {mode: 0o660, flag: 'wx'});
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
    await this.enforceLimit(path);
  }

  private async enforceLimit(protectedPath: string): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.options.dir);
    } catch {
      return;
    }
    const scanned = await Promise.all(
      names.map(async (name): Promise<CacheFile | null> => {
        const path = join(this.options.dir, name);
        if (name.endsWith('.tmp')) {
          try {
            const info = await stat(path);
            if (info.isFile() && this.now() - info.mtimeMs > 60 * 60 * 1000) {
              await unlink(path).catch(() => undefined);
            }
          } catch {
            // ------------------
            // 一時ファイルの stat 失敗は他プロセスの掃除と競合しただけとして読み飛ばす
            // ------------------
          }
          return null;
        }
        if (!name.endsWith('.wav')) return null;
        try {
          const info = await stat(path);
          return info.isFile()
            ? {path, size: info.size, modifiedAt: info.mtimeMs}
            : null;
        } catch {
          // ------------------
          // 整理中に消えた .wav は容量計算から外すだけで、整理自体は続ける
          // ------------------
          return null;
        }
      }),
    );
    const files = scanned.filter((file): file is CacheFile => file !== null);
    const now = this.now();
    await Promise.all(
      files
        .filter(
          file =>
            file.path !== protectedPath &&
            now - file.modifiedAt > this.options.ttlMs,
        )
        .map(file => unlink(file.path).catch(() => undefined)),
    );
    const retained = files
      .filter(
        file =>
          file.path === protectedPath ||
          now - file.modifiedAt <= this.options.ttlMs,
      )
      .sort((a, b) => a.modifiedAt - b.modifiedAt);
    let total = retained.reduce((sum, file) => sum + file.size, 0);
    for (const file of retained) {
      if (total <= this.options.maxBytes) break;
      if (file.path === protectedPath) continue;
      await unlink(file.path).catch(() => undefined);
      total -= file.size;
    }
  }
}

/**
 * ------------------
 * 合成依頼1件分の指定
 * ------------------
 * 辞書適用済みの本文と話者・話速・音量に、設定と辞書の版を表す cacheRevision を添えた形。
 * 話速と音量はキー生成と合成の両方で範囲内に丸められる。
 */
export interface SynthesisRequest {
  text: string;

  speakerId: number;

  speed: number;

  volume: number;

  cacheRevision: string;
}

/**
 * ------------------
 * キャッシュ付き音声合成
 * ------------------
 * まずキャッシュを引き、同じキーへの同時依頼は進行中の合成を共有して二重合成を避ける。
 * 保存に失敗しても音声自体は返し、キャッシュ容量を超える音声は保存しない。
 */
export class AudioSynthesizer {
  private readonly inFlight = new Map<string, Promise<Buffer>>();

  constructor(
    private readonly engine: VoicevoxEngine,
    private readonly cache: AudioCache,
  ) {}

  async listSpeakers(): Promise<SpeakerStyle[]> {
    return this.engine.listSpeakers();
  }

  async synthesize(request: SynthesisRequest): Promise<Buffer> {
    if (!request.text.trim()) throw new Error('読み上げる文章が空です');
    const key = this.cache.keyFor({
      engine: this.engine.engineId,
      text: request.text,
      speakerId: request.speakerId,
      speed: request.speed,
      volume: request.volume,
      revision: request.cacheRevision,
    });
    const cached = await this.cache.get(key);
    if (cached) return cached;
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const task = (async (): Promise<Buffer> => {
      const audio = await this.engine.synthesize(
        request.text,
        request.speakerId,
        request.speed,
        request.volume,
      );

      if (audio.byteLength <= this.cache.maxBytes) {
        await this.cache.put(key, audio).catch(() => undefined);
      }
      return audio;
    })();
    this.inFlight.set(key, task);
    try {
      return await task;
    } finally {
      if (this.inFlight.get(key) === task) this.inFlight.delete(key);
    }
  }
}
