import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type ButtonInteraction,
  type Channel,
  type ChatInputCommandInteraction,
  type Guild,
  type NewsChannel,
  type StageChannel,
  type TextChannel,
  type VoiceChannel,
} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {InviteLinkRecord} from '../../platform/database/invites.js';
import type {GuildDeps} from './deps.js';
import {errorMessage, hasServerAdminPermission} from './shared.js';
import {
  inviteCreatedEmbed,
  inviteUrl,
  rankingEmbed,
  recentEmbed,
  statsEmbed,
} from '../../domains/invite/invite-embeds.js';
import {sendInviteLogEmbed} from './invite-tracker.js';
import {replyEphemeral} from './reply.js';
import {KeyedMutex} from './keyed-mutex.js';
import {auditAdminAction} from './audit.js';

const linkMutex = new KeyedMutex();

function linkKey(guildId: string, ownerId: string): string {
  return `${guildId}:${ownerId}`;
}

type InviteCapableChannel =
  TextChannel | NewsChannel | VoiceChannel | StageChannel;

function canCreateInvite(
  channel: Channel | null,
): channel is InviteCapableChannel {
  return (
    channel !== null &&
    'createInvite' in channel &&
    typeof (channel as {createInvite?: unknown}).createInvite === 'function'
  );
}

function canManageGuild(
  interaction: ChatInputCommandInteraction | ButtonInteraction,
): boolean {
  return hasServerAdminPermission(interaction.memberPermissions?.bitfield);
}

/**
 * ------------------
 * 専用招待リンクボタンの操作種別
 * ------------------
 * create は新規作成、regen は作り直しの確認表示、regen-confirm は作り直しの実行、
 * cancel は確認の取り消しを表す。ボタンIDの第2要素に入る。
 */
export type InviteButtonAction =
  'create' | 'regen' | 'regen-confirm' | 'cancel';

/**
 * ------------------
 * 専用招待リンクボタンIDの生成
 * ------------------
 * invite:<操作>:<所有者ID>:<チャンネルID> の形にし、
 * 押した本人のパネルかどうかをIDだけで照合できるようにする。
 */
export function inviteButtonId(
  action: InviteButtonAction,
  ownerId: string,
  channelId: string,
): string {
  return `invite:${action}:${ownerId}:${channelId}`;
}

/**
 * ------------------
 * 専用招待リンクボタンIDの解析
 * ------------------
 * 要素数・接頭辞・操作種別・所有者IDとチャンネルIDの有無を検証し、
 * 合わないIDは null を返して他機能のボタンとして扱わせる。
 */
export function parseInviteButtonId(
  customId: string,
): {action: InviteButtonAction; ownerId: string; channelId: string} | null {
  const parts = customId.split(':');
  if (parts.length !== 4 || parts[0] !== 'invite') return null;
  const [, action, ownerId, channelId] = parts;
  if (
    action !== 'create' &&
    action !== 'regen' &&
    action !== 'regen-confirm' &&
    action !== 'cancel'
  ) {
    return null;
  }
  if (!ownerId || !channelId) return null;
  return {action, ownerId, channelId};
}

/**
 * ------------------
 * 本人向け専用招待リンクパネルの組み立て
 * ------------------
 * リンク有無と作り直し確認中かどうかで文面とボタンを切り替える3状態のパネルを返す。
 * 送信自体はせず、本人だけに見える応答に載せる前提で使う。
 */
export function buildPanel(args: {
  link: InviteLinkRecord | null;
  ownerId: string;
  channelId: string;
  confirmingRegen?: boolean;
}): {content: string; components: ActionRowBuilder<ButtonBuilder>[]} {
  const {link, ownerId, channelId} = args;
  if (args.confirmingRegen && link) {
    return {
      content:
        '⚠️ リンクを作り直すと、現在のリンクは使えなくなります。\n' +
        `現在のリンク: ${inviteUrl(link.code)}\n作り直してもよろしいですか？`,
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(inviteButtonId('regen-confirm', ownerId, channelId))
            .setLabel('作り直す')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId(inviteButtonId('cancel', ownerId, channelId))
            .setLabel('キャンセル')
            .setStyle(ButtonStyle.Secondary),
        ),
      ],
    };
  }
  if (link) {
    return {
      content:
        '🔗 あなたの専用招待リンクです（無期限・回数無制限）。\n' +
        `${inviteUrl(link.code)}\n招待先: <#${link.channelId}>`,
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(inviteButtonId('regen', ownerId, channelId))
            .setLabel('リンクを作り直す')
            .setStyle(ButtonStyle.Secondary),
        ),
      ],
    };
  }
  return {
    content:
      '🔗 専用招待リンクはまだ作成されていません。\n' +
      `下のボタンから作成できます（招待先: <#${channelId}>）。\n` +
      'リンクは無期限・回数無制限で、このリンクから参加したメンバーはあなたの招待として記録されます。',
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(inviteButtonId('create', ownerId, channelId))
          .setLabel('招待リンクを作成する')
          .setStyle(ButtonStyle.Primary),
      ),
    ],
  };
}

