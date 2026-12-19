import Database from 'better-sqlite3';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {createContext} from './context.js';
import type {DbContext, DbHooks} from './context.js';
import {listAppliedMigrations, runMigrations} from './migrate.js';
import * as core from './core.js';
import * as features from './features.js';
import * as points from './points.js';
import * as shop from './shop.js';
import * as readaloud from './readaloud.js';
import * as infra from './infra.js';
import * as siteNotify from './site-notify.js';
import * as accessStore from './access-store.js';
import * as invites from './invites.js';
import * as recruitments from './recruitments.js';

/**
 * ------------------
 * DB を開くときの指定
 * ------------------
 * path はファイルパスか :memory: で、hooks は時計・乱数の差し替え、migrate を false にすると migration を流さない。
 * allowedGuildIds は環境変数由来の許可サーバーで、DB の許可・遮断リストより優先される。
 */
export interface OpenOptions {
  path: string;

  hooks?: DbHooks;

  migrate?: boolean;

  allowedGuildIds?: readonly string[];
}

/**
 * ------------------
 * 保存処理の集約窓口
 * ------------------
 * 各保存モジュールの関数へ DbContext と設定済み許可リストを束ねて委譲するファサードで、SQL は持たない。
 * raw は接続本体への逃げ道、ping は SELECT 1 による疎通確認、close は接続の終了である。
 * メソッドの戻り値・例外・冪等性は委譲先の関数の約束をそのまま引き継ぐ。
 */
export class Store {
  readonly ctx: DbContext;

  readonly configuredAllowedGuildIds: readonly string[];

  constructor(
    db: Database.Database,
    hooks: DbHooks = {},
    configuredAllowedGuildIds: readonly string[] = [],
  ) {
    this.ctx = createContext(db, hooks);
    this.configuredAllowedGuildIds = [...configuredAllowedGuildIds];
  }

  isConfiguredAllowedGuild(guildId: string): boolean {
    return this.configuredAllowedGuildIds.includes(guildId);
  }

  get raw(): Database.Database {
    return this.ctx.db;
  }

  close(): void {
    this.ctx.db.close();
  }

  ping(): void {
    this.ctx.prepare('SELECT 1').get();
  }

  appliedMigrations(): Array<{version: number; applied_at: string}> {
    return listAppliedMigrations(this.ctx.db);
  }

  upsertBot(bot: {botId: string; displayName: string; applicationId?: string}) {
    return core.upsertBot(this.ctx, bot);
  }
  getBot(botId: string) {
    return core.getBot(this.ctx, botId);
  }
  listBots() {
    return core.listBots(this.ctx);
  }
  setBotEnabled(botId: string, enabled: boolean) {
    return core.setBotEnabled(this.ctx, botId, enabled);
  }
  upsertGuild(guild: {guildId: string; name: string}) {
    return core.upsertGuild(this.ctx, guild);
  }
  getGuild(guildId: string) {
    return core.getGuild(this.ctx, guildId);
  }
  listGuilds() {
    return core.listGuilds(this.ctx);
  }
  upsertUser(user: {userId: string; username: string}) {
    return core.upsertUser(this.ctx, user);
  }
  getUser(userId: string) {
    return core.getUser(this.ctx, userId);
  }
  listUsers() {
    return core.listUsers(this.ctx);
  }
  getGuildSettings(guildId: string) {
    return core.getGuildSettings(this.ctx, guildId);
  }
  putGuildSettings(guildId: string, settingsJson: string) {
    return core.putGuildSettings(this.ctx, guildId, settingsJson);
  }
  getUserSettings(userId: string) {
    return core.getUserSettings(this.ctx, userId);
  }
  putUserSettings(userId: string, settingsJson: string) {
    return core.putUserSettings(this.ctx, userId, settingsJson);
  }
  getAudioEngineSettings(engineId: string) {
    return core.getAudioEngineSettings(this.ctx, engineId);
  }
  listAudioEngineSettings() {
    return core.listAudioEngineSettings(this.ctx);
  }
  putAudioEngineSettings(engineId: string, configJson: string) {
    return core.putAudioEngineSettings(this.ctx, engineId, configJson);
  }

