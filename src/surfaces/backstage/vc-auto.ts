import type {ChatInputCommandInteraction} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import type {GuildSettingsMap} from '../../platform/guild-settings.js';
import {errorMessage} from '../shared/shared.js';
import {
  createGuildCategory,
  createGuildChannel,
  deleteGuildChannel,
  findGuildCategoryByName,
  isGuildCategoryChannel,
  isNotFoundError,
  moveGuildMember,
} from '../shared/discord-ops.js';
import {replyEphemeral} from '../shared/reply.js';
import {auditAdminAction} from '../shared/audit.js';
import {truncateLines} from '../../platform/text.js';
import {
  countersOf,
  deriveBanquetBaseName,
  lobbiesOf,
  numberedVoiceChannelName,
  takeNextVcNumber,
  tempVoiceChannelName,
  tempsOf,
} from './vc-auto-logic.js';
import type {VcAutoLobby, VcAutoTemp} from './vc-auto-logic.js';

/**
 * ------------------
 * 一時VCの命名・設定解析の公開
 * ------------------
 * vc-auto-logic.js の命名（tempVoiceChannelName・numberedVoiceChannelName・
 * toKanjiNumeral・deriveBanquetBaseName）、採番（takeNextVcNumber）、
 * 保存値解析（parseVcAutoLobbies・parseVcAutoTemps・parseVcAutoCounters）
 * と関連型を vc-auto.js 経由で公開する。
 */
export {
  deriveBanquetBaseName,
  numberedVoiceChannelName,
  parseVcAutoCounters,
  parseVcAutoLobbies,
  parseVcAutoTemps,
  takeNextVcNumber,
  tempVoiceChannelName,
  toKanjiNumeral,
  type VcAutoCounters,
  type VcAutoLobby,
  type VcAutoTemp,
} from './vc-auto-logic.js';

/**
 * ------------------
 * vc-autoコマンドの登録・解除・一覧
 * ------------------
 * vc-auto 以外のコマンドでは false を返し、
 * set はロビー登録（ユーザー名方式は生成先カテゴリー必須、
 * 採番方式は基礎名を base 指定かロビー名から決める）、remove は登録解除、
 * それ以外はロビーと使用中一時VCの一覧表示として扱う。登録変更は監査ログへ残し、
 * 応答は本人だけに見える形で返す。サーバー外ではその旨を返して true とする。
 */
