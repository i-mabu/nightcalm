import {Readable} from 'node:stream';
import {
  AudioPlayerStatus,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  StreamType,
} from '@discordjs/voice';
import type {
  AudioPlayer,
  DiscordGatewayAdapterCreator,
  VoiceConnection,
} from '@discordjs/voice';
import type {BotId} from '../../platform/config.js';
import type {DictionaryEntry, Store} from '../../platform/database/index.js';
import {logger} from '../../platform/logger.js';
import {truncateToCodePoints} from '../../platform/text.js';
import {applyDictionary, resolveDictionary} from './dictionary.js';
import type {AudioSynthesizer, SpeakerStyle} from './engine.js';
import {SpeechQueue} from './queue.js';
import type {SpeechQueueItem} from './queue.js';
import {resolveReadAloudSettings} from './settings.js';
import type {ReadAloudSettings} from './settings.js';
import type {VoiceTranscriber} from './transcribe.js';

interface GuildVoiceSession {
  connection: VoiceConnection;

  player: AudioPlayer;

  channelId: string;

  queue: SpeechQueue;

  receiveAudio: boolean;

  recovering: boolean;
}

/**
 * ------------------
 * 音声サービスの依存一式
 * ------------------
 * store は設定・辞書・許可判定、synthesizer はキャッシュ付き合成を受け持つ。
 * transcriber が null の構成では文字起こしだけが使えず、読み上げは通常どおり動く。
 */
export interface ReadAloudServiceDeps {
  botId: BotId;

  store: Store;

  synthesizer: AudioSynthesizer;

  transcriber: VoiceTranscriber | null;
}

const MAX_SPEECH_CHARS = 5_000;

/**
 * ------------------
 * サーバー別ボイスセッションの統括
 * ------------------
 * サーバーごとに接続・再生・キューを1組だけ持ち、join と leave はサーバー単位で直列化する。
 * 設定と辞書は投入時ではなく再生直前に解決するため、待ち行列の間に変えた設定も次の1件から効く。
 */
export class ReadAloudVoiceService {
  private readonly sessions = new Map<string, GuildVoiceSession>();

  private speakersCache: {speakers: SpeakerStyle[]; fetchedAt: number} | null =
    null;

  private speakersInFlight: Promise<SpeakerStyle[]> | null = null;

  private readonly sessionChains = new Map<string, Promise<unknown>>();

  private serializeSession<T>(
    guildId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const previous = this.sessionChains.get(guildId) ?? Promise.resolve();
    const current = previous.then(run, run);
    this.sessionChains.set(guildId, current);
    void current
      .catch(() => undefined)
      .finally(() => {
        if (this.sessionChains.get(guildId) === current) {
          this.sessionChains.delete(guildId);
        }
      });
    return current;
  }

  constructor(private readonly deps: ReadAloudServiceDeps) {}

  isAllowedGuild(guildId: string): boolean {
    return this.deps.store.isAllowedGuild(guildId);
  }

  resolvedSettings(guildId: string, userId?: string): ReadAloudSettings {
    return resolveReadAloudSettings(this.deps.store, guildId, userId).settings;
  }

  updateSettings(args: {
    scope: 'guild' | 'user';
    guildId: string;
    userId: string;
    actor: string;
    patch: Partial<ReadAloudSettings>;
  }): ReadAloudSettings {
    const scopeId = args.scope === 'guild' ? args.guildId : args.userId;
    const base = this.resolvedSettings(
      args.guildId,
      args.scope === 'user' ? args.userId : undefined,
    );
    const next: ReadAloudSettings = {...base, ...args.patch};
    if (args.scope === 'user') {
      delete next.transcribe_enabled;
      delete next.transcribe_channel_id;
    }
    this.deps.store.putReadAloudSettings(
      args.scope,
      scopeId,
      JSON.stringify(next),
      args.actor,
    );
    return next;
  }

  resetSettings(args: {
    scope: 'guild' | 'user';
    guildId: string;
    userId: string;
    actor: string;
  }): boolean {
    const scopeId = args.scope === 'guild' ? args.guildId : args.userId;
    return this.deps.store.deleteReadAloudSettings(
      args.scope,
      scopeId,
      args.actor,
    );
  }