  getGuildFeatureSettings(guildId: string) {
    return features.getGuildFeatureSettings(this.ctx, guildId);
  }
  getGuildFeatureSetting(guildId: string, key: string) {
    return features.getGuildFeatureSetting(this.ctx, guildId, key);
  }
  setGuildFeatureSetting(guildId: string, key: string, valueJson: string) {
    return features.setGuildFeatureSetting(this.ctx, guildId, key, valueJson);
  }
  deleteGuildFeatureSetting(guildId: string, key: string) {
    return features.deleteGuildFeatureSetting(this.ctx, guildId, key);
  }
  listGuildFeatureSettings(guildId: string) {
    return features.listGuildFeatureSettings(this.ctx, guildId);
  }
  addGuildBlacklist(guildId: string, userId: string, reason: string) {
    return features.addGuildBlacklist(this.ctx, guildId, userId, reason);
  }
  removeGuildBlacklist(guildId: string, userId: string) {
    return features.removeGuildBlacklist(this.ctx, guildId, userId);
  }
  isGuildBlacklisted(guildId: string, userId: string) {
    return features.isGuildBlacklisted(this.ctx, guildId, userId);
  }
  listGuildBlacklist(guildId: string) {
    return features.listGuildBlacklist(this.ctx, guildId);
  }
  setStickyMessage(sticky: features.StickyMessage) {
    return features.setStickyMessage(this.ctx, sticky);
  }
  getStickyMessage(guildId: string, channelId: string) {
    return features.getStickyMessage(this.ctx, guildId, channelId);
  }
  listStickyMessages(guildId: string) {
    return features.listStickyMessages(this.ctx, guildId);
  }
  removeStickyMessage(guildId: string, channelId: string) {
    return features.removeStickyMessage(this.ctx, guildId, channelId);
  }
  updateStickyMessageId = (
    guildId: string,
    channelId: string,
    oldMessageId: string,
    newMessageId: string,
  ) =>
    features.updateStickyMessageId(
      this.ctx,
      guildId,
      channelId,
      oldMessageId,
      newMessageId,
    );

  getPointAccountRow(guildId: string, userId: string) {
    return points.getPointAccountRow(this.ctx, guildId, userId);
  }
  getPointBalance(guildId: string, userId: string) {
    return points.getPointBalance(this.ctx, guildId, userId);
  }
  listPointAccounts(guildId: string) {
    return points.listPointAccounts(this.ctx, guildId);
  }
  listPointLedger(guildId: string, userId: string, limit?: number) {
    return points.listPointLedger(this.ctx, guildId, userId, limit);
  }
  getPointLedgerByEventKey(eventKey: string) {
    return points.getPointLedgerByEventKey(this.ctx, eventKey);
  }
  getStarFeatureAction(eventKey: string) {
    return points.getStarFeatureAction(this.ctx, eventKey);
  }
  putStarFeatureAction(eventKey: string, resultJson: string) {
    return points.putStarFeatureAction(this.ctx, eventKey, resultJson);
  }
  earnPoints(args: Parameters<typeof points.earnPoints>[1]) {
    return points.earnPoints(this.ctx, args);
  }
  drawLottery(args: Parameters<typeof points.drawLottery>[1]) {
    return points.drawLottery(this.ctx, args);
  }
  getOmikujiDraw(guildId: string, userId: string, drawDate: string) {
    return points.getOmikujiDraw(this.ctx, guildId, userId, drawDate);
  }
  listOmikujiDraws(guildId: string, userId: string) {
    return points.listOmikujiDraws(this.ctx, guildId, userId);
  }
  drawOmikuji(args: Parameters<typeof points.drawOmikuji>[1]) {
    return points.drawOmikuji(this.ctx, args);
  }
  settleGame(args: Parameters<typeof points.settleGame>[1]) {
    return points.settleGame(this.ctx, args);
  }
  adjustGamePoints(args: Parameters<typeof points.adjustGamePoints>[1]) {
    return points.adjustGamePoints(this.ctx, args);
  }
  getGameProfile(guildId: string, userId: string) {
    return points.getGameProfile(this.ctx, guildId, userId);
  }
  getGameRanking(guildId: string, limit?: number) {
    return points.getGameRanking(this.ctx, guildId, limit);
  }
  listGameLedger(
    guildId: string,
    filter?: Parameters<typeof points.listGameLedger>[2],
  ) {
    return points.listGameLedger(this.ctx, guildId, filter);
  }
  getGameStats(guildId: string) {
    return points.getGameStats(this.ctx, guildId);
  }

