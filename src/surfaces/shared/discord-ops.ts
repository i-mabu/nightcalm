import {
  ChannelType,
  DiscordAPIError,
  type ActionRowBuilder,
  type ButtonBuilder,
  type Client,
  type EmbedBuilder,
  type ForumChannel,
  type Guild,
  type GuildTextBasedChannel,
  type Message,
  type OverwriteType,
} from 'discord.js';

/**
 * ------------------
 * チャンネル権限上書きの指定形
 * ------------------
 * id は対象ロールまたはメンバーのID、type は 0 がロール・1 がメンバー、allow・
 * deny は権限ビット列を十進文字列で渡す。数値文字列でなければ作成時に例外とする。
 */
export interface OverwriteSpec {
  id: string;

  type: 0 | 1;
  allow: string;
  deny: string;
}

/**
 * ------------------
 * Discord未検出エラーの判定
 * ------------------
 * DiscordAPIError のうち HTTP 404、またはコード10003（不明なチャンネル）・
 * 10008（不明なメッセージ）を未検出として扱う。それ以外のエラーは未検出とみなさず、
 * 呼び出し側で通常の失敗として扱う。
 */
export function isNotFoundError(error: unknown): boolean {
  if (error instanceof DiscordAPIError) {
    return error.status === 404 || error.code === 10003 || error.code === 10008;
  }
  return false;
}

async function fetchGuild(client: Client, guildId: string): Promise<Guild> {
  const guild =
    client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId));
  return guild;
}

async function fetchTextChannel(
  client: Client,
  channelId: string,
): Promise<GuildTextBasedChannel> {
  const channel = await client.channels.fetch(channelId);
  if (channel === null || !channel.isTextBased() || channel.isDMBased()) {
    throw new Error(`channel ${channelId} is not a guild text channel`);
  }
  return channel;
}

function truncateChannelName(name: string): string {
  const trimmed = name.trim();
  const points = [...trimmed];
  return points.length > 100
    ? points.slice(0, 100).join('')
    : trimmed || 'channel';
}

function overwriteBits(value: string): bigint {
  if (!/^\d+$/.test(value))
    throw new Error(`invalid permission overwrite bits: ${value}`);
  return BigInt(value);
}

/**
 * ------------------
 * テキストチャンネルへのメッセージ送信
 * ------------------
 * サーバー内のテキスト系チャンネルへ本文と任意のボタン行を送り、
 * suppressMentions 指定時はメンションを一切展開しない。DMやテキスト系でないチャンネル、
 * 取得できないチャンネルでは例外を投げる。
 */
export async function sendChannelMessage(
  client: Client,
  channelId: string,
  content: string,
  options: {
    components?: ActionRowBuilder<ButtonBuilder>[];
    suppressMentions?: boolean;
  } = {},
): Promise<Message> {
  const channel = await fetchTextChannel(client, channelId);
  return channel.send({
    content,
    ...(options.components ? {components: options.components} : {}),
    ...(options.suppressMentions ? {allowedMentions: {parse: []}} : {}),
  });
}

/**
 * ------------------
 * テキストチャンネルへのEmbed送信
 * ------------------
 * Embed 1件をメンション抑制付きで送る。
 * 送信先の検証と失敗時の例外はメッセージ送信と同じ扱いとする。
 */
export async function sendChannelEmbed(
  client: Client,
  channelId: string,
  embed: EmbedBuilder,
): Promise<Message> {
  const channel = await fetchTextChannel(client, channelId);
  return channel.send({embeds: [embed], allowedMentions: {parse: []}});
}

/**
 * ------------------
 * チャンネル内メッセージの削除
 * ------------------
 * 指定チャンネルのメッセージをIDで削除する。既に消えている場合の未検出エラーは握り潰さず、
 * isNotFoundError で判定できる形で投げる。
 */
export async function deleteChannelMessage(
  client: Client,
  channelId: string,
  messageId: string,
): Promise<void> {
  const channel = await fetchTextChannel(client, channelId);
  await channel.messages.delete(messageId);
}

/**
 * ------------------
 * チャンネル履歴の古い順取得
 * ------------------
 * 最大1000件までを100件ずつ遡って集め、古い順に並べ替えて時刻（ISO文字列）・投稿者名・
 * 本文だけを返す。limit が0以下・数値でない場合は空配列とし、
 * 途中で履歴が尽きたらそこで止める。
 */
export async function listChannelMessages(
  client: Client,
  channelId: string,
  limit: number,
): Promise<Array<{timestamp: string; authorName: string; content: string}>> {
  const channel = await fetchTextChannel(client, channelId);
  const wanted = Math.min(1000, Math.max(0, Math.trunc(limit) || 0));
  const collected: Message[] = [];
  let before: string | undefined;
  while (collected.length < wanted) {
    const page = await channel.messages.fetch({
      limit: Math.min(100, wanted - collected.length),
      ...(before ? {before} : {}),
    });
    if (page.size === 0) break;
    const batch = [...page.values()];
    collected.push(...batch);
    before = batch[batch.length - 1]?.id;
    if (page.size < 100 || !before) break;
  }
  return collected
    .slice(0, wanted)
    .reverse()
    .map(message => ({
      timestamp: message.createdAt.toISOString(),
      authorName: message.author.globalName ?? message.author.username,
      content: message.content ?? '',
    }));
}

/**
 * ------------------
 * メンバーへのロール付与
 * ------------------
 * サーバーとメンバーを取得してからロールを付与する。メンバー不在や権限不足・
 * ロール順序の問題は例外として呼び出し側へ返す。
 */
