import {GatewayIntentBits, Partials} from 'discord.js';
import type {Config} from '../../platform/config.js';
import {GuildState} from '../../surfaces/shared/state.js';
import type {GuildDeps} from '../../surfaces/shared/deps.js';
import {BACKSTAGE_COMMANDS} from '../../surfaces/shared/commands.js';
import {registerBackstageEvents} from '../../surfaces/backstage/events.js';
import {createBotRuntime, installCommandSync, loginBot} from '../runtime.js';
import type {BotHandle} from '../runtime.js';

/**
 * ------------------
 * 影縫（backstage）の組み立てとログイン
 * ------------------
 * メンバー・メッセージ本文・ボイス状態・招待のIntentとMessageのPartialでruntimeを作り、影縫用イベントとコマンド一覧を登録してからログインする。途中で失敗したらruntimeを止めて例外を投げ直す。
 */
export async function startBackstageBot(config: Config): Promise<BotHandle> {
  const runtime = createBotRuntime(config, 'backstage', {
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildInvites,
    ],
    partials: [Partials.Message],
  });
  try {
    const {client} = runtime;
    const deps: GuildDeps = {
      ...runtime.accessDeps,
      state: new GuildState(),
      client,
      llamaBaseUrl: config.llamaBaseUrl,
    };
    registerBackstageEvents(deps);

    installCommandSync(client, 'backstage', BACKSTAGE_COMMANDS);

    return await loginBot(runtime, config.bots.backstage.token);
  } catch (error) {
    await runtime.stop().catch(() => undefined);
    throw error;
  }
}
