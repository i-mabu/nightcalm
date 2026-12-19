import {createHash} from 'node:crypto';
import type {DictionaryEntry} from '../../platform/database/index.js';

/**
 * ------------------
 * 辞書エントリの取得元
 * ------------------
 * スコープ名とスコープIDで登録一覧を引く最小の口。resolveDictionary が
 * global・guild・user の順に呼び、Store 全体への依存を持ち込まない。
 */
export interface DictionarySource {
  listDictionaryEntries(scope: string, scopeId: string): DictionaryEntry[];
}

/**
 * ------------------
 * 解決済み辞書とその版
 * ------------------
 * entries は優先順位を適用済みの一覧、revision は内容から作るハッシュで、
 * 音声キャッシュのキーに混ぜて辞書変更前の音声を再利用させないためにある。
 */
export interface ResolvedDictionary {
  entries: DictionaryEntry[];

  revision: string;
}

/**
 * ------------------
 * 辞書スコープの優先順位付け
 * ------------------
 * 後ろのスコープほど優先し、同じ単語は上書きする。空の単語は捨て、
 * 結果は単語の長い順、同長なら辞書順に並べて最長一致の下地にする。
 */
export function mergeDictionaryEntries(
  scopedEntries: ReadonlyArray<readonly DictionaryEntry[]>,
): DictionaryEntry[] {
  const byWord = new Map<string, DictionaryEntry>();
  for (const entries of scopedEntries) {
    for (const entry of entries) {
      if (entry.word) byWord.set(entry.word, entry);
    }
  }
  return [...byWord.values()].sort(
    (a, b) => b.word.length - a.word.length || a.word.localeCompare(b.word),
  );
}

/**
 * ------------------
 * 辞書内容の版ハッシュ
 * ------------------
 * 単語と読みの組を並び順込みで JSON 化し、SHA-256 の16進文字列にする。
 * 登録が1件でも変われば版が変わり、古い読みのキャッシュ音声と衝突しない。
 */
export function dictionaryRevision(
  entries: readonly DictionaryEntry[],
): string {
  const body = JSON.stringify(
    entries.map(entry => ({word: entry.word, reading: entry.reading})),
  );
  return createHash('sha256').update(body).digest('hex');
}

/**
 * ------------------
 * 3スコープ辞書の解決
 * ------------------
 * global、サーバー、本人の順に重ね、本人が登録した読みを最優先にする。
 * userId が無い場合はサーバー用までで止め、個人辞書は引かない。
 */
export function resolveDictionary(
  source: DictionarySource,
  guildId: string,
  userId?: string,
): ResolvedDictionary {
  const entries = mergeDictionaryEntries([
    source.listDictionaryEntries('global', 'global'),
    source.listDictionaryEntries('guild', guildId),
    ...(userId ? [source.listDictionaryEntries('user', userId)] : []),
  ]);
  return {entries, revision: dictionaryRevision(entries)};
}

/**
 * ------------------
 * 辞書置換の最長一致
 * ------------------
 * 本文を左から走査し、各位置で最も長い単語を読みに置き換える。置き換えた読みは
 * 再走査しないため、読みの中に別の単語が含まれても二重に置換されない。
 */
export function applyDictionary(
  text: string,
  entries: readonly DictionaryEntry[],
): string {
  if (!text || entries.length === 0) return text;
  const byFirstChar = new Map<string, DictionaryEntry[]>();
  for (const entry of entries) {
    if (!entry.word) continue;
    const first = entry.word[0]!;
    const bucket = byFirstChar.get(first);
    if (bucket) bucket.push(entry);
    else byFirstChar.set(first, [entry]);
  }
  if (byFirstChar.size === 0) return text;
  for (const bucket of byFirstChar.values()) {
    bucket.sort((a, b) => b.word.length - a.word.length);
  }
  let result = '';
  let index = 0;
  while (index < text.length) {
    const candidates = byFirstChar.get(text[index]!);
    let matched: DictionaryEntry | null = null;
    if (candidates) {
      for (const candidate of candidates) {
        if (text.startsWith(candidate.word, index)) {
          matched = candidate;
          break;
        }
      }
    }
    if (matched) {
      result += matched.reading;
      index += matched.word.length;
    } else {
      result += text[index];
      index += 1;
    }
  }
  return result;
}
