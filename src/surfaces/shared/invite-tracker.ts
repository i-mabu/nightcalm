import {randomUUID} from 'node:crypto';
import type {
  EmbedBuilder,
  Guild,
  GuildMember,
  Invite,
  PartialGuildMember,
} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from './deps.js';
import {isAllowedGuild} from './deps.js';
import {sendChannelEmbed} from './discord-ops.js';
import {KeyedMutex} from './keyed-mutex.js';
import {errorMessage} from './shared.js';
import {
  findUsedInvite,
  inviteCreatedNotice,
  resolveInviterId,
  type InviteSnapshotEntry,
} from '../../domains/invite/invite.js';
import {
  inviteCreatedEmbed,
  joinEmbed,
  leaveEmbed,
} from '../../domains/invite/invite-embeds.js';

/**
 * ------------------
 * 招待ログの設定キー種別
 * ------------------
 * invite_join・invite_leave・
 * invite_create はそのまま log. の後ろに付く設定キーとして使い、送信先を種別ごとに分ける。
 */
export type InviteLogKind = 'invite_join' | 'invite_leave' | 'invite_create';

/**
 * ------------------
 * 招待ログEmbedの送信
 * ------------------
 * 設定 log.<kind> のチャンネルへ Embed を送り、未設定なら何もしない。
 * 送信失敗は invite_log_send_failed として警告に残し、招待記録の処理は止めない。
 */
export async function sendInviteLogEmbed(
  deps: GuildDeps,
  guildId: string,
  kind: InviteLogKind,
  embed: EmbedBuilder | (() => EmbedBuilder),
): Promise<void> {
  const channelId = deps.settings.get<string>(guildId, `log.${kind}`, '');
  if (!channelId) return;
  try {
    await sendChannelEmbed(
      deps.client,
      channelId,
      typeof embed === 'function' ? embed() : embed,
    );
  } catch (error) {
    logger.warn('invite_log_send_failed', {
      guild_id: guildId,
      kind,
      channel_id: channelId,
      error: errorMessage(error),
    });
  }
}

/**
 * ------------------
 * 招待情報のスナップショット化
 * ------------------
 * コード・使用回数・招待者ID・チャンネルIDだけを抜き、使用回数が取れなければ0、
 * 招待者やチャンネルが不明なら null とする。
 */
export function entryFromInvite(invite: Invite): InviteSnapshotEntry {
  return {
    code: invite.code,
    uses: invite.uses ?? 0,
    inviterId: invite.inviterId ?? null,
    channelId: invite.channelId ?? null,
  };
}

/**
 * ------------------
 * 招待一覧のスナップショット化
 * ------------------
 * 招待コードをキーに使用回数などを保持し、
 * 参加前後で使用回数が増えたコードを特定する比較材料にする。
 * 同コードが重なれば後勝ちとする。
 */
export function snapshotFromInvites(
  invites: Iterable<Invite>,
): Map<string, InviteSnapshotEntry> {
  const snapshot = new Map<string, InviteSnapshotEntry>();
  for (const invite of invites) {
    snapshot.set(invite.code, entryFromInvite(invite));
  }
  return snapshot;
}

/**
 * ------------------
 * 招待経由参加の追跡器
 * ------------------
 * サーバーごとに招待一覧のスナップショットを持ち、
 * 参加時は使用回数の増加から使われた招待と招待者を特定して記録し、
 * 退出時は未終了の参加記録を閉じる。処理はサーバー単位で直列化し、
 * 許可外サーバーでは記録もログも出さない。招待一覧の取得に失敗した参加は、
 * 招待元不明として記録する。
 */
export class InviteTracker {
  private readonly snapshots = new Map<
    string,
    Map<string, InviteSnapshotEntry>
  >();

  private readonly mutex = new KeyedMutex();

  constructor(private readonly deps: GuildDeps) {}

  private isEnabled(guildId: string): boolean {
    return isAllowedGuild(this.deps, guildId);
  }

  private snapshotFor(guildId: string): Map<string, InviteSnapshotEntry> {
    return (
      this.snapshots.get(guildId) ?? new Map<string, InviteSnapshotEntry>()
    );
  }

  async syncGuild(guild: Guild): Promise<void> {
    if (!this.isEnabled(guild.id)) return;
    return this.mutex.run(guild.id, () => this.syncGuildLocked(guild));
  }

