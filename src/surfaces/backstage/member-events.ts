import type {
  AnyThreadChannel,
  GuildMember,
  PartialGuildMember,
  VoiceState,
} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {getSetting} from '../../platform/guild-settings.js';
import {errorMessage, formatMemberMessage} from '../shared/shared.js';
import {resolveAutoRoleId} from './autorole.js';
import {resolveVoiceLogChannel} from './voice-log.js';
import type {VoiceLogKind} from './voice-log.js';
import {
  buildThreadCreateLogEmbed,
  resolveThreadLogChannel,
} from './thread-log.js';
import {LOG_COLORS, sendEmbedToChannel, sendLogEmbed} from './log.js';
import {addGuildRole, sendChannelMessage} from '../shared/discord-ops.js';
import {handleVcAutoVoice} from './vc-auto.js';
import {GuildState} from '../shared/state.js';
import {allowed, displayNameOf} from './event-shared.js';

/**
 * ------------------
 * メンバー参加時の自動ロール・歓迎・参加ログ
 * ------------------
 * GuildMemberAdd で表示名とロール一覧を状態へ記録し、
 * 通常メンバーか Bot かに応じた自動ロールを付与する。
 * ブラックリスト対象の通常メンバーには付与せず拒否ログを残し、
 * 付与失敗も autorole_refused へ記録する。
 * Bot 以外には設定済みの参加メッセージをメンション抑制で送り、
 * 最後に参加ログ Embed を送る。
 */
export async function handleMemberAdd(
  deps: GuildDeps,
  member: GuildMember,
): Promise<void> {
  const guildId = member.guild.id;
  if (!allowed(deps, guildId)) return;
  const user = member.user;
  if (!user?.id) return;
  const isBot = !!user.bot;
  const settings = deps.settings.getAll(guildId);
  const username = displayNameOf(member);
  deps.state.setMemberName(guildId, user.id, username);

  if (!isBot && deps.store.isGuildBlacklisted(guildId, user.id)) {
    logger.warn('automatic_role_denied_by_blacklist', {
      guild_id: guildId,
      user_id: user.id,
    });
    await sendLogEmbed(deps, settings, 'autorole_refused', {
      title: '自動ロール付与の拒否',
      color: LOG_COLORS.red,
      description: `ブラックリスト対象のため、自動ロールを付与しませんでした：${username}（\`${user.id}\`）`,
    });
  } else {
    const roleId = resolveAutoRoleId(settings, isBot);
    if (roleId) {
      try {
        await addGuildRole(deps.client, guildId, user.id, roleId);
      } catch (error) {
        logger.error('automatic_role_grant_failed', {
          guild_id: guildId,
          user_id: user.id,
          role_id: roleId,
          is_bot: isBot,
          error: errorMessage(error),
        });
        await sendLogEmbed(deps, settings, 'autorole_refused', {
          title: '自動ロール付与の失敗',
          color: LOG_COLORS.red,
          description: `自動ロールを付与できませんでした：${username}（\`${user.id}\`）。Botの権限とロールの順序を確認してください。`,
        });
      }
    }
  }

  if (!isBot) {
    const welcome = getSetting<{channel_id?: string; message?: string} | null>(
      settings,
      'member_join',
      null,
    );
    if (
      typeof welcome?.channel_id === 'string' &&
      welcome.channel_id &&
      typeof welcome.message === 'string' &&
      welcome.message
    ) {
      try {
        await sendChannelMessage(
          deps.client,
          welcome.channel_id,
          formatMemberMessage(
            welcome.message,
            user.id,
            username,
            deps.state.guildNames.get(guildId) ?? guildId,
          ),
          {suppressMentions: true},
        );
      } catch (error) {
        logger.warn('member_join_message_failed', {
          guild_id: guildId,
          channel_id: welcome.channel_id,
          error: errorMessage(error),
        });
      }
    }
  }
  deps.state.memberRoles.set(
    GuildState.key(guildId, user.id),
    new Set(member.roles.cache.keys()),
  );
  await sendLogEmbed(deps, settings, 'member_join', {
    title: 'メンバー参加',
    color: LOG_COLORS.green,
    fields: [
      {name: 'メンバー', value: `<@${user.id}>（${username}）`},
      {name: 'ユーザーID', value: `\`${user.id}\``, inline: true},
      ...(isBot ? [{name: '区分', value: 'Bot', inline: true}] : []),
    ],
  });
}

