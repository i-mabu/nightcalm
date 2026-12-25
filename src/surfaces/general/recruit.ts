import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from 'discord.js';
import type {RecruitmentRecord} from '../../platform/database/index.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {canUseStaffOperation} from '../shared/staff-roles.js';
import {EMBED_COLORS} from '../../platform/embed-style.js';
import {truncateWithEllipsis} from '../../platform/text.js';

/**
 * 📌 募集モーダルの識別子
 * /recruit で開く入力フォームの customId で、送信時の振り分けにも使う。
 */
export const RECRUIT_MODAL_ID = 'recruit:create';

/**
 * 📌 募集人数の上限
 * 参加ボタンで入れる人数の最大値で、DB 側の CHECK 制約とも一致させる。
 */
export const RECRUIT_CAPACITY_MAX = 50;

const NO_MENTIONS = {parse: []} as const;

/**
 * 📌 募集人数の入力解析
 * 全角数字と前後の空白・「人」の後付けを許し、1〜50の整数だけを通す。
 * 解釈できない入力は null にして、呼び出し側でエラー文を返させる。
 */
export function parseRecruitCapacity(text: string): number | null {
  const normalized = text
    .trim()
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/人$/, '')
    .trim();
  if (!/^\d+$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isSafeInteger(value) || value < 1 || value > RECRUIT_CAPACITY_MAX)
    return null;
  return value;
}

function recruitField(
  id: string,
  label: string,
  style: TextInputStyle,
  required: boolean,
  maxLength: number,
  placeholder: string,
  value?: string,
): ActionRowBuilder<TextInputBuilder> {
  const input = new TextInputBuilder()
    .setCustomId(id)
    .setLabel(label)
    .setStyle(style)
    .setRequired(required)
    .setMaxLength(maxLength)
    .setPlaceholder(placeholder);
  if (value !== undefined) input.setValue(value);
  return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
}

/**
 * 📌 募集テンプレート入力フォーム
 * タイトル・日時・内容・募集人数・備考の5項目で、内容欄には書き方の雛形を入れておく。
 * 募集人数は参加ボタンで入れる人数で、募集者自身は自動では数えない。
 */
export function buildRecruitModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(RECRUIT_MODAL_ID)
    .setTitle('募集を作成')
    .addComponents(
      recruitField(
        'title',
        'タイトル',
        TextInputStyle.Short,
        true,
        100,
        '例：VALORANT カスタム募集',
      ),
      recruitField(
        'schedule',
        '日時（任意）',
        TextInputStyle.Short,
        false,
        100,
        '例：今日 21:00〜',
      ),
      recruitField(
        'body',
        '募集内容',
        TextInputStyle.Paragraph,
        true,
        1500,
        '内容や参加条件を書いてください',
        '内容：\n参加条件：\nVC：',
      ),
      recruitField(
        'capacity',
        '募集人数（参加ボタンで入れる人数）',
        TextInputStyle.Short,
        true,
        10,
        '例：4（1〜50）',
      ),
      recruitField(
        'note',
        '備考（任意）',
        TextInputStyle.Paragraph,
        false,
        500,
        '例：初心者歓迎、途中参加OK',
      ),
    );
}

function statusLabel(
  recruitment: RecruitmentRecord,
  participants: string[],
): string {
  if (recruitment.status === 'closed') return '締切';
  if (participants.length >= recruitment.capacity) return '満員';
  return '募集中';
}

/**
 * 📨 募集メッセージの埋め込み
 * 状態（募集中／満員／締切）をタイトルと色で示し、日時・参加枠・参加者・備考を並べる。
 * 参加者はメンション形式で参加順に列挙し、誰もいなければその旨を書く。
 * 定員50人では1フィールドの上限1024文字を超えるため、参加者は複数フィールドへ分ける。
 */