  upsertShopItem(guildId: string, item: shop.ShopItem) {
    return shop.upsertShopItem(this.ctx, guildId, item);
  }
  getShopItem(guildId: string, itemId: string) {
    return shop.getShopItem(this.ctx, guildId, itemId);
  }
  listShopItems(guildId: string) {
    return shop.listShopItems(this.ctx, guildId);
  }
  setShopItemEnabled(guildId: string, itemId: string, enabled: boolean) {
    return shop.setShopItemEnabled(this.ctx, guildId, itemId, enabled);
  }
  getInventoryItem(guildId: string, userId: string, itemId: string) {
    return shop.getInventoryItem(this.ctx, guildId, userId, itemId);
  }
  listInventory(guildId: string, userId: string) {
    return shop.listInventory(this.ctx, guildId, userId);
  }
  listPendingRoleGrants(guildId: string) {
    return shop.listPendingRoleGrants(this.ctx, guildId);
  }
  buyShopItem(args: Parameters<typeof shop.buyShopItem>[1]) {
    return shop.buyShopItem(this.ctx, args);
  }
  completeShopRoleGrant(guildId: string, userId: string, itemId: string) {
    return shop.completeShopRoleGrant(this.ctx, guildId, userId, itemId);
  }

  getSiteNotifyCursor(kind: string) {
    return siteNotify.getSiteNotifyCursor(this.ctx, kind);
  }
  setSiteNotifyCursor(kind: string, lastId: number) {
    return siteNotify.setSiteNotifyCursor(this.ctx, kind, lastId);
  }

  isAllowedGuild(guildId: string) {
    return accessStore.isAllowedGuild(
      this.ctx,
      guildId,
      this.configuredAllowedGuildIds,
    );
  }
  listAllowedGuilds() {
    return accessStore.listAllowedGuilds(
      this.ctx,
      this.configuredAllowedGuildIds,
    );
  }
  addAllowedGuild(guildId: string, addedBy: string) {
    return accessStore.addAllowedGuild(
      this.ctx,
      guildId,
      addedBy,
      this.configuredAllowedGuildIds,
    );
  }
  removeAllowedGuild(guildId: string) {
    return accessStore.removeAllowedGuild(
      this.ctx,
      guildId,
      this.configuredAllowedGuildIds,
    );
  }
  isBlockedGuild(guildId: string) {
    return accessStore.isBlockedGuild(this.ctx, guildId);
  }
  listBlockedGuilds() {
    return accessStore.listBlockedGuilds(this.ctx);
  }
  blockGuild(guildId: string, reason: string, addedBy: string) {
    return accessStore.blockGuild(
      this.ctx,
      guildId,
      reason,
      addedBy,
      this.configuredAllowedGuildIds,
    );
  }
  unblockGuild(guildId: string) {
    return accessStore.unblockGuild(this.ctx, guildId);
  }

  getInviteLinkByOwner(guildId: string, ownerId: string) {
    return invites.getInviteLinkByOwner(this.ctx, guildId, ownerId);
  }
  getInviteLinkByCode(guildId: string, code: string) {
    return invites.getInviteLinkByCode(this.ctx, guildId, code);
  }
  listInviteLinks(guildId: string) {
    return invites.listInviteLinks(this.ctx, guildId);
  }
  addInviteLink(link: invites.InviteLinkRecord) {
    return invites.addInviteLink(this.ctx, link);
  }
  removeInviteLink(guildId: string, code: string) {
    return invites.removeInviteLink(this.ctx, guildId, code);
  }
  recordInviteJoin(join: invites.InviteJoinRecord) {
    return invites.recordInviteJoin(this.ctx, join);
  }
  closeInviteJoin(guildId: string, memberId: string, leftAt: number) {
    return invites.closeInviteJoin(this.ctx, guildId, memberId, leftAt);
  }
  listInviteJoins(guildId: string) {
    return invites.listInviteJoins(this.ctx, guildId);
  }
  recentInviteJoins(guildId: string, limit: number) {
    return invites.recentInviteJoins(this.ctx, guildId, limit);
  }
  inviteStats(guildId: string, inviterId: string) {
    return invites.inviteStats(this.ctx, guildId, inviterId);
  }
  inviteRanking(guildId: string, limit: number) {
    return invites.inviteRanking(this.ctx, guildId, limit);
  }
  hasOpenInviteJoin(guildId: string, memberId: string) {
    return invites.hasOpenInviteJoin(this.ctx, guildId, memberId);
  }

