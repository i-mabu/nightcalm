import type {DbContext} from './context.js';
import {clampLimit, writeTransaction} from './shared.js';
import type {
  AuditLogRow,
  DictionaryEntryRow,
  DictionaryRow,
  ReadAloudSettingsRow,
} from './rows.js';

/**
 * ------------------
 * 読み上げ設定の適用範囲
 * ------------------
 * global は全体、guild はサーバー単位、user はメンバー単位を表す。
 * global の scopeId は文字列 global 固定で、他の範囲では対象 ID が要る。
 */
export type Scope = 'global' | 'guild' | 'user';

/**
 * ------------------
 * 適用範囲の妥当性判定
 * ------------------
 * global かつ scopeId が global、または guild / user かつ scopeId が空白でない場合だけ true になる。
 */
export function validScope(scope: string, scopeId: string): boolean {
  return (
    (scope === 'global' && scopeId === 'global') ||
    ((scope === 'guild' || scope === 'user') && scopeId.trim() !== '')
  );
}

function normalizeScope(
  scope: string,
  scopeId: string,
): {scope: string; scopeId: string} {
  return {
    scope: scope === '' ? 'global' : scope,
    scopeId: scopeId === '' ? 'global' : scopeId,
  };
}

/**
 * ------------------
 * 読み上げ設定の既定 JSON
 * ------------------
 * 未保存の範囲へ返す既定値で、無効・話速1.0・音量1.0・話者ID 1を表す。
 * revision 0 と組み合わせて「まだ保存されていない」状態を示す。
 */
export const DEFAULT_READ_ALOUD_SETTINGS =
  '{"enabled":false,"speed":1.0,"volume":1.0,"speaker_id":1}';

/**
 * ------------------
 * 読み上げ設定の参照
 * ------------------
 * 保存済み JSON と revision を返し、未保存の範囲は既定 JSON と revision 0 になる。
 * 適用範囲が不正なら例外にする。
 */
export function getReadAloudSettings(
  ctx: DbContext,
  scope: string,
  scopeId: string,
): {settingsJson: string; revision: number} {
  if (!validScope(scope, scopeId)) throw new Error('設定の対象が不正です');
  const row = ctx
    .prepare(
      'SELECT settings_json, revision FROM read_aloud_settings WHERE scope = ? AND scope_id = ?',
    )
    .get(scope, scopeId) as
    Pick<ReadAloudSettingsRow, 'settings_json' | 'revision'> | undefined;
  if (row === undefined)
    return {settingsJson: DEFAULT_READ_ALOUD_SETTINGS, revision: 0};
  return {settingsJson: row.settings_json, revision: row.revision};
}

/**
 * ------------------
 * 読み上げ設定行の参照
 * ------------------
 * read_aloud_settings の生の行を返し、未保存なら null になる。
 * getReadAloudSettings と違い、適用範囲の検証や既定値の補完はしない。
 */