/**
 * ------------------
 * 設置パネルボタンの操作種別
 * ------------------
 * create はその場での専用リンク作成、open は自分のリンク確認・
 * 作り直しパネルを開く操作を表す。所有者情報はIDに含めず、押した本人を対象とする。
 */
export type PlacedPanelAction = 'create' | 'open';

/**
 * ------------------
 * 設置パネルボタンIDの生成
 * ------------------
 * invitepanel:<操作> の形にし、設置済みパネルのボタンであることを接頭辞で判別する。
 */
export function placedPanelButtonId(action: PlacedPanelAction): string {
  return `invitepanel:${action}`;
}

/**
 * ------------------
 * 設置パネルボタンIDの解析
 * ------------------
 * 接頭辞と操作種別が一致する場合だけ操作を返し、
 * それ以外は null として他機能のボタンへ回す。
 */
export function parsePlacedPanelButtonId(
  customId: string,
): {action: PlacedPanelAction} | null {
  const parts = customId.split(':');
  if (parts.length !== 2 || parts[0] !== 'invitepanel') return null;
  if (parts[1] !== 'create' && parts[1] !== 'open') return null;
  return {action: parts[1]};
}

/**
 * ------------------
 * 招待リンク発行パネルの組み立て
 * ------------------
 * チャンネルに常設する Embed と、作成・確認の2ボタンを返す。1人1件・無期限・
 * 回数無制限である旨は Embed 文面で案内する。
 */
export function buildPlacedPanel(): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🔗 招待リンク発行パネル')
    .setDescription(
      '下のボタンから、専用招待リンクを作成できます。\n' +
        '・リンクは無期限・回数無制限で、1人につき1件までです。\n' +
        '・このリンクから参加したメンバーは、あなたの招待として記録されます。\n' +
        '・確認と作り直しは「自分のリンクを確認・作り直し」ボタンから行えます。',
    );
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(placedPanelButtonId('create'))
          .setLabel('招待リンクを作成する')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(placedPanelButtonId('open'))
          .setLabel('自分のリンクを確認・作り直し')
          .setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

async function createUserLink(
  deps: GuildDeps,
  guild: Guild,
  owner: {id: string},
  channelId: string,
): Promise<InviteLinkRecord> {
  const target =
    guild.channels.cache.get(channelId) ??
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!canCreateInvite(target)) {
    throw new Error(
      '招待リンクを作成できませんでした。指定されたチャンネルでは招待リンクを作成できません。テキストチャンネルなど、招待リンクを作成できるチャンネルを指定してください。',
    );
  }
  const me = guild.members.me;
  if (
    me &&
    !target.permissionsFor(me)?.has(PermissionFlagsBits.CreateInstantInvite)
  ) {
    throw new Error(
      '招待リンクを作成できませんでした。Botにそのチャンネルで招待リンクを作成する権限がありません。管理者に権限設定の確認を依頼してください。',
    );
  }

  const member = await guild.members.fetch(owner.id).catch(() => null);
  const memberPermissions = member ? target.permissionsFor(member) : null;
  if (
    !memberPermissions?.has(PermissionFlagsBits.ViewChannel) ||
    !memberPermissions.has(PermissionFlagsBits.CreateInstantInvite)
  ) {
    throw new Error(
      '招待リンクを作成できませんでした。このチャンネルで招待リンクを作成する権限がありません。チャンネルの閲覧と招待リンクの作成が許可されているチャンネルでお試しください。',
    );
  }
  const invite = await target.createInvite({
    maxAge: 0,
    maxUses: 0,
    unique: true,

    reason: `invite-tracker: owner=${owner.id}`,
  });
  const link: InviteLinkRecord = {
    guildId: guild.id,
    code: invite.code,
    ownerId: owner.id,
    channelId: target.id,
    createdAt: Date.now(),
  };
  deps.store.addInviteLink(link);
  await sendInviteLogEmbed(
    deps,
    guild.id,
    'invite_create',
    inviteCreatedEmbed({
      userId: owner.id,
      viaBot: true,
      code: link.code,
      channelId: link.channelId,
      at: link.createdAt,
    }),
  );
  return link;
}

