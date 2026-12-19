import {GatewayIntentBits} from 'discord.js';
import type {BotId, Config} from '../../platform/config.js';
import {READ_ALOUD_COMMANDS} from '../../surfaces/read-aloud/commands.js';
import {
  AudioCache,
  AudioSynthesizer,
  VoicevoxEngine,
} from '../../surfaces/read-aloud/engine.js';
import {registerReadAloudEvents} from '../../surfaces/read-aloud/events.js';
import {ReadAloudVoiceService} from '../../surfaces/read-aloud/service.js';
import {
  VoiceTranscriber,
  WhisperSttEngine,
} from '../../surfaces/read-aloud/transcribe.js';
import {createBotRuntime, installCommandSync, loginBot} from '../runtime.js';
import type {BotHandle} from '../runtime.js';

/**
 * ------------------
 * 読み上げBotのID限定
 * ------------------
 * BotIdのうち言ノ葉（read_aloud_a）と紡言（read_aloud_b）だけを許す。他BotのIDでは読み上げ起動関数を呼べないようにするための限定。
 */
export type ReadAloudBotId = Extract<BotId, 'read_aloud_a' | 'read_aloud_b'>;

/**
 * ------------------
 * 音声合成・文字起こし付き読み上げBotの起動
 * ------------------
 * VOICEVOXによる音声合成と容量・期限付きの音声キャッシュを用意し、STTのURLがある場合だけWhisper文字起こしを有効化する（無い場合はnullで無効）。停止時に全ボイス接続から離れる後片付けを登録してからログインし、失敗時はruntimeを止めて例外を投げ直す。
 */
export async function startReadAloudBot(
  config: Config,
  botId: ReadAloudBotId,
): Promise<BotHandle> {
  const runtime = createBotRuntime(config, botId, {
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,

      GatewayIntentBits.MessageContent,
    ],
  });
  try {
    const {store, client} = runtime;
    const synthesizer = new AudioSynthesizer(
      new VoicevoxEngine({baseUrl: config.voicevoxBaseUrl}),
      new AudioCache({
        dir: config.audioCacheDir,
        maxBytes: config.audioCacheMaxMb * 1024 * 1024,
        ttlMs: config.audioCacheTtlHours * 60 * 60 * 1000,
      }),
    );

    const transcriber = config.sttBaseUrl
      ? new VoiceTranscriber({
          botId,
          engine: new WhisperSttEngine({
            baseUrl: config.sttBaseUrl,
            language: config.sttLanguage,
          }),
          displayName: (guildId, userId) => {
            const guild = client.guilds.cache.get(guildId);
            return guild?.members.cache.get(userId)?.displayName ?? null;
          },

          isBotUser: (guildId, userId) =>
            userId === client.user?.id ||
            client.guilds.cache.get(guildId)?.members.cache.get(userId)?.user
              .bot === true,
          post: async (guildId, channelId, content) => {
            const channel = await client.channels.fetch(channelId);
            if (channel?.isTextBased() && 'send' in channel) {
              await channel.send({content, allowedMentions: {parse: []}});
            }
          },
        })
      : null;
    const service = new ReadAloudVoiceService({
      botId,
      store,
      synthesizer,
      transcriber,
    });
    registerReadAloudEvents({botId, client, service});
    runtime.onStop(() => service.leaveAll());

    installCommandSync(client, botId, READ_ALOUD_COMMANDS);

    return await loginBot(runtime, config.bots[botId].token);
  } catch (error) {
    await runtime.stop().catch(() => undefined);
    throw error;
  }
}