export async function handleVcAutoCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  if (interaction.commandName !== 'vc-auto') return false;
  const guildId = interaction.guildId;
  if (!guildId) {
    await replyEphemeral(
      interaction,
      'このコマンドはサーバー内でのみ使用できます。',
    );
    return true;
  }
  const sub = interaction.options.getSubcommand();
  const settings = deps.settings.getAll(guildId);
  const lobbies = lobbiesOf(settings);
  let message: string;

  if (sub === 'set') {
    const lobby = interaction.options.getChannel('lobby', true);
    const category = interaction.options.getChannel('category');
    const mode = interaction.options.getString('mode') ?? 'username';
    const lobbyName = (lobby as {name?: string}).name ?? '';
    const lobbyParent = (lobby as {parentId?: string | null}).parentId ?? null;

    const categoryId = category?.id ?? lobbyParent ?? '';
    if (mode === 'numbered') {
      const specified = interaction.options.getString('base')?.trim() ?? '';
      const baseName = specified || deriveBanquetBaseName(lobbyName) || '';
      if (Array.from(baseName).length > 90) {
        message =
          'ロビーを登録できませんでした。ベース名は90字以内で指定してください。';
        await replyEphemeral(interaction, message);
        return true;
      }
      if (!baseName) {
        message =
          'ロビーを登録できませんでした。採番方式では、ロビー名が「〇〇の門」の形でないとベース名を決められません。' +
          'baseオプションでベース名（例：〇〇の宴）を指定してください。';
        await replyEphemeral(interaction, message);
        return true;
      }
      const next: VcAutoLobby[] = [
        ...lobbies.filter(entry => entry.lobby_id !== lobby.id),
        {
          lobby_id: lobby.id,
          category_id: categoryId,
          mode: 'numbered',
          base_name: baseName,
        },
      ];
      deps.settings.set(guildId, 'vcauto.lobbies', next);
      message =
        `ロビー <#${lobby.id}> を採番方式で登録しました。ロビーに参加すると、カテゴリー「${baseName}」` +
        `（なければ自動作成）に「${baseName}・壱」から順に採番したボイスチャンネルを作成し、誰もいなくなると削除します。`;
    } else {
      if (!categoryId) {
        message =
          'ロビーを登録できませんでした。categoryオプションで生成先カテゴリーを指定するか、カテゴリー配下のロビーを選んでください。';
        await replyEphemeral(interaction, message);
        return true;
      }
      const next: VcAutoLobby[] = [
        ...lobbies.filter(entry => entry.lobby_id !== lobby.id),
        {lobby_id: lobby.id, category_id: categoryId},
      ];
      deps.settings.set(guildId, 'vcauto.lobbies', next);
      message = `ロビー <#${lobby.id}> を登録しました。ロビーに参加すると専用ボイスチャンネルを作成し、誰もいなくなると削除します。`;
    }
  } else if (sub === 'remove') {
    const lobby = interaction.options.getChannel('lobby', true);
    deps.settings.set(
      guildId,
      'vcauto.lobbies',
      lobbies.filter(entry => entry.lobby_id !== lobby.id),
    );
    message = lobbies.some(entry => entry.lobby_id === lobby.id)
      ? `ロビー <#${lobby.id}> の登録を解除しました。`
      : `ロビー <#${lobby.id}> は登録されていませんでした。変更はありません。`;
  } else {
    const temps = tempsOf(settings);
    const counters = countersOf(settings);
    const lobbyText = lobbies.length
      ? lobbies
          .map(entry => {
            if (entry.mode === 'numbered' && entry.base_name) {
              const used = counters[entry.lobby_id];
              const nextNumber =
                typeof used === 'number' && Number.isInteger(used) && used > 0
                  ? used + 1
                  : 1;
              return (
                `<#${entry.lobby_id}> → カテゴリー「${entry.base_name}」（採番方式、` +
                `次回は「${numberedVoiceChannelName(entry.base_name, nextNumber)}」）`
              );
            }
            return `<#${entry.lobby_id}> → カテゴリー <#${entry.category_id}>`;
          })
          .join('\n')
      : 'なし';
    const tempText = temps.length
      ? temps
          .map(entry => `<#${entry.channel_id}>（<@${entry.owner_id}>）`)
          .join('\n')
      : 'なし';
    message = truncateLines(
      [
        '**ロビー登録**',
        ...lobbyText.split('\n'),
        '**使用中の一時ボイスチャンネル**',
        ...tempText.split('\n'),
      ],
      1900,
    );
  }
  if (sub === 'set' || sub === 'remove') {
    auditAdminAction({
      action: `vc-auto.${sub}`,
      actorId: interaction.user.id,
      guildId,
    });
  }
  await replyEphemeral(interaction, message);
  return true;
}

async function deleteVcAutoTemp(
  deps: GuildDeps,
  guildId: string,
  temps: VcAutoTemp[],
  channelId: string,
): Promise<VcAutoTemp[]> {
  try {
    await deleteGuildChannel(deps.client, channelId);
    return temps.filter(entry => entry.channel_id !== channelId);
  } catch (error) {
    if (isNotFoundError(error))
      return temps.filter(entry => entry.channel_id !== channelId);
    logger.error('vcauto_delete_failed', {
      guild_id: guildId,
      channel_id: channelId,
      error: errorMessage(error),
    });
    return temps;
  }
}

async function sweepVcAutoTemps(
  deps: GuildDeps,
  guildId: string,
  temps: VcAutoTemp[],
  exclude: Set<string>,
  lobbyIds: Set<string>,
): Promise<VcAutoTemp[]> {
  let result = temps;
  for (const temp of temps) {
    if (exclude.has(temp.channel_id)) continue;
    if (deps.state.countOccupants(guildId, temp.channel_id) > 0) continue;
    const ownerChannel =
      deps.state.voiceChannels.get(`${guildId}:${temp.owner_id}`) ?? '';
    if (lobbyIds.has(ownerChannel)) continue;
    const remaining = await deleteVcAutoTemp(
      deps,
      guildId,
      result,
      temp.channel_id,
    );
    if (remaining !== result) {
      result = remaining;
      logger.info('vcauto_stale_channel_deleted', {
        guild_id: guildId,
        channel_id: temp.channel_id,
      });
    }
  }
  return result;
}