/**
 * ------------------
 * メンバー退出時の送別・状態破棄・退出ログ
 * ------------------
 * GuildMemberRemove で、Bot 以外には設定済みの退出メッセージをメンション抑制で送る。
 * 表示名・ロール・在室状態を忘れてから退出ログ Embed を送るため、
 * Partial なメンバーでも user があれば記録できる。
 */
export async function handleMemberRemove(
  deps: GuildDeps,
  member: GuildMember | PartialGuildMember,
): Promise<void> {
  const guildId = member.guild.id;
  if (!allowed(deps, guildId)) return;
  const user = member.user;
  if (!user?.id) return;
  const isBot = !!user.bot;
  const settings = deps.settings.getAll(guildId);
  const username = displayNameOf(member);

  const goodbye = !isBot
    ? getSetting<{channel_id?: string; message?: string} | null>(
        settings,
        'member_leave',
        null,
      )
    : null;
  if (
    typeof goodbye?.channel_id === 'string' &&
    goodbye.channel_id &&
    typeof goodbye.message === 'string' &&
    goodbye.message
  ) {
    try {
      await sendChannelMessage(
        deps.client,
        goodbye.channel_id,
        formatMemberMessage(
          goodbye.message,
          user.id,
          username,
          deps.state.guildNames.get(guildId) ?? guildId,
        ),
        {suppressMentions: true},
      );
    } catch (error) {
      logger.warn('member_leave_message_failed', {
        guild_id: guildId,
        channel_id: goodbye.channel_id,
        error: errorMessage(error),
      });
    }
  }

  deps.state.forgetMember(guildId, user.id);
  await sendLogEmbed(deps, settings, 'member_leave', {
    title: 'メンバー退出',
    color: LOG_COLORS.orange,
    fields: [
      {name: 'メンバー', value: `<@${user.id}>（${username}）`},
      {name: 'ユーザーID', value: `\`${user.id}\``, inline: true},
      ...(isBot ? [{name: '区分', value: 'Bot', inline: true}] : []),
    ],
  });
}

/**
 * ------------------
 * ロール差分の検出と変更ログ
 * ------------------
 * GuildMemberUpdate で表示名を更新し、保持していたロール集合との差分から追加・
 * 削除を割り出して role_update ログへ送る。初回観測で比較対象が無い場合は差分を出さず、
 * 現在の集合を基準として保存するだけにとどめる。
 */
export async function handleMemberUpdate(
  deps: GuildDeps,
  newMember: GuildMember,
): Promise<void> {
  const guildId = newMember.guild.id;
  if (!allowed(deps, guildId)) return;
  const user = newMember.user;
  if (!user?.id) return;
  const username = displayNameOf(newMember);
  deps.state.setMemberName(guildId, user.id, username);
  const key = GuildState.key(guildId, user.id);
  const nextRoles = new Set(newMember.roles.cache.keys());
  const previousRoles = deps.state.memberRoles.get(key);
  deps.state.memberRoles.set(key, nextRoles);

  if (previousRoles) {
    const added = [...nextRoles].filter(role => !previousRoles.has(role));
    const removed = [...previousRoles].filter(role => !nextRoles.has(role));
    if (added.length || removed.length) {
      const settings = deps.settings.getAll(guildId);
      await sendLogEmbed(deps, settings, 'role_update', {
        title: 'ロール変更',
        color: LOG_COLORS.blue,
        fields: [
          {name: 'メンバー', value: `<@${user.id}>（${username}）`},
          {
            name: '追加',
            value: added.map(role => `<@&${role}>`).join(', ') || 'なし',
          },
          {
            name: '削除',
            value: removed.map(role => `<@&${role}>`).join(', ') || 'なし',
          },
        ],
      });
    }
  }
}

/**
 * ------------------
 * ボイス入退室・移動のログと一時VC追随
 * ------------------
 * VoiceStateUpdate で在室チャンネルを状態へ反映し、チャンネルが変わった場合だけ参加・
 * 退出・移動のログを送る。移動は入室側の設定キーで送信先を解決し、
 * ログ送信先の有無にかかわらず一時VCの自動生成・削除への追随は必ず呼ぶ。
 */
