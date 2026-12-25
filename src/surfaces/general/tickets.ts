import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {
  getSetting,
  type GuildSettingsMap,
} from '../../platform/guild-settings.js';
import {errorMessage} from '../shared/shared.js';
import {
  canUseStaffOperation,
  requiredStaffRank,
  staffPermissionMessage,
} from '../shared/staff-roles.js';
import {
  createForumThread,
  createGuildChannel,
  deleteGuildChannel,
  listChannelMessages,
  sendChannelEmbed,
  sendChannelMessage,
  type OverwriteSpec,
} from '../shared/discord-ops.js';
import {tempVoiceChannelName} from '../backstage/vc-auto.js';
import {replyEphemeral} from '../shared/reply.js';
import {KeyedMutex} from '../shared/keyed-mutex.js';
import {auditAdminAction} from '../shared/audit.js';
import {isNotFoundError} from '../shared/discord-ops.js';
import {EMBED_COLORS} from '../../platform/embed-style.js';

/**
 * 📨 チケット受付パネルの埋め込み
 * 通常チケットと月隠れ相談で題名・色・説明を切り替える。
 * 説明文は従来の通常メッセージ本文をそのまま移したもので、文面は変えない。
 */
export function buildTicketPanelEmbed(kind: TicketKind): EmbedBuilder {
  if (kind === 'tsukigakure') {
    return new EmbedBuilder()
      .setColor(EMBED_COLORS.muted)
      .setTitle('🌙 月隠れ相談受付')
      .setDescription(
        '特定のメンバーとの相性や人間関係で浮上しづらい方は、下のボタンから非公開で相談できます。相談内容は月隠れ担当だけが閲覧し、通常の対応記録には残しません。苦手という理由だけで相手が処罰されることはありません。',
      );
  }
  return new EmbedBuilder()
    .setColor(EMBED_COLORS.primary)
    .setTitle('🎫 チケット受付')
    .setDescription(
      '運営への個別相談は、下のボタンからチケットを開いてください。チケット内はあなたと運営だけが見られます。',
    );
}

const ticketMutex = new KeyedMutex();

/**
 * ⚙️ チケット受付設定の保存形式
 * 作成先カテゴリーと担当ロールは必須。record_channel_id は通常チケットの
 * 対応記録フォーラムで、無い場合は記録を残さずに閉じる。月隠れ相談の設定には使わない。
 */
export interface TicketConfig {
  category_id: string;
  staff_role_id: string;
  record_channel_id?: string;
}

/**
 * 📝 開設中チケットの記録形式
 * チャンネルIDをキーにした対応表の値で、開いた本人・種別・開設日時を持つ。
 * kind が general か tsukigakure かで、閉じる際の記録転記の有無が分かれる。
 */
export interface TicketRecord {
  user_id: string;
  kind: 'general' | 'tsukigakure';
  opened_at: string;
}

type TicketKind = TicketRecord['kind'];

/**
 * 🔐 非公開テキストチャンネルの権限上書き
 * @everyone の閲覧（1024）を deny し、本人と担当ロールに閲覧＋送信（3072）を allow する。
 * チケット・月隠れ相談・専用チャンネルで共用する。
 */
export function privateOverwrites(
  guildId: string,
  userId: string,
  roleId: string,
): OverwriteSpec[] {
  return [
    {id: guildId, type: 0, allow: '0', deny: '1024'},
    {id: userId, type: 1, allow: '3072', deny: '0'},
    {id: roleId, type: 0, allow: '3072', deny: '0'},
  ];
}

/**
 * 🔐 相手を締め出す専用VCの権限上書き
 * @everyone は閲覧＋接続（1049600）を deny し、本人と担当ロールは閲覧＋接続＋発言（3146752）を allow する。
 * 指定相手には接続（1048576）だけを個別に deny し、通知はしない。
 */