  createRecruitment(input: recruitments.RecruitmentInput) {
    return recruitments.createRecruitment(this.ctx, input);
  }
  getRecruitment(id: string) {
    return recruitments.getRecruitment(this.ctx, id);
  }
  listRecruitmentParticipants(id: string) {
    return recruitments.listRecruitmentParticipants(this.ctx, id);
  }
  setRecruitmentMessage(id: string, channelId: string, messageId: string) {
    return recruitments.setRecruitmentMessage(
      this.ctx,
      id,
      channelId,
      messageId,
    );
  }
  joinRecruitment(id: string, userId: string) {
    return recruitments.joinRecruitment(this.ctx, id, userId);
  }
  leaveRecruitment(id: string, userId: string) {
    return recruitments.leaveRecruitment(this.ctx, id, userId);
  }
  setRecruitmentStatus(id: string, status: recruitments.RecruitmentStatus) {
    return recruitments.setRecruitmentStatus(this.ctx, id, status);
  }
  deleteRecruitment(id: string) {
    return recruitments.deleteRecruitment(this.ctx, id);
  }

  getReadAloudSettings(scope: string, scopeId: string) {
    return readaloud.getReadAloudSettings(this.ctx, scope, scopeId);
  }
  getReadAloudSettingsRow(scope: string, scopeId: string) {
    return readaloud.getReadAloudSettingsRow(this.ctx, scope, scopeId);
  }
  putReadAloudSettings(
    scope: string,
    scopeId: string,
    settingsJson: string,
    actor: string,
  ) {
    return readaloud.putReadAloudSettings(
      this.ctx,
      scope,
      scopeId,
      settingsJson,
      actor,
    );
  }
  deleteReadAloudSettings(scope: string, scopeId: string, actor: string) {
    return readaloud.deleteReadAloudSettings(this.ctx, scope, scopeId, actor);
  }
  getDictionary(scope: string, scopeId: string) {
    return readaloud.getDictionary(this.ctx, scope, scopeId);
  }
  listDictionaries() {
    return readaloud.listDictionaries(this.ctx);
  }
  listDictionaryEntries(scope: string, scopeId: string) {
    return readaloud.listDictionaryEntries(this.ctx, scope, scopeId);
  }
  listDictionaryEntryRows(scope: string, scopeId: string) {
    return readaloud.listDictionaryEntryRows(this.ctx, scope, scopeId);
  }
  putDictionaryEntry(args: Parameters<typeof readaloud.putDictionaryEntry>[1]) {
    return readaloud.putDictionaryEntry(this.ctx, args);
  }
  deleteDictionaryEntry(scope: string, scopeId: string, word: string) {
    return readaloud.deleteDictionaryEntry(this.ctx, scope, scopeId, word);
  }
  appendAuditLog(entry: Parameters<typeof readaloud.appendAuditLog>[1]) {
    return readaloud.appendAuditLog(this.ctx, entry);
  }
  listAuditLogs(limit?: number) {
    return readaloud.listAuditLogs(this.ctx, limit);
  }