export async function handleVoiceStateUpdate(
  deps: GuildDeps,
  oldState: VoiceState,
  newState: VoiceState,
): Promise<void> {
  const guildId = newState.guild.id;
  if (!allowed(deps, guildId)) return;
  const userId = newState.id;
  if (!guildId || !userId) return;
  const key = GuildState.key(guildId, userId);
  const oldChannel = deps.state.voiceChannels.get(key) ?? '';
  const newChannel = newState.channelId ?? '';
  if (newChannel) deps.state.voiceChannels.set(key, newChannel);
  else deps.state.voiceChannels.delete(key);
  if (oldChannel === newChannel) return;

  const settings = deps.settings.getAll(guildId);
  const kind: VoiceLogKind = !oldChannel
    ? 'join'
    : !newChannel
      ? 'leave'
      : 'move';

  const targetChannel = newChannel || oldChannel;
  const categoryId =
    deps.state.channelParents.get(GuildState.key(guildId, targetChannel)) ?? '';
  const logChannel = resolveVoiceLogChannel(
    settings,
    targetChannel,
    categoryId,
    kind === 'move' ? 'join' : kind,
  );
  if (logChannel) {
    const userField = {name: 'メンバー', value: `<@${userId}>`};
    if (kind === 'join') {
      await sendEmbedToChannel(deps, logChannel, {
        title: 'ボイスチャンネル参加',
        color: LOG_COLORS.green,
        fields: [userField, {name: 'チャンネル', value: `<#${newChannel}>`}],
      });
    } else if (kind === 'leave') {
      await sendEmbedToChannel(deps, logChannel, {
        title: 'ボイスチャンネル退出',
        color: LOG_COLORS.orange,
        fields: [userField, {name: 'チャンネル', value: `<#${oldChannel}>`}],
      });
    } else {
      await sendEmbedToChannel(deps, logChannel, {
        title: 'ボイスチャンネル移動',
        color: LOG_COLORS.blue,
        fields: [
          userField,
          {name: '移動先', value: `<#${oldChannel}> → <#${newChannel}>`},
        ],
      });
    }
  }

  await handleVcAutoVoice(
    deps,
    guildId,
    userId,
    oldChannel,
    newChannel,
    settings,
  );
}

/**
 * ------------------
 * スレッド作成ログの送信
 * ------------------
 * 新規作成の ThreadCreate だけを対象とし、
 * 親チャンネルのカテゴリーを辿ってカテゴリー別設定を全体設定より優先して送信先を決める。
 * 親チャンネル取得に失敗しても状態に残る親子関係でカテゴリーを補い、
 * 送信先が無ければ何も送らない。
 */
export async function handleThreadCreate(
  deps: GuildDeps,
  thread: AnyThreadChannel,
  newlyCreated: boolean,
): Promise<void> {
  if (!newlyCreated) return;
  const guildId = thread.guildId;
  if (!allowed(deps, guildId)) return;
  if (!guildId) return;
  const parentId = thread.parentId ?? '';

  let parentChannel: {
    parentId?: string | null;
    parent?: {id: string; name: string} | null;
  } | null = thread.parent ?? null;
  if ((!parentChannel || !parentChannel.parentId) && parentId) {
    try {
      const fetched = await deps.client.channels.fetch(parentId);
      if (fetched && 'parentId' in fetched) {
        parentChannel = fetched as typeof parentChannel;
      }
    } catch {
      // ------------------
      // 親チャンネル取得失敗時の継続
      // ------------------
      // カテゴリー不明のまま全体設定へ落とせるため、取得失敗はここで止める。
    }
  }
  const categoryId =
    parentChannel?.parentId ??
    (parentId
      ? (deps.state.channelParents.get(GuildState.key(guildId, parentId)) ?? '')
      : '');
  const categoryName = parentChannel?.parent?.name ?? '';

  const settings = deps.settings.getAll(guildId);
  const logChannel = resolveThreadLogChannel(settings, categoryId);
  if (!logChannel) return;
  await sendEmbedToChannel(
    deps,
    logChannel,
    buildThreadCreateLogEmbed({
      threadId: thread.id,
      threadName: thread.name,
      parentChannelId: parentId,
      ownerId: thread.ownerId ?? '',
      categoryId,
      categoryName,
    }),
  );
}
