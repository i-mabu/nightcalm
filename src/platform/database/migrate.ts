import type Database from 'better-sqlite3';
import {MIGRATIONS} from './migrations.js';
import {formatUtcTimestamp} from './context.js';

const NON_IDEMPOTENT_VERSIONS: ReadonlySet<number> = new Set([3, 4]);

function hasMigrationsTable(db: Database.Database): boolean {
  return (
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
      )
      .get() !== undefined
  );
}

function recordedVersions(db: Database.Database): Set<number> {
  if (!hasMigrationsTable(db)) return new Set();
  return new Set(
    db
      .prepare('SELECT version FROM schema_migrations')
      .all()
      .map(row => (row as {version: number}).version),
  );
}

/**
 * ------------------
 * 未適用 migration の適用
 * ------------------
 * 全件適用済みなら書き込み取引を開かず空配列を返し、他接続のロック中でも起動を妨げない。
 * 未適用分は1つの即時取引でまとめて適用し、途中で失敗したら schema_migrations の記録ごと戻る。
 * 冪等でない version 3・4 は記録済みなら再実行せず、それ以外は IF NOT EXISTS 前提で毎回流して記録を補い、戻り値には今回新たに記録した version だけを含める。
 */
export function runMigrations(
  db: Database.Database,
  appliedAt: Date,
): number[] {
  const targets = [...MIGRATIONS].sort((a, b) => a.version - b.version);
  const already = recordedVersions(db);
  if (targets.every(migration => already.has(migration.version))) return [];

  const applied: number[] = [];
  const stamp = formatUtcTimestamp(appliedAt);

  const apply = db.transaction(() => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)',
    );

    const recorded = recordedVersions(db);

    for (const {version, sql} of targets) {
      if (!NON_IDEMPOTENT_VERSIONS.has(version)) {
        db.exec(sql);
        db.prepare(
          'INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(?, ?)',
        ).run(version, stamp);
        if (!recorded.has(version)) applied.push(version);
      } else if (!recorded.has(version)) {
        db.exec(sql);
        db.prepare(
          'INSERT INTO schema_migrations(version, applied_at) VALUES(?, ?)',
        ).run(version, stamp);
        applied.push(version);
      }
    }
  });

  apply.immediate();
  return applied;
}

/**
 * ------------------
 * 適用済み migration の一覧
 * ------------------
 * schema_migrations が無い DB では空配列を返し、あれば version 昇順に適用時刻付きで返す。
 */
export function listAppliedMigrations(
  db: Database.Database,
): Array<{version: number; applied_at: string}> {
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