export function getReadAloudSettingsRow(
  ctx: DbContext,
  scope: string,
  scopeId: string,
): ReadAloudSettingsRow | null {
  return (
    (ctx
      .prepare(
        'SELECT * FROM read_aloud_settings WHERE scope = ? AND scope_id = ?',
      )
      .get(scope, scopeId) as ReadAloudSettingsRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 読み上げ設定の保存
 * ------------------
 * enabled・speed・volume・speaker_id の型と範囲を検証してから、即時取引で upsert と監査記録をまとめて行う。
 * 話速と音量は0.5〜2.0と0.0〜2.0、話者IDは0〜100000の整数に限る。
 * 戻り値は保存後の revision で、初回は1、以降は1ずつ増える。
 */
export function putReadAloudSettings(
  ctx: DbContext,
  scope: string,
  scopeId: string,
  settingsJson: string,
  actor: string,
): number {
  if (!validScope(scope, scopeId)) throw new Error('設定の対象が不正です');
  let parsed: {
    enabled?: unknown;
    speed?: unknown;
    volume?: unknown;
    speaker_id?: unknown;
  };
  try {
    const raw: unknown = JSON.parse(settingsJson);

    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('読み上げ設定の形式が不正です');
    }
    parsed = raw as typeof parsed;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('読み上げ設定'))
      throw error;
    throw new Error('読み上げ設定の形式が不正です');
  }
  if (
    typeof parsed.enabled !== 'boolean' ||
    typeof parsed.speed !== 'number' ||
    typeof parsed.volume !== 'number' ||
    typeof parsed.speaker_id !== 'number'
  ) {
    throw new Error('読み上げ設定に必要な項目が不足しています');
  }
  if (
    !Number.isFinite(parsed.speed) ||
    parsed.speed < 0.5 ||
    parsed.speed > 2.0
  ) {
    throw new Error('話速は0.5〜2.0で指定してください');
  }
  if (
    !Number.isFinite(parsed.volume) ||
    parsed.volume < 0.0 ||
    parsed.volume > 2.0
  ) {
    throw new Error('音量は0.0〜2.0で指定してください');
  }
  if (
    !Number.isInteger(parsed.speaker_id) ||
    parsed.speaker_id < 0 ||
    parsed.speaker_id > 100000
  ) {
    throw new Error('話者IDが不正です');
  }
  return writeTransaction(ctx, (): number => {
    const row = ctx
      .prepare(
        `INSERT INTO read_aloud_settings(scope, scope_id, settings_json, revision, updated_at) VALUES(?, ?, ?, 1, ?)
         ON CONFLICT(scope, scope_id) DO UPDATE SET settings_json = excluded.settings_json,
           revision = read_aloud_settings.revision + 1, updated_at = excluded.updated_at
         RETURNING revision`,
      )
      .get(scope, scopeId, settingsJson, ctx.now()) as {revision: number};
    const revision = row.revision;
    appendAuditLog(ctx, {
      actor,
      action: 'read_aloud_settings.update',
      target: `${scope}:${scopeId}`,
      detailsJson: `{"revision":${revision}}`,
    });
    return revision;
  });
}

/**
 * ------------------
 * 読み上げ設定の削除
 * ------------------
 * 即時取引の中で行を消し、実際に消えた場合だけ監査記録を残して true を返す。
 * 未保存の範囲は false で、次回参照は既定 JSON へ戻る。
 */
export function deleteReadAloudSettings(
  ctx: DbContext,
  scope: string,
  scopeId: string,
  actor: string,
): boolean {
  if (!validScope(scope, scopeId)) throw new Error('設定の対象が不正です');
  return writeTransaction(ctx, (): boolean => {
    const result = ctx
      .prepare(
        'DELETE FROM read_aloud_settings WHERE scope = ? AND scope_id = ?',
      )
      .run(scope, scopeId);
    if (Number(result.changes) === 0) return false;
    appendAuditLog(ctx, {
      actor,
      action: 'read_aloud_settings.delete',
      target: `${scope}:${scopeId}`,
      detailsJson: '{}',
    });
    return true;
  });
}

/**
 * ------------------
 * 辞書の器の参照
 * ------------------
 * 空の scope / scopeId は global へ寄せてから dictionaries を引き、無ければ null を返す。
 */
export function getDictionary(
  ctx: DbContext,
  scope: string,
  scopeId: string,
): DictionaryRow | null {
  const s = normalizeScope(scope, scopeId);
  return (
    (ctx
      .prepare('SELECT * FROM dictionaries WHERE scope = ? AND scope_id = ?')
      .get(s.scope, s.scopeId) as DictionaryRow | undefined) ?? null
  );
}

/**
 * ------------------
 * 辞書の器の一覧
 * ------------------
 * dictionaries の全行を scope、scope_id の順で返す。項目数や中身は含まない。
 */
export function listDictionaries(ctx: DbContext): DictionaryRow[] {
  return ctx
    .prepare('SELECT * FROM dictionaries ORDER BY scope, scope_id')
    .all() as DictionaryRow[];
}

/**
 * ------------------
 * 辞書項目の表示形
 * ------------------
 * entryId と単語・読みだけを持ち、所属範囲や更新時刻は含めない。
 */
export interface DictionaryEntry {
  entryId: string;
  word: string;
  reading: string;
}

/**
 * ------------------
 * 辞書項目の一覧
 * ------------------
 * 対象範囲の項目を word の大文字小文字を区別しない順で、表示形へ写して返す。
 * 空の scope / scopeId は global の辞書を指す。
 */
export function listDictionaryEntries(
  ctx: DbContext,
  scope: string,
  scopeId: string,
): DictionaryEntry[] {
  const s = normalizeScope(scope, scopeId);
  const rows = ctx
    .prepare(
      `SELECT entry_id, word, reading FROM dictionary_entries
       WHERE scope = ? AND scope_id = ? ORDER BY word COLLATE NOCASE`,
    )
    .all(s.scope, s.scopeId) as Array<
    Pick<DictionaryEntryRow, 'entry_id' | 'word' | 'reading'>
  >;
  return rows.map(row => ({
    entryId: row.entry_id,
    word: row.word,
    reading: row.reading,
  }));
}

/**
 * ------------------
 * 辞書項目行の一覧
 * ------------------
 * 対象範囲の項目行を word 昇順で生のまま返し、created_at や dictionary_id も含む。
 */
export function listDictionaryEntryRows(
  ctx: DbContext,
  scope: string,
  scopeId: string,
): DictionaryEntryRow[] {
  const s = normalizeScope(scope, scopeId);
  return ctx
    .prepare(
      'SELECT * FROM dictionary_entries WHERE scope = ? AND scope_id = ? ORDER BY word',
    )
    .all(s.scope, s.scopeId) as DictionaryEntryRow[];
}

/**
 * ------------------
 * 辞書項目の登録・更新
 * ------------------
 * 即時取引の中で辞書の器を用意し、(scope, scope_id, word) 主キーで読みを upsert する。
 * 器の revision を1進め、監査記録も同じ取引で残すため、途中失敗では何も残らない。
 * 単語と読みは空白のみ不可・512文字までで、適用範囲が不正な場合も例外にする。
 */
export function putDictionaryEntry(
  ctx: DbContext,
  args: {
    scope: string;
    scopeId: string;
    word: string;
    reading: string;
    actor: string;
  },
): void {
  const s = normalizeScope(args.scope, args.scopeId);
  if (
    !validScope(s.scope, s.scopeId) ||
    args.word.trim() === '' ||
    args.reading.trim() === '' ||
    args.word.length > 512 ||
    args.reading.length > 512
  ) {
    throw new Error('単語と読みを正しく入力してください');
  }
  writeTransaction(ctx, () => {
    ctx
      .prepare(
        `INSERT OR IGNORE INTO dictionaries(dictionary_id, scope, scope_id, revision, created_at, updated_at)
         VALUES(?, ?, ?, 1, ?, ?)`,
      )
      .run(ctx.randomId('dict_'), s.scope, s.scopeId, ctx.now(), ctx.now());
    const dictionary = getDictionary(ctx, s.scope, s.scopeId);
    if (dictionary === null) throw new Error('辞書の保存に失敗しました');
    ctx
      .prepare(
        `INSERT INTO dictionary_entries(entry_id, dictionary_id, scope, scope_id, word, reading, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope, scope_id, word) DO UPDATE SET reading = excluded.reading,
           updated_at = excluded.updated_at`,
      )
      .run(
        ctx.randomId('entry_'),
        dictionary.dictionary_id,
        s.scope,
        s.scopeId,
        args.word,
        args.reading,
        ctx.now(),
        ctx.now(),
      );
    ctx
      .prepare(
        'UPDATE dictionaries SET revision = revision + 1, updated_at = ? WHERE dictionary_id = ?',
      )
      .run(ctx.now(), dictionary.dictionary_id);
    appendAuditLog(ctx, {
      actor: args.actor,
      action: 'dictionary.upsert',
      target: `${s.scope}:${s.scopeId}:${args.word}`,
      detailsJson: '{"updated":true}',
    });
  });
}

/**
 * ------------------
 * 辞書項目の削除
 * ------------------
 * 即時取引の中で項目を消し、消えた場合だけ器の revision を1進める。
 * 項目が無ければ何もせず、監査記録も残さない。適用範囲が不正なら例外にする。
 */
export function deleteDictionaryEntry(
  ctx: DbContext,
  scope: string,
  scopeId: string,
  word: string,
): void {
  const s = normalizeScope(scope, scopeId);
  if (!validScope(s.scope, s.scopeId)) throw new Error('設定の対象が不正です');
  writeTransaction(ctx, () => {
    const result = ctx
      .prepare(
        'DELETE FROM dictionary_entries WHERE scope = ? AND scope_id = ? AND word = ?',
      )
      .run(s.scope, s.scopeId, word);
    if (result.changes === 0) return;
    ctx
      .prepare(
        'UPDATE dictionaries SET revision = revision + 1, updated_at = ? WHERE scope = ? AND scope_id = ?',
      )
      .run(ctx.now(), s.scope, s.scopeId);
  });
}

/**
 * ------------------
 * 監査記録の追加
 * ------------------
 * audit_logs へ1行入れ、採番された id を返す。target 省略時は空文字列、detailsJson 省略時は空オブジェクトになる。
 * detailsJson が JSON として不正なら例外にし、行は入れない。
 */
export function appendAuditLog(
  ctx: DbContext,
  entry: {actor: string; action: string; target?: string; detailsJson?: string},
): number {
  if (entry.detailsJson !== undefined) {
    try {
      JSON.parse(entry.detailsJson);
    } catch {
      throw new Error('監査ログの詳細形式が不正です');
    }
  }
  const result = ctx
    .prepare(
      'INSERT INTO audit_logs(actor, action, target, details_json, created_at) VALUES(?, ?, ?, ?, ?)',
    )
    .run(
      entry.actor,
      entry.action,
      entry.target ?? '',
      entry.detailsJson ?? '{}',
      ctx.now(),
    );
  return Number(result.lastInsertRowid);
}

/**
 * ------------------
 * 監査記録の一覧
 * ------------------
 * 新しい順に返し、件数は既定100・最大1000へ丸める。
 */
export function listAuditLogs(ctx: DbContext, limit = 100): AuditLogRow[] {
  return ctx
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
    .all(clampLimit(limit, 100, 1000)) as AuditLogRow[];
}
