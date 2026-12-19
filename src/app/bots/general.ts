import {Events, GatewayIntentBits} from 'discord.js';
import type {Config} from '../../platform/config.js';
import {logger} from '../../platform/logger.js';
import {GuildState} from '../../surfaces/shared/state.js';
import type {GuildDeps} from '../../surfaces/shared/deps.js';
import {buildGeneralCommands} from '../../surfaces/shared/commands.js';
import {
  handleGeneralGuildCreate,
  registerGeneralEvents,
} from '../../surfaces/general/events.js';
import {errorMessage} from '../../surfaces/shared/shared.js';
import {createBotRuntime, installCommandSync, loginBot} from '../runtime.js';
import type {BotHandle} from '../runtime.js';

/**
 * ------------------
 * 星燈（general）の組み立てとログイン
 * ------------------
 * Guildsだけの最小Intentでruntimeを作り、星燈用イベントとコマンド一覧を登録してからログインする。Ready時点では参加中の全サーバーへ初期処理を回し、サーバーごとの失敗はログに残して他へ進む。
 */
export async function startGeneralBot(config: Config): Promise<BotHandle> {
  const runtime = createBotRuntime(config, 'general', {
    intents: [GatewayIntentBits.Guilds],
  });
  try {
    const {client} = runtime;
    const deps: GuildDeps = {
      ...runtime.accessDeps,
      state: new GuildState(),
      client,
      llamaBaseUrl: config.llamaBaseUrl,
    };
    registerGeneralEvents(deps);

    installCommandSync(client, 'general', buildGeneralCommands());

    client.once(Events.ClientReady, readyClient => {
      for (const guild of readyClient.guilds.cache.values()) {
        void handleGeneralGuildCreate(deps, guild).catch((error: unknown) => {
          logger.error('guild_ready_record_failed', {
            bot_id: 'general',
            guild_id: guild.id,
            error: errorMessage(error),
          });
        });
      }
    });

    return await loginBot(runtime, config.bots.general.token);
  } catch (error) {
    await runtime.stop().catch(() => undefined);
    throw error;
  }
}