const vcAutoChains = new Map<string, Promise<unknown>>();

function serializeVcAuto<T>(
  guildId: string,
  run: () => Promise<T>,
): Promise<T> {
  const previous = vcAutoChains.get(guildId) ?? Promise.resolve();
  const current = previous.then(run, run);
  vcAutoChains.set(guildId, current);
  void current
    .catch(() => undefined)
    .finally(() => {
      if (vcAutoChains.get(guildId) === current) vcAutoChains.delete(guildId);
    });
  return current;
}

async function resolveNumberedCategory(
  deps: GuildDeps,
  guildId: string,
  lobby: VcAutoLobby,
  lobbies: VcAutoLobby[],
): Promise<string | undefined> {
  const fallback = lobby.category_id || undefined;
  const baseName = lobby.base_name;
  if (!baseName) return fallback;
  try {
    if (
      lobby.target_category_id &&
      (await isGuildCategoryChannel(deps.client, lobby.target_category_id))
    ) {
      return lobby.target_category_id;
    }
    const found = await findGuildCategoryByName(deps.client, guildId, baseName);
    const targetId = found
      ? found.id
      : (await createGuildCategory(deps.client, guildId, baseName)).id;
    if (targetId !== lobby.target_category_id) {
      const updated: VcAutoLobby = {...lobby, target_category_id: targetId};
      deps.settings.set(
        guildId,
        'vcauto.lobbies',
        lobbies.map(entry =>
          entry.lobby_id === lobby.lobby_id ? updated : entry,
        ),
      );
      lobby.target_category_id = targetId;
      logger.info('vcauto_category_resolved', {
        guild_id: guildId,
        lobby_id: lobby.lobby_id,
        category_id: targetId,
        created: !found,
      });
    }
    return targetId;
  } catch (error) {
    logger.warn('vcauto_category_fallback', {
      guild_id: guildId,
      lobby_id: lobby.lobby_id,
      error: errorMessage(error),
    });
    return fallback;
  }
}

/**
 * ------------------
 * ボイス状態変化への一時VC追随
 * ------------------
 * 同一サーバーの処理を直列化し、登録ロビーへ入ったメンバーには一時VCを作って移動させ、
 * 空になった一時VCは削除する。既に自分の一時VCを持つメンバーには二重に作らず、作成・
 * 移動に失敗した一時VCは掃除して孤児を残さない。_settings 引数は使わず、
 * 直列化の内側で最新設定を読み直す。
 */
export async function handleVcAutoVoice(
  deps: GuildDeps,
  guildId: string,
  userId: string,
  oldChannel: string,
  newChannel: string,
  _settings: GuildSettingsMap,
): Promise<void> {
  return serializeVcAuto(guildId, () =>
    handleVcAutoVoiceLocked(deps, guildId, userId, oldChannel, newChannel),
  );
}

