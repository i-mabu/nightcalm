import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  MessageFlags,
  type ChatInputCommandInteraction,
} from 'discord.js';

const NO_MENTIONS = {parse: []} as const;

/**
 * ------------------
 * 本人だけに見える即時応答
 * ------------------
 * メンションを展開せず、実行者本人だけに見える応答を送る。
 * 既に応答済みの interaction には使えないため、その場合は replyOrEditEphemeral を使う。
 */
export async function replyEphemeral(
  interaction: ChatInputCommandInteraction,
  content: string,
): Promise<void> {
  await interaction.reply({
    content,
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
  });
}

/**
 * ------------------
 * 本人だけに見える応答の送出・編集
 * ------------------
 * defer 済み・応答済みなら既存応答を編集し、未応答なら本人だけに見える応答を新規に送る。
 * どちらもメンションは展開しない。
 */
export async function replyOrEditEphemeral(
  interaction: ChatInputCommandInteraction,
  content: string,
): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({content, allowedMentions: NO_MENTIONS});
  } else {
    await interaction.reply({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: NO_MENTIONS,
    });
  }
}

/**
 * ------------------
 * 確認ボタンの提示と結果取得
 * ------------------
 * 危険操作向けの確定ボタンとキャンセルボタンを本人だけに見える応答で出し、
 * 実行者本人の押下を30秒まで待つ。キャンセル・時間切れ・取得失敗はいずれも false とし、
 * 確定ボタンが押された場合だけ true を返す。
 */
export async function confirmEphemeral(
  interaction: ChatInputCommandInteraction,
  content: string,
  confirmLabel = '実行する',
): Promise<boolean> {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('confirm:yes')
      .setLabel(confirmLabel)
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('confirm:no')
      .setLabel('キャンセル')
      .setStyle(ButtonStyle.Secondary),
  );
  const response = await interaction.reply({
    content,
    components: [row],
    flags: MessageFlags.Ephemeral,
    allowedMentions: NO_MENTIONS,
    withResponse: true,
  });
  try {
    const message =
      response?.resource?.message ?? (await interaction.fetchReply());
    const pressed = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      filter: button => button.user.id === interaction.user.id,
      time: 30_000,
    });
    await pressed.deferUpdate();
    return pressed.customId === 'confirm:yes';
  } catch {
    // ------------------
    // 確認待ちの打ち切り
    // ------------------
    // 時間切れも応答取得の失敗も、確定されなかったものとして false に寄せる。
    return false;
  }
}