export async function addGuildRole(
  client: Client,
  guildId: string,
  userId: string,
  roleId: string,
): Promise<void> {
  const guild = await fetchGuild(client, guildId);
  const member = await guild.members.fetch(userId);
  await member.roles.add(roleId);
}

/**
 * ------------------
 * メンバーのボイスチャンネル移動
 * ------------------
 * サーバーとメンバーを取得し、接続先ボイスチャンネルを指定IDへ切り替える。
 * 未接続や移動権限不足では例外を投げる。
 */
export async function moveGuildMember(
  client: Client,
  guildId: string,
  userId: string,
  channelId: string,
): Promise<void> {
  const guild = await fetchGuild(client, guildId);
  const member = await guild.members.fetch(userId);
  await member.voice.setChannel(channelId);
}

/**
 * ------------------
 * サーバーへのチャンネル作成
 * ------------------
 * type 0 はテキスト、2 はボイスとして作り、名前は前後空白を除いて100コードポイントまで、
 * 空なら channel とする。親カテゴリーと権限上書きは指定がある場合だけ付け、
 * 作成したチャンネルIDを返す。
 */
export async function createGuildChannel(
  client: Client,
  guildId: string,
  spec: {
    name: string;
    type: 0 | 2;
    parentId?: string | undefined;
    overwrites?: OverwriteSpec[];
  },
): Promise<{id: string}> {
  const guild = await fetchGuild(client, guildId);
  const created = await guild.channels.create({
    name: truncateChannelName(spec.name),
    type: spec.type === 2 ? ChannelType.GuildVoice : ChannelType.GuildText,
    ...(spec.parentId ? {parent: spec.parentId} : {}),
    ...(spec.overwrites
      ? {
          permissionOverwrites: spec.overwrites.map(overwrite => ({
            id: overwrite.id,
            type: overwrite.type as OverwriteType,
            allow: overwriteBits(overwrite.allow),
            deny: overwriteBits(overwrite.deny),
          })),
        }
      : {}),
  });
  return {id: created.id};
}

/**
 * ------------------
 * サーバーへのカテゴリー作成
 * ------------------
 * 名前の切り詰め規則はチャンネル作成と揃え、カテゴリーとして作ってIDを返す。
 * 既存カテゴリーの再利用はしないため、同名があっても新規に作る。
 */
export async function createGuildCategory(
  client: Client,
  guildId: string,
  name: string,
): Promise<{id: string}> {
  const guild = await fetchGuild(client, guildId);
  const created = await guild.channels.create({
    name: truncateChannelName(name),
    type: ChannelType.GuildCategory,
  });
  return {id: created.id};
}

/**
 * ------------------
 * 同名カテゴリーの検索
 * ------------------
 * サーバーの全チャンネルを取得し、名前が完全一致する最初のカテゴリーのIDを返す。
 * 無ければ null を返し、作成はしない。
 */
export async function findGuildCategoryByName(
  client: Client,
  guildId: string,
  name: string,
): Promise<{id: string} | null> {
  const guild = await fetchGuild(client, guildId);
  for (const channel of guild.channels.cache.values()) {
    if (channel.type === ChannelType.GuildCategory && channel.name === name) {
      return {id: channel.id};
    }
  }
  const channels = await guild.channels.fetch();
  for (const channel of channels.values()) {
    if (
      channel &&
      channel.type === ChannelType.GuildCategory &&
      channel.name === name
    ) {
      return {id: channel.id};
    }
  }
  return null;
}

/**
 * ------------------
 * カテゴリー実在の確認
 * ------------------
 * チャンネルを取得できて種別がカテゴリーの場合だけ true とする。削除済み・取得失敗・
 * 別種別はいずれも false に寄せ、例外は投げない。
 */
export async function isGuildCategoryChannel(
  client: Client,
  channelId: string,
): Promise<boolean> {
  try {
    const channel = await client.channels.fetch(channelId);
    return channel !== null && channel.type === ChannelType.GuildCategory;
  } catch {
    // ------------------
    // カテゴリー取得の失敗
    // ------------------
    // 削除済み・権限不足でも生成先の再解決へ進めるよう、実在しない扱いにする。
    return false;
  }
}

/**
 * ------------------
 * サーバーチャンネルの削除
 * ------------------
 * チャンネルを取得して削除する。取得結果が null の場合は例外とし、
 * 既に消えている場合の扱いは呼び出し側が isNotFoundError で分ける。
 */
export async function deleteGuildChannel(
  client: Client,
  channelId: string,
): Promise<void> {
  const channel = await client.channels.fetch(channelId);
  if (channel === null) throw new Error(`channel ${channelId} not found`);
  await channel.delete();
}

/**
 * ------------------
 * フォーラムスレッドの作成
 * ------------------
 * フォーラムチャンネルにタイトルと初回投稿本文でスレッドを作り、そのIDを返す。
 * フォーラムでないチャンネルでは例外を投げる。
 */
export async function createForumThread(
  client: Client,
  channelId: string,
  name: string,
  content: string,
): Promise<{id: string}> {
  const channel = await client.channels.fetch(channelId);
  if (channel === null || channel.type !== ChannelType.GuildForum) {
    throw new Error(`channel ${channelId} is not a forum channel`);
  }
  const thread = await (channel as ForumChannel).threads.create({
    name,
    message: {content},
  });
  return {id: thread.id};
}