async function handleVcAutoVoiceLocked(
  deps: GuildDeps,
  guildId: string,
  userId: string,
  oldChannel: string,
  newChannel: string,
): Promise<void> {
  const settings = deps.settings.getAll(guildId);
  const lobbies = lobbiesOf(settings);
  let temps = tempsOf(settings);
  let tempsDirty = false;

  if (newChannel && newChannel !== oldChannel) {
    const lobby = lobbies.find(entry => entry.lobby_id === newChannel);
    if (lobby && !temps.some(entry => entry.owner_id === userId)) {
      const username = deps.state.memberName(guildId, userId, 'メンバー');
      let channelName = tempVoiceChannelName(username);
      let parentId: string | undefined = lobby.category_id || undefined;
      if (lobby.mode === 'numbered' && lobby.base_name) {
        const taken = takeNextVcNumber(countersOf(settings), lobby.lobby_id);
        deps.settings.set(guildId, 'vcauto.counters', taken.counters);
        channelName = numberedVoiceChannelName(lobby.base_name, taken.number);
        parentId = await resolveNumberedCategory(deps, guildId, lobby, lobbies);
      }
      let createdId = '';
      try {
        const created = await createGuildChannel(deps.client, guildId, {
          name: channelName,
          type: 2,
          parentId,
        });
        createdId = created.id;
        temps = [...temps, {channel_id: created.id, owner_id: userId}];
        deps.settings.set(guildId, 'vcauto.temps', temps);
        try {
          await moveGuildMember(deps.client, guildId, userId, created.id);
          logger.info('vcauto_channel_created', {
            guild_id: guildId,
            user_id: userId,
            channel_id: created.id,
            channel_name: channelName,
          });
        } catch (moveError) {
          logger.warn('vcauto_move_failed', {
            guild_id: guildId,
            user_id: userId,
            channel_id: createdId,
            error: errorMessage(moveError),
          });
          const remaining = await deleteVcAutoTemp(
            deps,
            guildId,
            temps,
            createdId,
          );
          if (remaining !== temps) {
            temps = remaining;
            tempsDirty = true;
            logger.info('vcauto_orphan_channel_deleted', {
              guild_id: guildId,
              user_id: userId,
              channel_id: createdId,
            });
          }
        }
      } catch (error) {
        logger.error('vcauto_create_failed', {
          guild_id: guildId,
          user_id: userId,
          channel_id: createdId,
          error: errorMessage(error),
        });

        if (createdId) {
          const remaining = await deleteVcAutoTemp(
            deps,
            guildId,
            temps,
            createdId,
          );
          if (remaining !== temps) {
            temps = remaining;
            tempsDirty = true;
          }
        }
      }
    }
  }

  if (
    oldChannel &&
    oldChannel !== newChannel &&
    temps.some(entry => entry.channel_id === oldChannel)
  ) {
    if (deps.state.countOccupants(guildId, oldChannel) === 0) {
      const remaining = await deleteVcAutoTemp(
        deps,
        guildId,
        temps,
        oldChannel,
      );
      if (remaining !== temps) {
        temps = remaining;
        tempsDirty = true;
        logger.info('vcauto_channel_deleted', {
          guild_id: guildId,
          channel_id: oldChannel,
        });
      }
    }
  }

  const swept = await sweepVcAutoTemps(
    deps,
    guildId,
    temps,
    new Set([oldChannel, newChannel]),
    new Set(lobbies.map(entry => entry.lobby_id)),
  );
  if (swept !== temps) {
    temps = swept;
    tempsDirty = true;
  }

  if (tempsDirty) deps.settings.set(guildId, 'vcauto.temps', temps);
}

/**
 * ------------------
 * 残留一時VCの掃除
 * ------------------
 * サーバー参加・起動時の初期化から呼ばれ、
 * 在室者がいない登録済み一時VCを削除して一覧から外す。
 * 既に消えているチャンネルは一覧から外すだけとし、削除失敗分は次回の掃除に残す。
 * 全体の失敗は警告に留めて初期化を止めない。
 */
export async function cleanupStaleTemps(
  deps: GuildDeps,
  guildId: string,
): Promise<void> {
  return serializeVcAuto(guildId, () => cleanupStaleTempsLocked(deps, guildId));
}

async function cleanupStaleTempsLocked(
  deps: GuildDeps,
  guildId: string,
): Promise<void> {
  try {
    const settings = deps.settings.getAll(guildId);
    const temps = tempsOf(settings);
    if (temps.length === 0) return;
    const remaining: VcAutoTemp[] = [];
    for (const temp of temps) {
      if (deps.state.countOccupants(guildId, temp.channel_id) > 0) {
        remaining.push(temp);
        continue;
      }
      try {
        await deleteGuildChannel(deps.client, temp.channel_id);
        logger.info('vcauto_stale_channel_deleted', {
          guild_id: guildId,
          channel_id: temp.channel_id,
        });
      } catch (error) {
        if (isNotFoundError(error)) continue;
        logger.warn('vcauto_cleanup_failed', {
          guild_id: guildId,
          channel_id: temp.channel_id,
          error: errorMessage(error),
        });
        remaining.push(temp);
      }
    }
    if (remaining.length !== temps.length)
      deps.settings.set(guildId, 'vcauto.temps', remaining);
  } catch (error) {
    logger.warn('vcauto_cleanup_skipped', {
      guild_id: guildId,
      error: errorMessage(error),
    });
  }
}
