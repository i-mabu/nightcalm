import type {ChatInputCommandInteraction} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {
  GAME_CONFIG_KEYS,
  formatGameConfigSummary,
  resolveGameConfig,
  type GameConfig,
} from '../../domains/economy/game.js';
import {
  errorMessage,
  expectedGameErrorMessage,
  hasServerAdminPermission,
} from '../shared/shared.js';
import {auditAdminAction} from '../shared/audit.js';
import {replyEphemeral} from '../shared/reply.js';
import {addGuildRole} from '../shared/discord-ops.js';

/**
 * ------------------
 * ポイント経済コマンドの応答
 * ------------------
 * game-config と shop add は管理権限を要求し、それ以外は全メンバーが使える。
 * おみくじ・抽選・購入は interaction.id を冪等キーにし、購入後のロール付与に失敗した場合は再実行で無償に再試行できる。
 */
export async function handlePointsCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  const name = interaction.commandName;
  if (
    !['game-config', 'omikuji', 'points', 'lottery', 'shop', 'buy'].includes(
      name,
    )
  )
    return false;
  const guildId = interaction.guildId!;
  const userId = interaction.user.id;
  const eventId = interaction.id;
  let message: string;

  const isAdminOp =
    name === 'game-config' ||
    (name === 'shop' && interaction.options.getSubcommand() === 'add');
  if (
    isAdminOp &&
    !hasServerAdminPermission(interaction.memberPermissions?.bitfield)
  ) {
    await replyEphemeral(
      interaction,
      'この操作には「管理者」または「サーバー管理」権限が必要です。',
    );
    return true;
  }

  if (name === 'game-config') {
    const current: GameConfig = resolveGameConfig(
      deps.settings.get(guildId, 'game', null),
    );
    for (const key of GAME_CONFIG_KEYS) {
      const value = interaction.options.getInteger(key);
      if (value !== null) current[key] = value;
    }
    deps.settings.set(guildId, 'game', current);
    auditAdminAction({
      action: 'game-config.update',
      actorId: userId,
      guildId,
      fields: {...current},
    });
    message = formatGameConfigSummary(current);
  } else if (name === 'omikuji') {
    try {
      const fortune = deps.store.drawOmikuji({guildId, userId, eventId});
      message = `今日のおみくじは **${fortune}** です。`;
    } catch (error) {
      if (!(await replyKnownGameError(interaction, error))) throw error;
      return true;
    }
  } else if (name === 'points') {
    const balance = deps.store.getPointBalance(guildId, userId);
    message = `所持ポイントは **${balance}pt** です。`;
  } else if (name === 'lottery') {
    const game = resolveGameConfig(deps.settings.get(guildId, 'game', null));
    try {
      const result = deps.store.drawLottery({
        guildId,
        userId,
        eventId,
        cost: game.lottery_cost,
        prize: game.lottery_prize,
        chance: game.lottery_chance,
      });
      message = `${result.won ? `当選しました。追加で ${game.lottery_prize}ptを獲得しました。` : '今回は外れでした。'} 残高は **${result.points.balance}pt** です。`;
    } catch (error) {
      if (!(await replyKnownGameError(interaction, error))) throw error;
      return true;
    }
  } else if (name === 'shop' && interaction.options.getSubcommand() === 'add') {
    const item = {
      itemId: interaction.options.getString('item_id', true).trim(),
      name: interaction.options.getString('name', true).trim(),
      price: interaction.options.getInteger('price', true),
      roleId: interaction.options.getRole('role', true).id,
    };
    if (
      !/^[A-Za-z0-9-]{1,50}$/.test(item.itemId) ||
      !item.name ||
      item.price < 1
    ) {
      await replyEphemeral(
        interaction,
        '商品を登録できませんでした。入力内容に不備があります。商品IDは英数字とハイフンで50文字以内、商品名は空欄不可、価格は1pt以上で入力してください。',
      );
      return true;
    }
    deps.store.upsertShopItem(guildId, item);
    auditAdminAction({
      action: 'shop.add',
      actorId: userId,
      guildId,
      targetId: item.itemId,
      fields: {price: item.price, role_id: item.roleId},
    });
    message = `商品「${item.name}」を登録しました。`;
  } else if (name === 'shop') {
    const items = deps.store.listShopItems(guildId);
    const shown = items.slice(0, 10);
    message = shown.length
      ? shown
          .map(item => `\`${item.itemId}\` — ${item.name}: ${item.price}pt`)
          .join('\n')
      : '販売中の商品はありません。';
    if (items.length > shown.length)
      message += `\nほか${items.length - shown.length}件あります。`;
  } else {
    const itemId = interaction.options.getString('item_id', true);
    let purchase;
    try {
      purchase = deps.store.buyShopItem({guildId, userId, itemId, eventId});
    } catch (error) {
      if (!(await replyKnownGameError(interaction, error))) throw error;
      return true;
    }
    if (!purchase.rolePending) {
      message = `「${purchase.item.name}」は購入済みで、ロールも付与済みです。残高は **${purchase.points.balance}pt** です。`;
    } else {
      try {
        await addGuildRole(deps.client, guildId, userId, purchase.item.roleId);
        deps.store.completeShopRoleGrant(guildId, userId, itemId);
        message = `「${purchase.item.name}」のロールを付与しました。残高は **${purchase.points.balance}pt** です。`;
      } catch (error) {
        logger.error('shop_role_grant_failed_after_purchase', {
          guild_id: guildId,
          user_id: userId,
          item_id: itemId,
          error: errorMessage(error),
        });
        message = `ロールを付与できませんでした。購入は記録されていますが、付与が完了していません。もう一度 \`/buy item_id:${itemId}\` を実行すると、追加のポイントなしで再試行できます。残高は **${purchase.points.balance}pt** です。`;
      }
    }
  }
  await replyEphemeral(interaction, message);
  return true;
}

async function replyKnownGameError(
  interaction: ChatInputCommandInteraction,
  error: unknown,
): Promise<boolean> {
  const message = expectedGameErrorMessage(error);
  if (message === undefined) return false;
  await replyEphemeral(interaction, message);
  return true;
}