  addDictionaryEntry(args: {
    scope: 'guild' | 'user';
    guildId: string;
    userId: string;
    word: string;
    reading: string;
    actor: string;
  }): void {
    const scopeId = args.scope === 'guild' ? args.guildId : args.userId;
    this.deps.store.putDictionaryEntry({
      scope: args.scope,
      scopeId,
      word: args.word,
      reading: args.reading,
      actor: args.actor,
    });
  }

  removeDictionaryEntry(args: {
    scope: 'guild' | 'user';
    guildId: string;
    userId: string;
    word: string;
  }): boolean {
    const scopeId = args.scope === 'guild' ? args.guildId : args.userId;
    const before = this.deps.store.listDictionaryEntries(args.scope, scopeId);
    if (!before.some(entry => entry.word === args.word)) return false;
    this.deps.store.deleteDictionaryEntry(args.scope, scopeId, args.word);
    return true;
  }

  listDictionaryEntries(args: {
    scope: 'guild' | 'user';
    guildId: string;
    userId: string;
  }): DictionaryEntry[] {
    const scopeId = args.scope === 'guild' ? args.guildId : args.userId;
    return this.deps.store.listDictionaryEntries(args.scope, scopeId);
  }

  async listSpeakers(): Promise<SpeakerStyle[]> {
    const now = Date.now();
    if (
      this.speakersCache &&
      now - this.speakersCache.fetchedAt < 10 * 60_000
    ) {
      return this.speakersCache.speakers.map(speaker => ({...speaker}));
    }
    if (!this.speakersInFlight) {
      this.speakersInFlight = this.deps.synthesizer
        .listSpeakers()
        .then(speakers => {
          this.speakersCache = {speakers, fetchedAt: Date.now()};
          return speakers;
        })
        .finally(() => {
          this.speakersInFlight = null;
        });
    }
    const speakers = await this.speakersInFlight;
    return speakers.map(speaker => ({...speaker}));
  }

  async speakerLabel(speakerId: number): Promise<string> {
    try {
      const speakers = await this.listSpeakers();
      const found = speakers.find(speaker => speaker.id === speakerId);
      if (found)
        return `${found.character}（${found.style}）［ID：${speakerId}］`;
    } catch {
      // ------------------
      // 話者一覧を引けなくても設定表示は止めず、IDだけの表示に倒す
      // ------------------
    }
    return `ID：${speakerId}`;
  }

  async join(
    guildId: string,
    channelId: string,
    adapterCreator: DiscordGatewayAdapterCreator,
    options?: {receiveAudio?: boolean},
  ): Promise<void> {
    if (!guildId || !channelId)
      throw new Error('サーバーとチャンネルの情報が不足しています');
    return this.serializeSession(guildId, () =>
      this.joinLocked(guildId, channelId, adapterCreator, options),
    );
  }