export function buildRecruitmentEmbed(
  recruitment: RecruitmentRecord,
  participants: string[],
): EmbedBuilder {
  const label = statusLabel(recruitment, participants);
  const color =
    label === '募集中'
      ? EMBED_COLORS.success
      : label === '満員'
        ? EMBED_COLORS.warning
        : EMBED_COLORS.muted;
  const remaining = Math.max(0, recruitment.capacity - participants.length);
  const embed = new EmbedBuilder()
    .setTitle(
      truncateWithEllipsis(`【${label}】${recruitment.title || '募集'}`, 256),
    )
    .setDescription(
      truncateWithEllipsis(recruitment.body || '（募集内容なし）', 4096),
    )
    .setColor(color)
    .addFields(
      {name: '募集者', value: `<@${recruitment.creatorId}>`, inline: true},
      {
        name: '参加枠',
        value:
          `${participants.length} / ${recruitment.capacity} 人` +
          (label === '募集中' ? `（あと${remaining}人）` : ''),
        inline: true,
      },
    );
  if (recruitment.schedule !== '') {
    embed.addFields({
      name: '日時',
      value: truncateWithEllipsis(recruitment.schedule, 1024),
      inline: true,
    });
  }
  if (participants.length === 0) {
    embed.addFields({
      name: '参加者（0人）',
      value: 'まだいません。参加ボタンからどうぞ。',
    });
  } else {
    const lines = participants.map(
      (userId, index) => `${index + 1}. <@${userId}>`,
    );
    const chunks: string[] = [];
    let chunk = '';
    for (const line of lines) {
      const next = chunk === '' ? line : `${chunk}\n${line}`;
      if (Array.from(next).length > 1024 && chunk !== '') {
        chunks.push(chunk);
        chunk = line;
      } else {
        chunk = next;
      }
    }
    if (chunk !== '') chunks.push(chunk);
    chunks.forEach((value, index) => {
      embed.addFields({
        name:
          index === 0 ? `参加者（${participants.length}人）` : '参加者（続き）',
        value,
      });
    });
  }
  if (recruitment.note !== '') {
    embed.addFields({
      name: '備考',
      value: truncateWithEllipsis(recruitment.note, 1024),
    });
  }
  embed.setFooter({
    text:
      label === '締切'
        ? 'この募集は締め切られています。'
        : '参加・辞退は下のボタンから。締切と再開は募集者本人（または夜衛以上の役職・サーバー管理権限の保持者）ができます。',
  });
  return embed;
}

/**
 * 📨 募集メッセージのボタン行
 * 参加・辞退・締切（再開）の3ボタンで、満員・締切時は参加ボタンを押せなくする。
 * 締切中は辞退も止め、募集者向けボタンだけを再開として残す。
 */
export function buildRecruitmentButtons(
  recruitment: RecruitmentRecord,
  participants: string[],
): ActionRowBuilder<ButtonBuilder> {
  const closed = recruitment.status === 'closed';
  const full = participants.length >= recruitment.capacity;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`recruit:join:${recruitment.id}`)
      .setLabel(full && !closed ? '満員です' : '参加する')
      .setStyle(ButtonStyle.Success)
      .setDisabled(closed || full),
    new ButtonBuilder()
      .setCustomId(`recruit:leave:${recruitment.id}`)
      .setLabel('辞退する')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(closed),
    new ButtonBuilder()
      .setCustomId(`recruit:toggle:${recruitment.id}`)
      .setLabel(closed ? '再開する' : '締め切る')
      .setStyle(closed ? ButtonStyle.Primary : ButtonStyle.Danger),
  );
}

function recruitmentPayload(
  recruitment: RecruitmentRecord,
  participants: string[],
) {
  return {
    embeds: [buildRecruitmentEmbed(recruitment, participants)],
    components: [buildRecruitmentButtons(recruitment, participants)],
    allowedMentions: NO_MENTIONS,
  };
}

/**
 * 🤖 /recruit コマンドの受付
 * recruit 以外は引き受けず false を返し、recruit のときだけテンプレート入力フォームを開く。
 */
export async function handleRecruitCommand(
  _deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  if (interaction.commandName !== 'recruit') return false;
  await interaction.showModal(buildRecruitModal());
  return true;
}

/**
 * 📨 募集フォーム送信の処理
 * 入力を検証して募集を保存し、その場へ募集メッセージを投稿してメッセージIDを書き戻す。
 * 人数が不正な場合はエラー文だけを本人へ返し、投稿に失敗した募集は保存ごと取り消す。
 */
export async function handleRecruitModal(
  deps: GuildDeps,
  interaction: ModalSubmitInteraction,
): Promise<boolean> {
  if (interaction.customId !== RECRUIT_MODAL_ID) return false;
  if (!interaction.inGuild() || !interaction.guildId) {
    await interaction.reply({
      content: 'この募集はサーバー内でのみ作成できます。',
      flags: MessageFlags.Ephemeral,
      allowedMentions: NO_MENTIONS,
    });
    return true;
  }
  const title = interaction.fields.getTextInputValue('title').trim();
  const schedule = interaction.fields.getTextInputValue('schedule').trim();
  const body = interaction.fields.getTextInputValue('body').trim();
  const note = interaction.fields.getTextInputValue('note').trim();
  const capacity = parseRecruitCapacity(
    interaction.fields.getTextInputValue('capacity'),
  );
  if (title === '' || body === '' || capacity === null) {
    await interaction.reply({
      content:
        capacity === null
          ? `募集人数は1〜${RECRUIT_CAPACITY_MAX}の数字で指定してください。もう一度 /recruit から入力し直してください。`
          : 'タイトルと募集内容は必須です。もう一度 /recruit から入力し直してください。',
      flags: MessageFlags.Ephemeral,
      allowedMentions: NO_MENTIONS,
    });
    return true;
  }
  const recruitment = deps.store.createRecruitment({
    guildId: interaction.guildId,
    creatorId: interaction.user.id,
    title,
    schedule,
    body,
    note,
    capacity,
  });
  try {
    await interaction.reply(recruitmentPayload(recruitment, []));
    const message = await interaction.fetchReply();
    deps.store.setRecruitmentMessage(
      recruitment.id,
      message.channelId,
      message.id,
    );
  } catch (error) {
    deps.store.deleteRecruitment(recruitment.id);
    throw error;
  }
  logger.info('recruitment_created', {
    guild_id: interaction.guildId,
    channel_id: interaction.channelId,
    user_id: interaction.user.id,
    recruitment_id: recruitment.id,
    capacity,
  });
  return true;
}