export function privateVoiceOverwrites(
  guildId: string,
  memberId: string,
  roleId: string,
  blockId: string,
): OverwriteSpec[] {
  return [
    {id: guildId, type: 0, allow: '0', deny: '1049600'},
    {id: memberId, type: 1, allow: '3146752', deny: '0'},
    {id: roleId, type: 0, allow: '3146752', deny: '0'},
    {id: blockId, type: 1, allow: '0', deny: '1048576'},
  ];
}

/**
 * 📝 対応記録の分割規則
 * 既定1900文字（UTF-16コード単位）以内に収め、可能なら直前の改行で切る。
 * 改行が無い場合はサロゲートペアを割らない位置で強制的に切る。空文字では空配列を返す。
 */
export function chunkTranscript(text: string, size = 1900): string[] {
  const limit = Number.isFinite(size) ? Math.max(1, Math.trunc(size)) : 1900;
  const chunks: string[] = [];
  let start = 0;
  while (text.length - start > limit) {
    let cut = text.lastIndexOf('\n', start + limit) - start;
    if (cut <= 0) {
      cut = limit;

      const before = text.charCodeAt(start + cut - 1);
      if (before >= 0xd800 && before <= 0xdbff && cut > 1) cut--;
    }
    chunks.push(text.slice(start, start + cut));
    start += cut;
    if (text[start] === '\n') start++;
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

/**
 * 📝 対応記録行の整形
 * 本文が空白だけのメッセージは落とし、残りを [日時] 名前: 本文 の1行にする。
 * 名前中の改行は空白に潰し、記録の行構造を壊させない。
 */
export function buildTranscriptLines(
  messages: Array<{timestamp: string; authorName: string; content: string}>,
): string[] {
  return messages
    .filter(item => (item.content ?? '').trim())
    .map(item => {
      const author = (item.authorName ?? 'unknown').replace(/[\r\n]+/g, ' ');
      return `[${item.timestamp ?? ''}] ${author}: ${item.content}`;
    });
}

function ticketConfigOf(
  settings: GuildSettingsMap,
  kind: TicketKind,
): TicketConfig | null {
  const raw = getSetting<unknown>(
    settings,
    kind === 'tsukigakure' ? 'tsukigakure.config' : 'ticket.config',
    null,
  );

  if (raw === null || typeof raw !== 'object') return null;
  const config = raw as Partial<TicketConfig>;
  if (!config.category_id || !config.staff_role_id) return null;
  return {
    category_id: config.category_id,
    staff_role_id: config.staff_role_id,
    ...(config.record_channel_id
      ? {record_channel_id: config.record_channel_id}
      : {}),
  };
}

function ticketChannelsOf(
  settings: GuildSettingsMap,
): Record<string, TicketRecord> {
  const raw = getSetting<unknown>(settings, 'ticket.channels', {});
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};

  const channels: Record<string, TicketRecord> = {};
  for (const [channelId, record] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (record === null || typeof record !== 'object') continue;
    const candidate = record as Partial<TicketRecord>;
    if (!candidate.user_id) continue;
    if (candidate.kind !== 'general' && candidate.kind !== 'tsukigakure')
      continue;
    channels[channelId] = {
      user_id: candidate.user_id,
      kind: candidate.kind,
      opened_at: candidate.opened_at ?? '',
    };
  }
  return channels;
}

/**
 * 📌 チケット開設の直列化
 * サーバー単位の mutex で開設と閉鎖を直列化し、二重開設を防ぐ。同じ本人の同じ種別が
 * 既に開いていれば新規作成せず既存チャンネルを返す。eventId は現状使っていない。
 */
export async function openTicketChannel(
  deps: GuildDeps,
  guildId: string,
  userId: string,
  kind: TicketKind,
  eventId: string,
  userDisplayName?: string,
): Promise<{channelId?: string; error?: string}> {
  return ticketMutex.run(guildId, () =>
    openTicketChannelLocked(
      deps,
      guildId,
      userId,
      kind,
      eventId,
      userDisplayName,
    ),
  );
}

async function openTicketChannelLocked(
  deps: GuildDeps,
  guildId: string,
  userId: string,
  kind: TicketKind,
  eventId: string,
  userDisplayName?: string,
): Promise<{channelId?: string; error?: string}> {
  const settings = deps.settings.getAll(guildId);
  const config = ticketConfigOf(settings, kind);
  if (!config)
    return {
      error:
        'チケットを開けませんでした。受付の設定がまだ完了していません。運営に連絡してください。',
    };
  const channels = ticketChannelsOf(settings);
  const existing = Object.entries(channels).find(
    ([, record]) => record.user_id === userId && record.kind === kind,
  );
  if (existing) return {channelId: existing[0]};
  const username = deps.state.memberName(
    guildId,
    userId,
    userDisplayName ?? 'メンバー',
  );
  const created = await createGuildChannel(deps.client, guildId, {
    name:
      kind === 'tsukigakure'
        ? `月隠れ相談-${username}`
        : `チケット-${username}`,
    type: 0,
    parentId: config.category_id,
    overwrites: privateOverwrites(guildId, userId, config.staff_role_id),
  });
  channels[created.id] = {
    user_id: userId,
    kind,
    opened_at: new Date().toISOString(),
  };
  deps.settings.set(guildId, 'ticket.channels', channels);
  const intro =
    kind === 'tsukigakure'
      ? `<@${userId}> さんの月隠れ相談です。このチャンネルは相談者と月隠れ担当だけが見られます。相談内容は通常の対応記録には残しません。対応が終わりましたら、「閉じる」ボタンから終了してください。`
      : `<@${userId}> さんのチケットです。運営が対応します。対応が終わりましたら、「閉じる」ボタンから終了してください。${
          config.record_channel_id
            ? '閉じた後は、対応記録が記録先フォーラムへ転記されます。'
            : ''
        }`;
  const closeButton = new ButtonBuilder()
    .setCustomId('ticket:close')
    .setStyle(ButtonStyle.Danger)
    .setLabel('閉じる');
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(closeButton);
  try {
    await sendChannelMessage(deps.client, created.id, intro, {
      components: [row],
    });
  } catch (error) {
    const rollback = ticketChannelsOf(deps.settings.getAll(guildId));
    delete rollback[created.id];
    deps.settings.set(guildId, 'ticket.channels', rollback);
    await deleteGuildChannel(deps.client, created.id).catch(() => undefined);
    throw error;
  }
  return {channelId: created.id};
}

/**
 * 🔐 チケットを閉じられる範囲
 * 閉じられるのは開いた本人と、夜衛以上の役職（または「管理者」／「サーバー管理」権限）の保持者だけ。
 * 月隠れ相談も同じ扱いとする。実行はチケットチャンネル内からだけ受け付け、そのチャンネルは
 * 本人と担当ロールだけが見られるため、担当でない運営が他人のチケットを閉じる経路も実質無い。
 */
async function closeTicketChannel(
  deps: GuildDeps,
  guildId: string,
  channelId: string,
  closedBy: string,
  closedByIsAdmin: boolean,
  eventId: string,
): Promise<string> {
  return ticketMutex.run(guildId, () =>
    closeTicketChannelLocked(
      deps,
      guildId,
      channelId,
      closedBy,
      closedByIsAdmin,
      eventId,
    ),
  );
}

async function closeTicketChannelLocked(
  deps: GuildDeps,
  guildId: string,
  channelId: string,
  closedBy: string,
  closedByIsAdmin: boolean,
  _eventId: string,
): Promise<string> {
  const settings = deps.settings.getAll(guildId);
  const channels = ticketChannelsOf(settings);
  const record = channels[channelId];
  if (!record)
    return 'チケットを閉じられませんでした。このチャンネルはチケットではありません。チケットのチャンネルで実行してください。';
  if (record.user_id !== closedBy && !closedByIsAdmin) {
    return 'チケットを閉じられませんでした。閉じられるのは、開いた本人と夜衛以上の役職（またはサーバー管理権限）の保持者だけです。本人または夜衛以上のメンバーに依頼してください。';
  }

  if (record.kind === 'general') {
    const config = ticketConfigOf(settings, 'general');
    if (config?.record_channel_id) {
      try {
        const messages = await listChannelMessages(
          deps.client,
          channelId,
          1000,
        );
        const lines = buildTranscriptLines(messages);
        const thread = await createForumThread(
          deps.client,
          config.record_channel_id,
          `チケット記録 ${record.opened_at.slice(0, 10)} ${record.user_id}`,
          `チケット対応記録\n開いたメンバー: <@${record.user_id}>\n開いた日時: ${record.opened_at}\n閉じたメンバー: <@${closedBy}>\n記録したメッセージ数: ${lines.length}`,
        );
        const chunks = chunkTranscript(
          lines.join('\n') || '（本文のあるメッセージはありませんでした。）',
        );
        for (const chunk of chunks) {
          await sendChannelMessage(deps.client, thread.id, chunk, {
            suppressMentions: true,
          });
        }
      } catch (error) {
        logger.error('ticket_record_failed', {
          guild_id: guildId,
          channel_id: channelId,
          error: errorMessage(error),
        });
        return 'チケットを閉じられませんでした。対応記録への転記に失敗したため、チャンネルは削除していません。運営に連絡してください。';
      }
    }
  }

  try {
    await deleteGuildChannel(deps.client, channelId);
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
  }
  const latest = ticketChannelsOf(deps.settings.getAll(guildId));
  delete latest[channelId];
  deps.settings.set(guildId, 'ticket.channels', latest);
  return record.kind === 'tsukigakure'
    ? '月隠れ相談を閉じました。記録は残していません。'
    : 'チケットを閉じました。';
}

/**
 * ⚠️ チケット閉鎖の失敗吸収
 * 閉鎖処理の例外はログに残して利用者向け文面に変換し、呼び出し側へは投げない。
 * 記録転記に失敗した場合はチャンネルを消さずにその旨を返す。
 */
export async function closeTicketSafely(
  deps: GuildDeps,
  guildId: string,
  channelId: string,
  closedBy: string,
  closedByIsAdmin: boolean,
  eventId: string,
): Promise<string> {
  try {
    return await closeTicketChannel(
      deps,
      guildId,
      channelId,
      closedBy,
      closedByIsAdmin,
      eventId,
    );
  } catch (error) {
    logger.error('ticket_close_failed', {
      guild_id: guildId,
      channel_id: channelId,
      error: errorMessage(error),
    });
    return 'チケットを閉じられませんでした。処理中に問題が発生しました。運営に連絡してください。';
  }
}

/**
 * 🤖 チケット系コマンドの応答
 * ticket close 以外は役職配分の格付けを要求する。panel は設定を保存してから受付ボタンを投稿し、
 * 月隠れの room と vc は担当ロールだけが見られる専用チャンネルを作る。
 */
export async function handleTicketCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  const name = interaction.commandName;
  if (name !== 'ticket' && name !== 'tsukigakure') return false;
  const guildId = interaction.guildId!;
  const sub = interaction.options.getSubcommand();
  let message: string;

  const isClose = name === 'ticket' && sub === 'close';
  const requiredRank = requiredStaffRank(name, sub);
  if (
    !isClose &&
    requiredRank !== null &&
    !canUseStaffOperation(deps.settings, guildId, interaction, requiredRank)
  ) {
    await replyEphemeral(interaction, staffPermissionMessage(requiredRank));
    return true;
  }

  if (name === 'ticket' && sub === 'panel') {
    const config: TicketConfig = {
      category_id: interaction.options.getChannel('category', true).id,
      staff_role_id: interaction.options.getRole('staff_role', true).id,
      ...(interaction.options.getChannel('record_channel')
        ? {
            record_channel_id:
              interaction.options.getChannel('record_channel')!.id,
          }
        : {}),
    };
    deps.settings.set(guildId, 'ticket.config', config);
    const button = new ButtonBuilder()
      .setCustomId('ticket:open:general')
      .setStyle(ButtonStyle.Primary)
      .setLabel('チケットを開く');
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(button);
    await sendChannelEmbed(
      deps.client,
      interaction.options.getChannel('channel', true).id,
      buildTicketPanelEmbed('general'),
      {components: [row]},
    );
    auditAdminAction({
      action: 'ticket.panel',
      actorId: interaction.user.id,
      guildId,
      targetId: config.category_id,
    });
    message = 'チケット受付パネルを設置しました。';
  } else if (name === 'ticket') {
    message = await closeTicketSafely(
      deps,
      guildId,
      interaction.channelId,
      interaction.user.id,
      canUseStaffOperation(deps.settings, guildId, interaction, 1),
      interaction.id,
    );
  } else if (sub === 'panel') {
    const config: TicketConfig = {
      category_id: interaction.options.getChannel('category', true).id,
      staff_role_id: interaction.options.getRole('staff_role', true).id,
    };
    deps.settings.set(guildId, 'tsukigakure.config', config);
    const button = new ButtonBuilder()
      .setCustomId('ticket:open:tsukigakure')
      .setStyle(ButtonStyle.Secondary)
      .setLabel('月隠れ相談を開く');
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(button);
    await sendChannelEmbed(
      deps.client,
      interaction.options.getChannel('channel', true).id,
      buildTicketPanelEmbed('tsukigakure'),
      {components: [row]},
    );
    auditAdminAction({
      action: 'tsukigakure.panel',
      actorId: interaction.user.id,
      guildId,
      targetId: config.category_id,
    });
    message = '月隠れ相談の受付パネルを設置しました。';
  } else if (sub === 'room') {
    const config = ticketConfigOf(deps.settings.getAll(guildId), 'tsukigakure');
    if (!config) {
      message =
        '実行できませんでした。月隠れ相談の設定がまだ完了していません。先に `/tsukigakure panel` で担当ロールとカテゴリーを設定してください。';
    } else {
      const member = interaction.options.getUser('member', true);
      const username = deps.state.memberName(
        guildId,
        member.id,
        member.globalName || member.username || member.id,
      );
      const created = await createGuildChannel(deps.client, guildId, {
        name: `月隠れ-${username}`,
        type: 0,
        parentId: config.category_id,
        overwrites: privateOverwrites(guildId, member.id, config.staff_role_id),
      });
      await sendChannelMessage(
        deps.client,
        created.id,
        `<@${member.id}> さんの専用チャンネルです。このチャンネルは相談者と月隠れ担当だけが見られます。`,
      );
      auditAdminAction({
        action: 'tsukigakure.room',
        actorId: interaction.user.id,
        guildId,
        targetId: member.id,
        fields: {channel_id: created.id},
      });
      message = `月隠れ相談用の限定チャンネル <#${created.id}> を作成しました。`;
    }
  } else {
    const config = ticketConfigOf(deps.settings.getAll(guildId), 'tsukigakure');
    if (!config) {
      message =
        '実行できませんでした。月隠れ相談の設定がまだ完了していません。先に `/tsukigakure panel` で担当ロールとカテゴリーを設定してください。';
    } else {
      const member = interaction.options.getUser('member', true);
      const block = interaction.options.getUser('block', true);
      if (member.id === block.id) {
        message =
          '専用VCを作成できませんでした。相談者と接続を拒否する相手に、同じメンバーは指定できません。別のメンバーを指定してください。';
        await replyEphemeral(interaction, message);
        return true;
      }
      const username = deps.state.memberName(
        guildId,
        member.id,
        member.globalName || member.username || member.id,
      );
      const created = await createGuildChannel(deps.client, guildId, {
        name: tempVoiceChannelName(username),
        type: 2,
        parentId: config.category_id,
        overwrites: privateVoiceOverwrites(
          guildId,
          member.id,
          config.staff_role_id,
          block.id,
        ),
      });
      auditAdminAction({
        action: 'tsukigakure.vc',
        actorId: interaction.user.id,
        guildId,
        targetId: member.id,
        fields: {channel_id: created.id, blocked_id: block.id},
      });
      message = `月隠れ相談用の専用VC <#${created.id}> を作成しました。指定した相手はこのVCに接続できません。相手へ通知はされません。`;
    }
  }
  await replyEphemeral(interaction, message);
  return true;
}