/**
 * ------------------
 * inviteコマンドの振り分け
 * ------------------
 * invite 以外のコマンドでは false を返し、create は本人用パネル、
 * stats は招待実績（他人のリンクはサーバー管理権限がある場合だけ表示）、
 * ranking は上位10人、recent と panel は管理権限必須で処理する。
 * サーバー外ではその旨を返して true とする。
 */
export async function handleInviteCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  if (interaction.commandName !== 'invite') return false;
  const guild = interaction.guild;
  if (!guild || !interaction.guildId) {
    await replyEphemeral(
      interaction,
      'このコマンドはサーバー内で実行してください。',
    );
    return true;
  }
  const guildId = interaction.guildId;
  const sub = interaction.options.getSubcommand();

  if (sub === 'create') {
    const channelOption = interaction.options.getChannel('channel');
    const channelId = channelOption?.id ?? interaction.channelId;
    const link = deps.store.getInviteLinkByOwner(guildId, interaction.user.id);
    await interaction.reply({
      ...buildPanel({link, ownerId: interaction.user.id, channelId}),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (sub === 'stats') {
    const target = interaction.options.getUser('user') ?? interaction.user;
    const stats = deps.store.inviteStats(guildId, target.id);

    const canSeeLink =
      target.id === interaction.user.id || canManageGuild(interaction);
    const link = canSeeLink
      ? deps.store.getInviteLinkByOwner(guildId, target.id)
      : null;
    await interaction.reply({
      embeds: [statsEmbed({userId: target.id, stats, link})],
      allowedMentions: {parse: []},
    });
    return true;
  }

  if (sub === 'ranking') {
    const entries = deps.store.inviteRanking(guildId, 10);
    await interaction.reply({
      embeds: [rankingEmbed(entries)],
      allowedMentions: {parse: []},
    });
    return true;
  }

  if (sub === 'recent') {
    if (!canManageGuild(interaction)) {
      await replyEphemeral(
        interaction,
        'この操作には「管理者」または「サーバー管理」権限が必要です。',
      );
      return true;
    }
    await interaction.reply({
      embeds: [recentEmbed(deps.store.recentInviteJoins(guildId, 10))],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (sub === 'panel') {
    if (!canManageGuild(interaction)) {
      await replyEphemeral(
        interaction,
        'この操作には「管理者」または「サーバー管理」権限が必要です。',
      );
      return true;
    }
    const channelOption = interaction.options.getChannel('channel');
    const channelId = channelOption?.id ?? interaction.channelId;
    const target =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));
    if (
      !target ||
      (target.type !== ChannelType.GuildText &&
        target.type !== ChannelType.GuildAnnouncement)
    ) {
      await replyEphemeral(
        interaction,
        'パネルを設置できませんでした。設置先が対応していないチャンネルです。テキストチャンネルまたはアナウンスチャンネルを指定してください。',
      );
      return true;
    }
    const me = guild.members.me;
    if (
      me &&
      (!target.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages) ||
        !target.permissionsFor(me)?.has(PermissionFlagsBits.EmbedLinks))
    ) {
      await replyEphemeral(
        interaction,
        'パネルを設置できませんでした。Botにそのチャンネルへ投稿する権限がありません。「メッセージを送信」と「埋め込みリンク」権限が必要です。権限設定を確認してください。',
      );
      return true;
    }
    await target.send(buildPlacedPanel());
    auditAdminAction({
      action: 'invite.panel',
      actorId: interaction.user.id,
      guildId,
      targetId: target.id,
    });
    await replyEphemeral(
      interaction,
      `招待リンク発行パネルを <#${target.id}> に設置しました。`,
    );
    return true;
  }

  return true;
}

/**
 * ------------------
 * 専用招待リンクボタンの実行
 * ------------------
 * 本人用パネルのボタンを処理し、他人のパネル操作は拒否する。作成・
 * 作り直しはサーバーと所有者単位で直列化し、
 * 作り直しでは旧リンクを Discord と記録の両方から消してから新規発行する。
 * 失敗時は理由を本人だけに見える形で返す。
 */
export async function handleInviteButton(
  deps: GuildDeps,
  interaction: ButtonInteraction,
): Promise<boolean> {
  const parsed = parseInviteButtonId(interaction.customId);
  if (!parsed || !interaction.guild) return false;
  if (interaction.user.id !== parsed.ownerId) {
    await interaction.reply({
      content:
        'このパネルは操作できません。ほかのメンバーのパネルです。`/invite create` で自分のパネルを開いてください。',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }
  const guild = interaction.guild;
  const ownerId = parsed.ownerId;

  if (parsed.action === 'regen' || parsed.action === 'cancel') {
    const link = deps.store.getInviteLinkByOwner(guild.id, ownerId);
    await interaction.update(
      buildPanel({
        link,
        ownerId,
        channelId: parsed.channelId,
        confirmingRegen: parsed.action === 'regen',
      }),
    );
    return true;
  }

  await interaction.deferUpdate();
  try {
    const link = await linkMutex.run(linkKey(guild.id, ownerId), async () => {
      if (parsed.action === 'regen-confirm') {
        const old = deps.store.getInviteLinkByOwner(guild.id, ownerId);
        if (old) {
          await guild.invites.delete(old.code).catch(() => undefined);
          deps.store.removeInviteLink(guild.id, old.code);
        }
      } else {
        const existing = deps.store.getInviteLinkByOwner(guild.id, ownerId);
        if (existing) return existing;
      }
      return createUserLink(deps, guild, {id: ownerId}, parsed.channelId);
    });
    await interaction.editReply(
      buildPanel({link, ownerId, channelId: parsed.channelId}),
    );
  } catch (error) {
    logger.error('invite_link_button_failed', {
      guild_id: guild.id,
      user_id: ownerId,
      error: errorMessage(error),
    });
    await interaction.followUp({
      content:
        error instanceof Error
          ? error.message
          : '招待リンクを作成できませんでした。時間をおいて、もう一度お試しください。',
      flags: MessageFlags.Ephemeral,
    });
  }
  return true;
}

/**
 * ------------------
 * 設置パネルボタンの実行
 * ------------------
 * 常設パネルの作成ボタンでは既存リンクがあればそれを案内し、
 * 無ければ押したチャンネルを招待先として発行する。確認ボタンは本人用パネルを開く。
 * 対象外のボタンでは false を返し、失敗理由は本人だけに見える応答で返す。
 */
export async function handleInvitePanelButton(
  deps: GuildDeps,
  interaction: ButtonInteraction,
): Promise<boolean> {
  const parsed = parsePlacedPanelButtonId(interaction.customId);
  if (!parsed || !interaction.guild || !interaction.channelId) return false;
  const guild = interaction.guild;

  if (parsed.action === 'open') {
    const link = deps.store.getInviteLinkByOwner(guild.id, interaction.user.id);
    await interaction.reply({
      ...buildPanel({
        link,
        ownerId: interaction.user.id,
        channelId: interaction.channelId,
      }),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  await interaction.deferReply({flags: MessageFlags.Ephemeral});
  try {
    const outcome = await linkMutex.run(
      linkKey(guild.id, interaction.user.id),
      async () => {
        const existing = deps.store.getInviteLinkByOwner(
          guild.id,
          interaction.user.id,
        );
        if (existing) return {link: existing, created: false};
        const link = await createUserLink(
          deps,
          guild,
          {id: interaction.user.id},
          interaction.channelId,
        );
        return {link, created: true};
      },
    );
    if (!outcome.created) {
      await interaction.editReply(
        `専用招待リンクはすでに作成されています。\n${inviteUrl(outcome.link.code)}\n` +
          '作り直す場合は、パネルの「自分のリンクを確認・作り直し」ボタンから行えます。',
      );
      return true;
    }
    const link = outcome.link;
    await interaction.editReply(
      `専用招待リンクを作成しました（無期限・回数無制限）。\n${inviteUrl(link.code)}\n` +
        'このリンクから参加したメンバーは、あなたの招待として記録されます。',
    );
  } catch (error) {
    logger.error('invite_panel_link_failed', {
      guild_id: guild.id,
      user_id: interaction.user.id,
      error: errorMessage(error),
    });
    await interaction.editReply(
      error instanceof Error
        ? error.message
        : '招待リンクを作成できませんでした。時間をおいて、もう一度お試しください。',
    );
  }
  return true;
}