async function replyButtonEphemeral(
  interaction: ButtonInteraction,
  content: string,
): Promise<void> {
  await interaction.reply({
    content,
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  });
}

async function updateAndNotify(
  interaction: ButtonInteraction,
  recruitment: RecruitmentRecord,
  participants: string[],
  content: string,
): Promise<void> {
  await interaction.update(recruitmentPayload(recruitment, participants));
  await interaction.followUp({
    content,
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  });
}

/**
 * 🔧 募集ボタンの処理
 * recruit: で始まるボタンだけを引き受け、参加・辞退・締切/再開をDBの結果で判定する。
 * 定員超過・締切済み・参加済みはエラー文を本人だけへ返し、成立時は募集メッセージを更新する。
 * 締切と再開は募集者本人か夜衛以上の役職保持者だけに許す。
 */
export async function handleRecruitButton(
  deps: GuildDeps,
  interaction: ButtonInteraction,
): Promise<boolean> {
  if (!interaction.customId.startsWith('recruit:')) return false;
  const [, action, id] = interaction.customId.split(':');
  if (id === undefined || id === '') return false;
  const userId = interaction.user.id;

  if (action === 'join') {
    const result = deps.store.joinRecruitment(id, userId);
    if (result.outcome !== 'joined' || result.recruitment === null) {
      const message =
        result.outcome === 'full'
          ? `定員に達しているため参加できません（${result.participants.length} / ${result.recruitment?.capacity ?? 0} 人）。空きが出たらまた押してください。`
          : result.outcome === 'already'
            ? '既にこの募集に参加しています。'
            : result.outcome === 'closed'
              ? 'この募集は締め切られています。'
              : 'この募集は見つかりませんでした。';
      if (result.recruitment === null) {
        await replyButtonEphemeral(interaction, message);
        return true;
      }
      await updateAndNotify(
        interaction,
        result.recruitment,
        result.participants,
        message,
      );
      return true;
    }
    await updateAndNotify(
      interaction,
      result.recruitment,
      result.participants,
      `参加しました（${result.participants.length} / ${result.recruitment.capacity} 人）。`,
    );
    return true;
  }

  if (action === 'leave') {
    const result = deps.store.leaveRecruitment(id, userId);
    if (result.outcome !== 'left' || result.recruitment === null) {
      await replyButtonEphemeral(
        interaction,
        result.outcome === 'not_joined'
          ? 'この募集には参加していません。'
          : 'この募集は見つかりませんでした。',
      );
      return true;
    }
    await updateAndNotify(
      interaction,
      result.recruitment,
      result.participants,
      '辞退しました。',
    );
    return true;
  }

  if (action === 'toggle') {
    const recruitment = deps.store.getRecruitment(id);
    if (recruitment === null) {
      await replyButtonEphemeral(
        interaction,
        'この募集は見つかりませんでした。',
      );
      return true;
    }
    const isCreator = recruitment.creatorId === userId;
    const isAdmin = canUseStaffOperation(
      deps.settings,
      interaction.guildId ?? '',
      interaction,
      1,
    );
    if (!isCreator && !isAdmin) {
      await replyButtonEphemeral(
        interaction,
        '締切と再開は募集者本人（または夜衛以上の役職・サーバー管理権限の保持者）だけができます。',
      );
      return true;
    }
    const next = recruitment.status === 'closed' ? 'open' : 'closed';
    const result = deps.store.setRecruitmentStatus(id, next);
    if (result === null) {
      await replyButtonEphemeral(
        interaction,
        'この募集は見つかりませんでした。',
      );
      return true;
    }
    await updateAndNotify(
      interaction,
      result.recruitment,
      result.participants,
      next === 'closed'
        ? '募集を締め切りました。参加者はこのまま残ります。'
        : '募集を再開しました。',
    );
    return true;
  }

  return false;
}
