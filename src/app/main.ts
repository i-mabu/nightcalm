import {
  duplicateTokenBotGroups,
  loadConfig,
  missingTokenBots,
  selectBotIds,
} from '../platform/config.js';
import type {BotId, Config} from '../platform/config.js';
import {logger, setLogLevel} from '../platform/logger.js';
import type {BotHandle} from './runtime.js';
import {startBackstageBot} from './bots/backstage.js';
import {startGeneralBot} from './bots/general.js';
import {startReadAloudBot} from './bots/read-aloud.js';
import {startTsuyuBot} from './bots/tsuyu.js';

/**
 * ------------------
 * BotIdごとの起動関数表
 * ------------------
 * BotIdから各Botの起動関数への対応表で、読み上げ2体は同じ起動関数へBotIdを渡して分ける。表自体は凍結し、起動対象の選択結果を引くためだけに使う。
 */
export const BOT_STARTERS: Readonly<
  Record<BotId, (config: Config) => Promise<BotHandle>>
> = Object.freeze({
  general: startGeneralBot,
  backstage: startBackstageBot,
  tsuyu: startTsuyuBot,
  read_aloud_a: config => startReadAloudBot(config, 'read_aloud_a'),
  read_aloud_b: config => startReadAloudBot(config, 'read_aloud_b'),
});

/**
 * ------------------
 * Bot1体あたりの停止待ち上限
 * ------------------
 * stopAllが各Botの停止完了を待つ上限（ミリ秒）を表す。超えたBotはエラーログに残して次へ進み、停止処理自体を取り消しはしない。
 */
export const BOT_STOP_TIMEOUT_MS = 10_000;

/**
 * ------------------
 * 起動済みBotの逆順停止
 * ------------------
 * 起動順と逆に1体ずつ止め、1体の失敗や時間切れがあっても残りの停止を続ける。失敗はログへ残すだけで、例外は投げない。
 * @param timeoutMs 1体ごとの停止待ち上限（ミリ秒）
 */
export async function stopAll(
  handles: readonly BotHandle[],
  timeoutMs: number = BOT_STOP_TIMEOUT_MS,
): Promise<void> {
  for (const handle of [...handles].reverse()) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeout = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs);
      });
      const result = await Promise.race([
        handle.stop().then(() => 'stopped' as const),
        timeout,
      ]);
      if (result === 'timeout') {
        logger.error('bot_stop_timeout', {
          bot_id: handle.botId,
          timeout_ms: timeoutMs,
        });
      }
    } catch (error) {
      logger.error('bot_stop_failed', {bot_id: handle.botId, error});
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
}

/**
 * ------------------
 * 対象Botの選定と一括起動
 * ------------------
 * 引数で選ばれたBotのうちトークン設定済みのものを順に起動し、同じトークンの重複があれば1体も起動しない。選択不正・重複・全Botの起動失敗では終了コードを1にし、起動できるBotが無い場合はその旨をログに残して戻る。SIGINT/SIGTERMでは起動の完了を待ってから全Botを止め、2度目のシグナルで即時終了する。
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.logLevel);
  logger.debug('config_loaded', {log_level: config.logLevel});

  let targets: BotId[];
  try {
    targets = selectBotIds(argv);
  } catch (error) {
    logger.error('invalid_bot_selection', {error});
    process.exitCode = 1;
    return;
  }

  const missing = missingTokenBots(config, targets);
  for (const bot of missing) {
    logger.info('bot_skipped_missing_token', {
      bot_id: bot.id,
      display_name: bot.displayName,
      env_var: bot.tokenEnvName,
      legacy_env_var: bot.legacyTokenEnvName,
    });
  }
  const runnable = targets.filter(id => config.bots[id].token !== null);
  if (runnable.length === 0) {
    logger.info('no_runnable_bots', {
      hint: '起動できるBotがありません。.env.exampleを参照し、トークンの環境変数を設定してください。',
    });
    return;
  }

  const duplicateGroups = duplicateTokenBotGroups(config, runnable);
  if (duplicateGroups.length > 0) {
    logger.error('duplicate_bot_token', {
      groups: duplicateGroups,
      hint: '同じトークンが複数のBotに設定されているため起動できませんでした。環境変数を確認してください。',
    });
    process.exitCode = 1;
    return;
  }
  if (config.allowedGuildIds.length === 0) {
    logger.warn('allowlist_empty', {
      hint: 'NIGHTCALM_ALLOWED_GUILD_IDS（旧名：NIGHTCALM_TRUSTED_GUILD_IDS）が未設定です。DBの許可リストも空の場合、Botはすべてのサーバーから退出します。',
    });
  }

  const handles: BotHandle[] = [];
  let shuttingDown = false;

  let startup: Promise<void> | null = null;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      logger.warn('shutdown_forced', {signal});
      process.exit(1);
    }
    shuttingDown = true;
    logger.info('shutdown_started', {signal, bots: handles.map(h => h.botId)});
    void (async () => {
      await startup?.catch(() => undefined);
      await stopAll(handles);
      logger.info('shutdown_complete', {signal});
      process.exit(0);
    })();
  };
  const onSigint = (): void => shutdown('SIGINT');
  const onSigterm = (): void => shutdown('SIGTERM');
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  let started = 0;
  startup = (async () => {
    for (const id of runnable) {
      if (shuttingDown) break;
      try {
        handles.push(await BOT_STARTERS[id](config));
        started += 1;
      } catch (error) {
        logger.error('bot_start_failed', {bot_id: id, error});
      }
    }
  })();
  await startup;

  if (!shuttingDown && started === 0) {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    logger.error('all_bots_failed_to_start', {bots: runnable});
    process.exitCode = 1;
  }
}
