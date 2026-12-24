import type Database from 'better-sqlite3';
import {MIGRATIONS} from './migrations.js';
import {formatUtcTimestamp} from './context.js';

const NON_IDEMPOTENT_VERSIONS: ReadonlySet<number> = new Set([3, 4]);

function tableColumns(db: Database.Database, table: string): Set<string> {
  // 💡 PRAGMA は値を束縛できないため、内部定数のテーブル名だけを埋め込む
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  return new Set(rows.map(row => row.name));
}

function hasMigrationsTable(db: Database.Database): boolean {
  return (
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
      )
      .get() !== undefined
  );
}

// 📌 schema_migrations の形の確認
// 旧形式・手作業で壊れた記録テーブルは、不足列を名指しして明確に止める。
// 黙って作り直すと適用済み判定が狂い、既存データを壊すおそれがあるためである。
function assertMigrationsTableShape(db: Database.Database): void {
  if (!hasMigrationsTable(db)) return;
  const columns = tableColumns(db, 'schema_migrations');
  const missing = ['version', 'applied_at'].filter(
    column => !columns.has(column),
  );
  if (missing.length > 0) {
    throw new Error(
      `schema_migrations テーブルの形式が想定と異なります（不足列: ${missing.join(', ')}）。` +
        'データベースを変更せずに起動を中止しました。バックアップから復元するか、記録テーブルを手作業で直してください',
    );
  }
}

function recordedVersions(db: Database.Database): Set<number> {
  assertMigrationsTableShape(db);
  if (!hasMigrationsTable(db)) return new Set();
  const versions = new Set<number>();
  const rows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{
    version: unknown;
  }>;
  for (const row of rows) {
    if (
      typeof row.version !== 'number' ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1
    ) {
      throw new Error(
        'schema_migrations に不正な version が記録されています。' +
          'データベースを変更せずに起動を中止しました。バックアップから復元するか、記録を手作業で直してください',
      );
    }
    versions.add(row.version);
  }
  return versions;
}

// 📌 将来版データベースの拒否
// このコードが知らない migration が記録済みなら、より新しい版で作られた DB である。
// 古いコードで開くとスキーマ前提が崩れてデータを壊しかねないため、書き込む前に止める。
function assertKnownVersions(
  recorded: ReadonlySet<number>,
  known: ReadonlySet<number>,
): void {
  const unknown = [...recorded]
    .filter(version => !known.has(version))
    .sort((a, b) => a - b);
  if (unknown.length > 0) {
    throw new Error(
      `このデータベースはより新しい版（migration ${unknown.join(', ')}）で作成されています。` +
        '対応する新しいコードで起動するか、バックアップから復元してください。データは変更していません',
    );
  }
}

// 📌 version 3 の適用（旧形式の吸収つき）
// 記録が無いのに列だけ先に存在する旧 DB では、不足列だけを足して記録を補う。
// 両列とも既にあれば移行済みとみなし、戻り値 true で version 4 の寄せ更新も省く
// （既存の pending 行は本物の付与待ちかもしれず、勝手に fulfilled へ変えない）。
function applyVersion3(db: Database.Database): boolean {
  const columns = tableColumns(db, 'user_inventory');
  const hasStatus = columns.has('role_status');
  const hasRoleId = columns.has('role_id');
  if (hasStatus && hasRoleId) return true;
  if (!hasStatus) {
    db.exec(
      "ALTER TABLE user_inventory ADD COLUMN role_status TEXT NOT NULL DEFAULT 'pending' CHECK (role_status IN ('pending', 'fulfilled'))",
    );
  }
  if (!hasRoleId) {
    db.exec(
      "ALTER TABLE user_inventory ADD COLUMN role_id TEXT NOT NULL DEFAULT ''",
    );
  }
  return false;
}

/**
 * 📌 未適用 migration の適用
 * 全件適用済みなら書き込み取引を開かず空配列を返し、他接続のロック中でも起動を妨げない。
 * 未適用分は1つの即時取引でまとめて適用し、途中で失敗したら schema_migrations の記録ごと戻る。
 * 冪等でない version 3・4 は記録済みなら再実行せず、それ以外は IF NOT EXISTS 前提で毎回流して記録を補い、戻り値には今回新たに記録した version だけを含める。
 * 知らない version が記録済みの将来版 DB と、形式の壊れた記録テーブルは、書き込む前に例外で拒否する。
 * version 3 の列だけ先にある旧 DB は不足列を補って移行し、既存行の状態は変えない。
 */
export function runMigrations(
  db: Database.Database,
  appliedAt: Date,
): number[] {
  const targets = [...MIGRATIONS].sort((a, b) => a.version - b.version);
  const known = new Set(targets.map(migration => migration.version));
  const already = recordedVersions(db);
  assertKnownVersions(already, known);
  if (targets.every(migration => already.has(migration.version))) return [];

  const applied: number[] = [];
  const stamp = formatUtcTimestamp(appliedAt);

  const apply = db.transaction(() => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)',
    );

    const recorded = recordedVersions(db);
    assertKnownVersions(recorded, known);
    let version3Preexisting = false;

    const record = (version: number) => {
      db.prepare(
        'INSERT INTO schema_migrations(version, applied_at) VALUES(?, ?)',
      ).run(version, stamp);
      applied.push(version);
    };

    for (const {version, sql} of targets) {
      if (!NON_IDEMPOTENT_VERSIONS.has(version)) {
        db.exec(sql);
        db.prepare(
          'INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(?, ?)',
        ).run(version, stamp);
        if (!recorded.has(version)) applied.push(version);
      } else if (!recorded.has(version)) {
        if (version === 3) {
          version3Preexisting = applyVersion3(db);
        } else if (version === 4 && version3Preexisting) {
          // 💡 列が先にあった旧 DB では寄せ更新を流さず、記録だけを補う
        } else {
          db.exec(sql);
        }
        record(version);
      }
    }
  });

  apply.immediate();
  return applied;
}

/**
 * 📌 適用済み migration の一覧
 * schema_migrations が無い DB では空配列を返し、あれば version 昇順に適用時刻付きで返す。
 * 記録テーブルの形式が想定と異なる場合は例外にする。
 */
export function listAppliedMigrations(
  db: Database.Database,
): Array<{version: number; applied_at: string}> {
  assertMigrationsTableShape(db);
  if (!hasMigrationsTable(db)) return [];
  return db
    .prepare(
      'SELECT version, applied_at FROM schema_migrations ORDER BY version',
    )
    .all() as Array<{
    version: number;
    applied_at: string;
  }>;
}
