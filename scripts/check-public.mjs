// ------------------------------------------------------------
// 公開リポジトリに置けない情報（秘密情報らしき文字列、実IDらしき数値、旧名称など）が
// 作業ツリーに混入していないかを検査する。--history 指定時は git 履歴も走査する。
// 一致した行そのものは出力しない。秘密情報をCIログへ再掲しないためである。
// ------------------------------------------------------------
import {execFileSync} from 'node:child_process';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'data']);
const TEXT_EXT =
  /\.(ts|js|mjs|json|md|yml|yaml|sh|bat|sql|example|service|txt)$/;

const LEGACY_NAME_ALLOWED = new Set([
  'README.md',
  'DESIGN.md',
  'docs/history.md',
  'docs/migration-from-p1228.md',
  'docs/production-migration-plan.md',
  'src/platform/config.ts',
  'tests/config.test.ts',
  'tests/access-model.test.ts',
  '.env.example',
  'scripts/check-public.mjs',
]);

const SNOWFLAKE_ALLOWED = [
  /^10{15}\d{2}$/,
  /^1234567890\d{8}$/,
  /^20{15}\d{2}$/,
];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (TEXT_EXT.test(entry) || entry === '.env.example') yield path;
  }
}

const problems = [];

function scanLine(line, at, rel) {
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
  if (/\b[\w-]{24,}\.[\w-]{6}\.[\w-]{27,}\b/.test(line)) {
    problems.push(`${at}: Discord bot token shape`);
  }
  if (/tailscale|conoha|\.ts\.net\b/i.test(line)) {
    problems.push(`${at}: personal infrastructure name`);
  }
  for (const match of line.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
    if (!match[0].startsWith('127.') && match[0] !== '0.0.0.0') {
      problems.push(`${at}: non-loopback IPv4 ${match[0]}`);
    }
  }
  for (const match of line.matchAll(/\b\d{17,20}\b/g)) {
    if (!SNOWFLAKE_ALLOWED.some(pattern => pattern.test(match[0]))) {
      problems.push(
        `${at}: snowflake-like ID ${match[0]} (parameterize or allowlist)`,
      );
    }
  }
  if (rel !== null && /p1228/i.test(line) && !LEGACY_NAME_ALLOWED.has(rel)) {
    if (!/P1228_[A-Z_]+/.test(line)) {
      problems.push(`${at}: legacy name "p1228" outside migration/compat docs`);
    }
  }
}

for (const file of walk(root)) {
  const rel = relative(root, file).split(sep).join('/');
  if (rel === 'package-lock.json') continue;

  if (rel === 'scripts/check-public.mjs') continue;
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => scanLine(line, `${rel}:${index + 1}`, rel));
}

if (process.argv.includes('--history')) {
  const patch = execFileSync(
    'git',
    ['log', '--all', '-p', '-U0', '--', '.', ':!package-lock.json'],
    {cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024},
  );
  let commit = '?';
  let file = '';
  for (const line of patch.split('\n')) {
    if (line.startsWith('commit ')) commit = line.slice(7, 14);
    if (line.startsWith('+++ b/')) file = line.slice(6);
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (file === 'scripts/check-public.mjs') continue;
    scanLine(line, `history@${commit}`, null);
  }
}

if (problems.length > 0) {
  console.error(`Public-readiness problems (${problems.length}):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('Public-readiness scan OK');