  private async syncGuildLocked(guild: Guild): Promise<void> {
    try {
      const invites = await guild.invites.fetch();
      this.snapshots.set(guild.id, snapshotFromInvites(invites.values()));
      this.pruneDeadLinks(guild.id, new Set(invites.keys()));
    } catch (error) {
      logger.error('invite_sync_failed', {
        guild_id: guild.id,
        error: errorMessage(error),
      });
    }
  }

  private pruneDeadLinks(
    guildId: string,
    liveCodes: ReadonlySet<string>,
  ): void {
    for (const link of this.deps.store.listInviteLinks(guildId)) {
      if (!liveCodes.has(link.code))
        this.deps.store.removeInviteLink(guildId, link.code);
    }
  }

  async handleMemberAdd(member: GuildMember): Promise<void> {
    const guild = member.guild;
    if (!this.isEnabled(guild.id)) return;
    return this.mutex.run(guild.id, () => this.handleMemberAddLocked(member));
  }

  private async handleMemberAddLocked(member: GuildMember): Promise<void> {
    const guild = member.guild;

    const alreadyOpen = this.deps.store.hasOpenInviteJoin(guild.id, member.id);
    if (alreadyOpen) return;
    const before = this.snapshotFor(guild.id);
    let used: InviteSnapshotEntry | null = null;
    try {
      const invites = await guild.invites.fetch();
      const after = snapshotFromInvites(invites.values());
      used = findUsedInvite(before, after);
      this.snapshots.set(guild.id, after);
      this.pruneDeadLinks(guild.id, new Set(invites.keys()));
    } catch (error) {
      logger.error('invite_join_detection_failed', {
        guild_id: guild.id,
        error: errorMessage(error),
      });
    }

    const inviterId = used
      ? resolveInviterId(used, this.deps.store.listInviteLinks(guild.id))
      : null;
    const joinedAt = Date.now();
    this.deps.store.recordInviteJoin({
      id: randomUUID(),
      guildId: guild.id,
      memberId: member.id,
      code: used?.code ?? null,
      inviterId,
      joinedAt,
      leftAt: null,
    });
    await sendInviteLogEmbed(this.deps, guild.id, 'invite_join', () =>
      joinEmbed({
        memberId: member.id,
        inviterId,
        code: used?.code ?? null,
        stats: inviterId
          ? this.deps.store.inviteStats(guild.id, inviterId)
          : null,
        at: joinedAt,
      }),
    );
  }

  async handleMemberRemove(
    member: GuildMember | PartialGuildMember,
  ): Promise<void> {
    const guildId = member.guild.id;
    if (!this.isEnabled(guildId)) return;
    return this.mutex.run(guildId, () => this.handleMemberRemoveLocked(member));
  }

  private async handleMemberRemoveLocked(
    member: GuildMember | PartialGuildMember,
  ): Promise<void> {
    const guildId = member.guild.id;
    const at = Date.now();
    const closed = this.deps.store.closeInviteJoin(guildId, member.id, at);
    await sendInviteLogEmbed(
      this.deps,
      guildId,
      'invite_leave',
      leaveEmbed({
        memberId: member.id,
        inviterId: closed?.inviterId ?? null,
        joinedAt: closed?.joinedAt ?? null,
        at,
      }),
    );
  }

  async handleInviteCreate(invite: Invite): Promise<void> {
    if (!invite.guild) return;
    const guildId = invite.guild.id;

    if (!this.isEnabled(guildId)) return;
    return this.mutex.run(guildId, () => this.handleInviteCreateLocked(invite));
  }

  private async handleInviteCreateLocked(invite: Invite): Promise<void> {
    if (!invite.guild) return;
    const guildId = invite.guild.id;
    const entry = entryFromInvite(invite);
    const snapshot = this.snapshotFor(guildId);
    snapshot.set(invite.code, entry);
    this.snapshots.set(guildId, snapshot);

    if (this.deps.store.getInviteLinkByCode(guildId, invite.code)) return;
    const notice = inviteCreatedNotice(
      entry,
      this.deps.client.user?.id ?? null,
    );
    if (!notice) return;
    await sendInviteLogEmbed(
      this.deps,
      guildId,
      'invite_create',
      inviteCreatedEmbed({
        userId: notice.creatorId,
        viaBot: false,
        code: invite.code,
        channelId: entry.channelId,
        at: Date.now(),
      }),
    );
  }

  handleInviteDelete(invite: Invite): void {
    if (!invite.guild) return;
    const guildId = invite.guild.id;
    const snapshot = this.snapshots.get(guildId);
    if (snapshot) snapshot.delete(invite.code);
    if (!this.isEnabled(guildId)) return;
    this.deps.store.removeInviteLink(guildId, invite.code);
  }
}
