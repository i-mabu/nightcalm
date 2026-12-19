import {MessageCache} from '../backstage/message-cache.js';

const MEMBER_NAME_CAP = 10_000;

/**
 * ------------------
 * サーバー状態のメモリ保持
 * ------------------
 * サーバー名、表示名、ロール集合、ボイスチャンネルの親カテゴリー、在室チャンネルと、
 * メッセージキャッシュをプロセス内に保持する。表示名は最大10000件までで、
 * 超えたら古い順に捨てる。clearGuild はそのサーバーの状態とメッセージ記録をまとめて消し、
 * 永続化はしない。
 */
export class GuildState {
  readonly guildNames = new Map<string, string>();

  readonly messageCache = new MessageCache();

  readonly memberNames = new Map<string, string>();

  readonly memberRoles = new Map<string, Set<string>>();

  readonly channelParents = new Map<string, string>();

  readonly voiceChannels = new Map<string, string>();

  static key(guildId: string, id: string): string {
    return `${guildId}:${id}`;
  }

  memberName(guildId: string, userId: string, fallback: string): string {
    return this.memberNames.get(GuildState.key(guildId, userId)) ?? fallback;
  }

  setMemberName(guildId: string, userId: string, name: string): void {
    const key = GuildState.key(guildId, userId);
    this.memberNames.delete(key);
    this.memberNames.set(key, name);
    while (this.memberNames.size > MEMBER_NAME_CAP) {
      const oldest = this.memberNames.keys().next().value;
      if (oldest === undefined) break;
      this.memberNames.delete(oldest);
    }
  }

  forgetMember(guildId: string, userId: string): void {
    const key = GuildState.key(guildId, userId);
    this.memberNames.delete(key);
    this.memberRoles.delete(key);
    this.voiceChannels.delete(key);
  }

  countOccupants(guildId: string, channelId: string): number {
    const prefix = `${guildId}:`;
    let count = 0;
    for (const [key, value] of this.voiceChannels) {
      if (value === channelId && key.startsWith(prefix)) count++;
    }
    return count;
  }

  clearGuild(guildId: string): void {
    const prefix = `${guildId}:`;
    for (const map of [
      this.memberNames,
      this.memberRoles,
      this.channelParents,
      this.voiceChannels,
    ]) {
      for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
    }
    this.guildNames.delete(guildId);
    this.messageCache.clearGuild(guildId);
  }
}