/**
 * 📌 チケットボタンの応答
 * 開くボタンは種別を customId で受け取り、結果を本人だけに知らせる。閉じるボタンは
 * 本人か運営かを確認してから閉鎖し、チャンネル削除で返信先が消えても結果はログに残す。
 */
export async function handleTicketButton(
  deps: GuildDeps,
  interaction: ButtonInteraction,
): Promise<boolean> {
  const customId = interaction.customId;
  if (
    customId === 'ticket:open:general' ||
    customId === 'ticket:open:tsukigakure'
  ) {
    const kind: TicketKind =
      customId === 'ticket:open:tsukigakure' ? 'tsukigakure' : 'general';
    const guildId = interaction.guildId ?? '';
    try {
      const result = await openTicketChannel(
        deps,
        guildId,
        interaction.user.id,
        kind,
        interaction.id,
        interaction.user.globalName || interaction.user.username,
      );
      await interaction.reply({
        content: result.channelId
          ? kind === 'tsukigakure'
            ? `月隠れ相談はこちらです：<#${result.channelId}>`
            : `チケットはこちらです：<#${result.channelId}>`
          : (result.error ??
            'チケットを作成できませんでした。時間をおいてもう一度お試しいただくか、運営に連絡してください。'),
        flags: MessageFlags.Ephemeral,
      });
    } catch (error) {
      logger.error('ticket_open_failed', {
        guild_id: guildId,
        user_id: interaction.user.id,
        kind,
        error: errorMessage(error),
      });
      await interaction.reply({
        content:
          'チケットを作成できませんでした。時間をおいてもう一度お試しいただくか、運営に連絡してください。',
        flags: MessageFlags.Ephemeral,
      });
    }
    return true;
  }
  if (customId === 'ticket:close') {
    const guildId = interaction.guildId ?? '';
    const channelId = interaction.channelId;
    const settings = deps.settings.getAll(guildId);
    const record = ticketChannelsOf(settings)[channelId];
    if (!record) {
      await interaction.reply({
        content:
          'チケットを閉じられませんでした。このチャンネルはチケットではありません。チケットのチャンネルで実行してください。',
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }
    const isAdmin = canUseStaffOperation(
      deps.settings,
      guildId,
      interaction,
      1,
    );
    if (record.user_id !== interaction.user.id && !isAdmin) {
      await interaction.reply({
        content:
          'チケットを閉じられませんでした。閉じられるのは、開いた本人と夜衛以上の役職（またはサーバー管理権限）の保持者だけです。本人または夜衛以上のメンバーに依頼してください。',
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    await interaction.deferReply({flags: MessageFlags.Ephemeral});
    const outcome = await closeTicketSafely(
      deps,
      guildId,
      channelId,
      interaction.user.id,
      isAdmin,
      interaction.id,
    );
    logger.info('ticket_closed', {
      guild_id: guildId,
      channel_id: channelId,
      kind: record.kind,
      outcome,
    });
    try {
      await interaction.editReply({content: outcome});
    } catch (error) {
      logger.info('ticket_close_result_undelivered', {
        guild_id: guildId,
        channel_id: channelId,
        error: errorMessage(error),
      });
    }
    return true;
  }
  return false;
}