  private async joinLocked(
    guildId: string,
    channelId: string,
    adapterCreator: DiscordGatewayAdapterCreator,
    options?: {receiveAudio?: boolean},
  ): Promise<void> {
    this.leaveLocked(guildId);

    const receiveAudio =
      options?.receiveAudio ?? this.transcriptionConfig(guildId).enabled;
    const connection = joinVoiceChannel({
      guildId,
      channelId,
      adapterCreator,
      selfDeaf: !receiveAudio,
      selfMute: false,
    });
    const player = createAudioPlayer();
    connection.subscribe(player);
    const session: GuildVoiceSession = {
      connection,
      player,
      channelId,
      receiveAudio,
      recovering: false,
      queue: new SpeechQueue({
        processItem: item => this.playItem(guildId, session, item),
        onItemError: error =>
          logger.error('audio_item_failed', {
            bot_id: this.deps.botId,
            guild_id: guildId,
            error: error instanceof Error ? error.message : String(error),
          }),
        isActive: () =>
          this.sessions.get(guildId) === session &&
          connection.state.status !== VoiceConnectionStatus.Destroyed,
      }),
    };
    this.sessions.set(guildId, session);
    connection.on('stateChange', (oldState, newState) => {
      if (newState.status === VoiceConnectionStatus.Destroyed) {
        if (this.sessions.get(guildId) === session)
          this.sessions.delete(guildId);
        this.deps.transcriber?.stop(guildId);
        logger.info('voice_connection_destroyed', {
          bot_id: this.deps.botId,
          guild_id: guildId,
        });
      }
    });
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      if (session.recovering) return;
      session.recovering = true;
      void (async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
          ]);
        } catch {
          if (this.sessions.get(guildId) === session) connection.destroy();
        } finally {
          session.recovering = false;
        }
      })();
    });
    connection.on('error', error =>
      logger.error('voice_connection_error', {
        guild_id: guildId,
        error: error.message,
      }),
    );
    player.on('error', error =>
      logger.error('audio_player_error', {
        guild_id: guildId,
        error: error.message,
      }),
    );
    logger.info('voice_join_requested', {
      bot_id: this.deps.botId,
      guild_id: guildId,
      channel_id: channelId,
    });
    void entersState(connection, VoiceConnectionStatus.Ready, 25_000)
      .then(() => {
        logger.info('voice_connected', {
          bot_id: this.deps.botId,
          guild_id: guildId,
          channel_id: channelId,
        });

        const transcription = this.transcriptionConfig(guildId);
        if (
          transcription.enabled &&
          transcription.channelId &&
          session.receiveAudio
        ) {
          this.deps.transcriber?.start(
            guildId,
            connection,
            transcription.channelId,
          );
        }
      })
      .catch((error: unknown) => {
        logger.error('voice_connection_timeout', {
          bot_id: this.deps.botId,
          guild_id: guildId,
          error: error instanceof Error ? error.message : String(error),
        });
        if (this.sessions.get(guildId) === session) {
          this.sessions.delete(guildId);
          connection.destroy();
        }
      });
  }

  async leave(guildId: string): Promise<void> {
    return this.serializeSession(guildId, async () => {
      this.leaveLocked(guildId);
    });
  }

  private leaveLocked(guildId: string): void {
    const session = this.sessions.get(guildId);
    if (!session) return;
    this.deps.transcriber?.stop(guildId);
    this.sessions.delete(guildId);
    session.queue.clear();
    session.player.stop(true);
    session.connection.destroy();
    logger.info('voice_left', {bot_id: this.deps.botId, guild_id: guildId});
  }

  async leaveAll(): Promise<void> {
    for (const guildId of [...this.sessions.keys()]) {
      await this.leave(guildId);
    }
  }

  isConnected(guildId: string): boolean {
    const session = this.sessions.get(guildId);
    return session?.connection.state.status === VoiceConnectionStatus.Ready;
  }

  sessionChannelId(guildId: string): string | null {
    return this.sessions.get(guildId)?.channelId ?? null;
  }

  async leaveIfAlone(
    guildId: string,
    nonBotMemberCount: number,
  ): Promise<void> {
    if (nonBotMemberCount > 0) return;
    if (!this.sessions.has(guildId)) return;
    logger.info('voice_auto_leave_alone', {
      bot_id: this.deps.botId,
      guild_id: guildId,
    });
    await this.leave(guildId);
  }

  async speak(
    guildId: string,
    rawText: string,
    userId?: string,
    settingsOverride?: Partial<ReadAloudSettings>,
  ): Promise<void> {
    const session = this.sessions.get(guildId);
    if (!session)
      throw new Error(
        'ボイスチャンネルに接続していません。先に /join で接続してください',
      );
    const text = truncateToCodePoints(rawText.trim(), MAX_SPEECH_CHARS);
    if (!text) throw new Error('読み上げる文章が空です');
    const item: SpeechQueueItem = {
      text,
      ...(userId ? {userId} : {}),
      ...(settingsOverride ? {settingsOverride} : {}),
    };
    session.queue.enqueue(item);
  }

  async maybeReadMessage(
    guildId: string,
    userId: string | undefined,
    text: string,
  ): Promise<void> {
    if (!guildId || !text.trim() || !this.sessions.has(guildId)) return;
    const snapshot = resolveReadAloudSettings(this.deps.store, guildId, userId);
    if (!snapshot.settings.enabled) return;

    if (!this.isAllowedGuild(guildId)) return;
    await this.speak(guildId, text, userId);
  }

  transcriptionConfig(guildId: string): {
    enabled: boolean;
    channelId: string | null;
  } {
    const settings = resolveReadAloudSettings(
      this.deps.store,
      guildId,
    ).settings;
    return {
      enabled: settings.transcribe_enabled === true,
      channelId: settings.transcribe_channel_id ?? null,
    };
  }

  async startTranscription(args: {
    guildId: string;
    textChannelId: string;
    actor: string;
    adapterCreator: DiscordGatewayAdapterCreator;
  }): Promise<void> {
    if (!this.deps.transcriber) {
      throw new Error(
        '文字起こしエンジンが未設定です。管理者に NIGHTCALM_STT_BASE_URL の設定を確認するようお問い合わせください',
      );
    }
    const session = this.sessions.get(args.guildId);
    if (!session) {
      throw new Error(
        'ボイスチャンネルに接続していません。先に /join で接続してください',
      );
    }
    this.updateSettings({
      scope: 'guild',
      guildId: args.guildId,
      userId: args.actor,
      actor: args.actor,
      patch: {
        transcribe_enabled: true,
        transcribe_channel_id: args.textChannelId,
      },
    });
    if (!session.receiveAudio) {
      await this.join(args.guildId, session.channelId, args.adapterCreator, {
        receiveAudio: true,
      });

      return;
    }
    this.deps.transcriber.start(
      args.guildId,
      session.connection,
      args.textChannelId,
    );
  }

  stopTranscription(guildId: string, actor: string): void {
    this.deps.transcriber?.stop(guildId);
    this.updateSettings({
      scope: 'guild',
      guildId,
      userId: actor,
      actor,
      patch: {transcribe_enabled: false},
    });
  }

  transcriptionActive(guildId: string): boolean {
    return this.deps.transcriber?.isActive(guildId) ?? false;
  }

  private async playItem(
    guildId: string,
    session: GuildVoiceSession,
    item: SpeechQueueItem,
  ): Promise<void> {
    const isCurrent = () => this.sessions.get(guildId) === session;
    await entersState(session.connection, VoiceConnectionStatus.Ready, 25_000);
    if (!isCurrent()) return;
    const settingsSnapshot = resolveReadAloudSettings(
      this.deps.store,
      guildId,
      item.userId,
    );
    const dictionary = resolveDictionary(this.deps.store, guildId, item.userId);
    const settings = settingsSnapshot.settings;
    const audio = await this.deps.synthesizer.synthesize({
      text: applyDictionary(item.text, dictionary.entries),
      speakerId: item.settingsOverride?.speaker_id ?? settings.speaker_id,
      speed: item.settingsOverride?.speed ?? settings.speed,
      volume: item.settingsOverride?.volume ?? settings.volume,
      cacheRevision: `${settingsSnapshot.revision}:${dictionary.revision}`,
    });

    if (!isCurrent()) return;
    const resource = createAudioResource(Readable.from(audio), {
      inputType: StreamType.Arbitrary,
    });
    await this.playAndWait(session, resource);
    logger.info('audio_playback_completed', {
      bot_id: this.deps.botId,
      guild_id: guildId,
      queue_remaining: session.queue.size,
    });
  }

  private playAndWait(
    session: GuildVoiceSession,
    resource: ReturnType<typeof createAudioResource>,
  ): Promise<void> {
    const {player} = session;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timers: NodeJS.Timeout[] = [];
      const cleanup = () => {
        for (const timer of timers) clearTimeout(timer);
        player.off('error', onError);
        player.off(AudioPlayerStatus.Idle, onIdle);
      };
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const onError = (error: Error) => finish(error);
      const onIdle = () => finish();
      player.on('error', onError);
      player.on(AudioPlayerStatus.Idle, onIdle);

      timers.push(
        setTimeout(() => {
          if (player.state.status !== AudioPlayerStatus.Playing) {
            finish(new Error('読み上げの再生を開始できませんでした'));
          }
        }, 30_000),
      );
      timers.push(
        setTimeout(
          () => finish(new Error('読み上げの再生が時間内に終わりませんでした')),
          10 * 60_000,
        ),
      );
      for (const timer of timers) timer.unref?.();

      player.play(resource);
    });
  }
}