  loadSession(botId: string) {
    return infra.loadSession(this.ctx, botId);
  }
  getGatewaySessionRow(botId: string) {
    return infra.getGatewaySessionRow(this.ctx, botId);
  }
  clearSession(botId: string) {
    return infra.clearSession(this.ctx, botId);
  }
  recordDispatch(
    session: infra.GatewaySession,
    event: infra.InboxEvent | null,
  ) {
    return infra.recordDispatch(this.ctx, session, event);
  }
  getEventInboxRow(eventId: string) {
    return infra.getEventInboxRow(this.ctx, eventId);
  }
  listEventInbox(botId: string, status?: string, limit?: number) {
    return infra.listEventInbox(this.ctx, botId, status, limit);
  }
  claimEvent(args: Parameters<typeof infra.claimEvent>[1]) {
    return infra.claimEvent(this.ctx, args);
  }
  ackEvent(botId: string, eventId: string, token: string) {
    return infra.ackEvent(this.ctx, botId, eventId, token);
  }
  nackEvent(args: Parameters<typeof infra.nackEvent>[1]) {
    return infra.nackEvent(this.ctx, args);
  }
  getEventDeadLetter(eventId: string) {
    return infra.getEventDeadLetter(this.ctx, eventId);
  }
  listEventDeadLetters(botId?: string, limit?: number) {
    return infra.listEventDeadLetters(this.ctx, botId, limit);
  }
  insertEventDeadLetter(
    letter: Parameters<typeof infra.insertEventDeadLetter>[1],
  ) {
    return infra.insertEventDeadLetter(this.ctx, letter);
  }
  registerWorker(instanceId: string, worker: infra.WorkerIdentity) {
    return infra.registerWorker(this.ctx, instanceId, worker);
  }
  isWorkerRegistered(instanceId: string, workerId: string, botId: string) {
    return infra.isWorkerRegistered(this.ctx, instanceId, workerId, botId);
  }
  heartbeat(instanceId: string, workerId: string, botId: string) {
    return infra.heartbeat(this.ctx, instanceId, workerId, botId);
  }
  latestWorkerHeartbeats() {
    return infra.latestWorkerHeartbeats(this.ctx);
  }
  getWorkerInstance(instanceId: string) {
    return infra.getWorkerInstance(this.ctx, instanceId);
  }
  listWorkerInstances() {
    return infra.listWorkerInstances(this.ctx);
  }
  createOperation(id: string, botId: string, operation: string) {
    return infra.createOperation(this.ctx, id, botId, operation);
  }
  getOperationResult(id: string, botId: string, operation: string) {
    return infra.getOperationResult(this.ctx, id, botId, operation);
  }
  getOperation(operationId: string) {
    return infra.getOperation(this.ctx, operationId);
  }
  updateOperation(args: Parameters<typeof infra.updateOperation>[1]) {
    return infra.updateOperation(this.ctx, args);
  }
  putEventIdempotencyKey(
    handlerKey: string,
    idempotencyKey: string,
    expiresAt: string,
  ) {
    return infra.putEventIdempotencyKey(
      this.ctx,
      handlerKey,
      idempotencyKey,
      expiresAt,
    );
  }
  hasEventIdempotencyKey(handlerKey: string, idempotencyKey: string) {
    return infra.hasEventIdempotencyKey(this.ctx, handlerKey, idempotencyKey);
  }
  listEventIdempotencyKeys() {
    return infra.listEventIdempotencyKeys(this.ctx);
  }
  deleteExpiredEventIdempotencyKeys() {
    return infra.deleteExpiredEventIdempotencyKeys(this.ctx);
  }
  pruneExpiredEvents(retentionHours: number) {
    return infra.pruneExpiredEvents(this.ctx, retentionHours);
  }
}

/**
 * ------------------
 * SQLite 接続の開始
 * ------------------
 * 親ディレクトリを作り、busy_timeout 5秒・WAL・外部キー有効・synchronous FULL で開く。
 * ファイル DB で WAL へ切り替わらなければ例外にし、初期化の途中失敗では接続を閉じてから投げ直す。
 * migrate が false でない限り未適用 migration を適用してから Store を返す。
 */
export function openDatabase(options: OpenOptions): Store {
  if (options.path.trim() === '') throw new Error('database path is required');
  if (options.path !== ':memory:') {
    mkdirSync(dirname(options.path), {recursive: true});
  }
  const db = new Database(options.path);
  try {
    db.pragma('busy_timeout = 5000');

    const journalMode = db.pragma('journal_mode = WAL', {simple: true});

    if (options.path !== ':memory:' && journalMode !== 'wal') {
      throw new Error(
        `failed to enable WAL journal mode (got ${String(journalMode)})`,
      );
    }
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = FULL');
    const store = new Store(db, options.hooks, options.allowedGuildIds ?? []);
    if (options.migrate !== false) {
      runMigrations(db, store.ctx.nowDate());
    }
    return store;
  } catch (error) {
    db.close();
    throw error;
  }
}
