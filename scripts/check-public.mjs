// 🔐 公開リポジトリに置けない情報（秘密情報らしき文字列、実IDらしき数値、旧名称など）が
// 公開対象ファイルに混入していないかを検査する。--history 指定時は git 履歴も走査する。
// 対象は git 管理下＋未追跡の全ファイル（実行時生成物を除く）で、拡張子では絞らない。
// 一致した値そのものは出力しない。秘密情報をCIログへ再掲しないため、場所と種別だけを出す。
import {execFileSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// 📁 git が使えない場合の代替走査で飛ばすのはルート直下の生成物・依存・実データだけ
// 深い階層の同名ディレクトリは公開対象になり得るため飛ばさない。
const ROOT_SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'data']);
const MAX_SCAN_BYTES = 8 * 1024 * 1024;

// 📌 旧名称の記載を許すファイル（移行・互換の説明と、それを検証するテストだけ）
const LEGACY_NAME_ALLOWED = new Set([
  'README.md',
  'README.ja.md',
  'DESIGN.md',
  'docs/history.md',
  // 💡 旧名称そのものを書くと自己検出するため、文字列を割って組み立てる
  'docs/migration-from-p122' + '8.md',
  'docs/production-migration-plan.md',
  'tests/config.test.ts',
  'tests/access-model.test.ts',
]);

const SNOWFLAKE_ALLOWED = [
  /^10{15}\d{2}$/,
  /^1234567890\d{8}$/,
  /^20{15}\d{2}$/,
];

const problems = [];

// 📌 1行の走査
// ids が false のファイル（package-lock.json）では、ハッシュや版数と紛れる
// ID・IP の検査だけを外し、秘密情報らしき文字列の検査はそのまま行う。
function scanLine(line, at, rel, ids = true) {
  if (/discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,}/.test(line)) {
    problems.push(`${at}: Discord webhook URL with token`);
  }
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(line)) {
    problems.push(`${at}: private key material`);
  }
  if (
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|github_pat_[A-Za-z0-9_]{20,}/.test(
      line,
    )
  ) {
    problems.push(`${at}: GitHub token`);
  }
  if (/\bAKIA[0-9A-Z]{16}\b/.test(line)) {
    problems.push(`${at}: AWS access key ID shape`);
  }
  if (/\b[\w-]{24,}\.[\w-]{6}\.[\w-]{27,}\b/.test(line)) {
    problems.push(`${at}: Discord bot token shape`);
  }
  // 💡 検査対象の文字列そのものをこのファイルに書くと自己検出するため、文字クラスで割る
  if (/tail[s]cale|cono[h]a|\.ts\.net\b/i.test(line)) {
    problems.push(`${at}: personal infrastructure name`);
  }
  if (ids) {
    for (const match of line.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
      if (!match[0].startsWith('127.') && match[0] !== '0.0.0.0') {
        problems.push(`${at}: non-loopback IPv4 address`);
      }
    }
    for (const match of line.matchAll(/\b\d{17,20}\b/g)) {
      if (!SNOWFLAKE_ALLOWED.some(pattern => pattern.test(match[0]))) {
        problems.push(`${at}: snowflake-like ID (parameterize or allowlist)`);
      }
    }
  }
  if (rel !== null && /p122[8]/i.test(line) && !LEGACY_NAME_ALLOWED.has(rel)) {
    if (!/P122[8]_[A-Z_]+/.test(line)) {
      problems.push(`${at}: legacy name outside migration/compat docs`);
    }
  }
}

// 📁 未追跡ファイルのうち走査から外すもの
// ルート直下の生成物・依存・実データと、実設定ファイル・実行時生成物だけを外す。
// 深い階層の data/・dist/ や任意拡張子のファイルは、.gitignore 対象でも走査する
// （名前による一律除外が検査漏れになるため）。
function isRuntimeArtifact(rel) {
  const [first] = rel.split('/');
  if (ROOT_SKIP_DIRS.has(first)) return true;
  if (/^\.env(\..+)?$/.test(rel) && rel !== '.env.example') return true;
  return /\.(log|sqlite3|sqlite3-wal|sqlite3-shm)$/.test(rel);
}

// 📁 公開対象ファイルの列挙
// git 管理下のファイルは .gitignore 対象でも（強制追加されていれば）必ず含める。
// 未追跡ファイルは実行時生成物を除いて含める。
function listTargetFiles() {
  try {
    const gitFiles = args =>
      execFileSync('git', ['ls-files', '-z', ...args], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
        .split('\0')
        .filter(name => name !== '');
    const tracked = gitFiles(['--cached']);
    const untracked = gitFiles(['--others']).filter(
      rel => !isRuntimeArtifact(rel),
    );
    const files = [...new Set([...tracked, ...untracked])];
    if (files.length > 0) return files;
  } catch {
    // 💡 git が無い・リポジトリでない場合は下の代替走査へ進む
  }
  const found = [];
  const walk = (dir, relDir) => {
    for (const entry of readdirSync(dir)) {
      if (relDir === '' && ROOT_SKIP_DIRS.has(entry)) continue;
      const path = join(dir, entry);
      const rel = relDir === '' ? entry : `${relDir}/${entry}`;
      if (statSync(path).isDirectory()) walk(path, rel);
      else found.push(rel);
    }
  };
  walk(root, '');
  return found;
}

for (const rel of listTargetFiles()) {
  const path = join(root, rel);
  if (!existsSync(path) || !statSync(path).isFile()) continue;
  const buffer = readFileSync(path);
  if (buffer.length > MAX_SCAN_BYTES) {
    problems.push(`${rel}: file too large to scan (review manually)`);
    continue;
  }
  if (buffer.subarray(0, 8192).includes(0)) {
    problems.push(`${rel}: binary file not scanned (review manually)`);
    continue;
  }
  const ids = rel !== 'package-lock.json';
  buffer
    .toString('utf8')
    .split('\n')
    .forEach((line, index) => scanLine(line, `${rel}:${index + 1}`, rel, ids));
}

if (process.argv.includes('--history')) {
  const patch = execFileSync('git', ['log', '--all', '-p', '-U0'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  let commit = '?';
  let file = '';
  for (const line of patch.split('\n')) {
    if (line.startsWith('commit ')) commit = line.slice(7, 14);
    if (line.startsWith('+++ b/')) file = line.slice(6);
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    // 💡 このスクリプトの旧版は検査パターンの定義そのものを含むため、履歴走査では除く
    // 現行版は作業ツリー走査で自己検査される。
    if (file === 'scripts/check-public.mjs') continue;
    scanLine(line, `history@${commit}`, null, file !== 'package-lock.json');
  }
}

if (problems.length > 0) {
  console.error(`Public-readiness problems (${problems.length}):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('Public-readiness scan OK');
