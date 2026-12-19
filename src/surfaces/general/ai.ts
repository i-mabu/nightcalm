import {MessageFlags, type ChatInputCommandInteraction} from 'discord.js';
import {logger} from '../../platform/logger.js';
import type {GuildDeps} from '../shared/deps.js';
import {errorMessage, truncateToCodePoints} from '../shared/shared.js';

/**
 * ------------------
 * 星燈AIのシステムプロンプト
 * ------------------
 * chatWithAi が全リクエストの先頭に固定で付ける。会話履歴は保持しないため、
 * 人格と回答の長さの指示はこの1文だけに依存する。
 */
export const AI_SYSTEM_PROMPT =
  'あなたはDiscordボット「星燈」のAIアシスタントです。日本語で簡潔に答えてください。';

const AI_TIMEOUT_MS = 120_000;

/**
 * ------------------
 * AI同時実行の競合エラー
 * ------------------
 * モジュール全体で同時に1件しか受け付けないため、実行中に来た質問は待たせず
 * このエラーで即座に断る。handleAiCommand はこれだけを「集中している」案内に振り分ける。
 */
export class AiBusyError extends Error {
  constructor() {
    super('AI request already in flight');
    this.name = 'AiBusyError';
  }
}

/**
 * ------------------
 * chat completions リクエスト本文の組み立て
 * ------------------
 * model は指定せず、接続先サーバーの既定モデルに任せる。応答上限は400トークン、
 * temperature は0.7で固定し、利用者ごとの調整は受け付けない。
 */
export function buildAiRequestBody(prompt: string): Record<string, unknown> {
  return {
    messages: [
      {role: 'system', content: AI_SYSTEM_PROMPT},
      {role: 'user', content: prompt},
    ],
    max_tokens: 400,
    temperature: 0.7,
  };
}

/**
 * ------------------
 * AI応答からの本文抽出
 * ------------------
 * choices の先頭1件の message.content だけを見る。文字列でない場合と空白だけの場合は
 * 例外にし、本文がある場合は前後の空白を落とさずそのまま返す。
 */
export function extractAiContent(payload: unknown): string {
  const choices = (payload as {choices?: unknown} | null | undefined)?.choices;
  const first = Array.isArray(choices)
    ? (choices[0] as {message?: {content?: unknown}} | undefined)
    : undefined;
  const content = first?.message?.content;
  if (typeof content !== 'string' || !content.trim())
    throw new Error('AI returned an empty response');
  return content;
}

let aiInFlight = false;

/**
 * ------------------
 * AI接続先URLの正規化
 * ------------------
 * http / https 以外と解釈できない文字列は例外にする。末尾のスラッシュを落として
 * chatWithAi が /v1/chat/completions を連結できる形にそろえる。
 */
export function normalizeLlamaBaseUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('AI base URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('AI base URL must be http(s)');
  }
  return url.toString().replace(/\/+$/, '');
}

/**
 * ------------------
 * AI実行中フラグの参照
 * ------------------
 * サーバーやメンバーを問わないプロセス全体の状態を返す。実行中の質問が
 * どのサーバーのものかは区別しない。
 */
export function isAiBusy(): boolean {
  return aiInFlight;
}

/**
 * ------------------
 * AIへの質問送信
 * ------------------
 * 空の質問と不正な接続先URLは実行中フラグを立てる前に例外にする。送信は120秒で
 * 打ち切り、成功・失敗にかかわらず finally でフラグを戻して次の質問を受け付ける。
 */
export async function chatWithAi(
  baseUrl: string,
  prompt: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (!prompt || !prompt.trim()) throw new Error('AI prompt is empty');
  const endpoint = `${normalizeLlamaBaseUrl(baseUrl)}/v1/chat/completions`;
  if (aiInFlight) throw new AiBusyError();
  aiInFlight = true;
  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(buildAiRequestBody(prompt)),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
    if (!response.ok)
      throw new Error(`AI chat request failed: HTTP ${response.status}`);
    return extractAiContent(await response.json());
  } finally {
    aiInFlight = false;
  }
}

/**
 * ------------------
 * 星燈 /ai コマンドの応答
 * ------------------
 * ai 以外のコマンド名では何もせず false を返す。回答は本人のみに見える形で返し、
 * 2000コードポイントで切り詰め、メンションは一切解釈させない。競合時とその他の失敗では案内文を分ける。
 */
export async function handleAiCommand(
  deps: GuildDeps,
  interaction: ChatInputCommandInteraction,
): Promise<boolean> {
  if (interaction.commandName !== 'ai') return false;
  const prompt = interaction.options.getString('prompt', true).trim();
  if (!prompt) {
    await interaction.reply({
      content:
        '質問が入力されていません。質問を入力して、もう一度お試しください。',
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }
  await interaction.deferReply({flags: MessageFlags.Ephemeral});
  try {
    const answer = await chatWithAi(deps.llamaBaseUrl, prompt);
    await interaction.editReply({
      content: truncateToCodePoints(answer, 2000),

      allowedMentions: {parse: []},
    });
  } catch (error) {
    if (error instanceof AiBusyError) {
      await interaction.editReply({
        content:
          'AIへ質問できませんでした。現在、AIへの質問が集中しています。少し時間をおいて、もう一度お試しください。',
      });
      return true;
    }
    logger.error('ai_chat_failed', {
      user_id: interaction.user.id,
      error: errorMessage(error),
    });
    await interaction.editReply({
      content:
        'AIの応答を取得できませんでした。通信またはAI側で問題が発生しました。時間をおいて、もう一度お試しください。',
    });
  }
  return true;
}
