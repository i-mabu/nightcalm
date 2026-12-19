// ------------------------------------------------------------
// gts（ESLint＋Prettier）で代替できない項目だけを検査する。
// 整形・引用符・等価演算子・未使用変数・floating promise 等は gts lint が担い、
// ここでは Prettier 設定値の固定、gts に無い禁止構文（mutable/default export、
// namespace、const enum、any、{} 型、#private、Error 以外の throw、parseInt、
// for-in、public 修飾子、Array<T> 表記、function 式など）と、
// トップレベル export への JSDoc 有無を見る。
// コメント枠形式・日本語コメント、kebab-case のファイル名、env 名・DB カラム名・
// 外部 API 由来の名前は、既存規約を優先する意図的逸脱として検査対象にしない。
// ------------------------------------------------------------
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];

// -------------------
// Prettier 設定の確認
// -------------------
const prettier = JSON.parse(
  readFileSync(join(root, '.prettierrc.json'), 'utf8'),
);
if (prettier.singleQuote !== true) {
  problems.push(
    '.prettierrc.json: singleQuote は true にしてください（単一引用符）',
  );
}
if (prettier.semi !== true) {
  problems.push(
    '.prettierrc.json: semi は true にしてください（セミコロン必須）',
  );
}
if (prettier.printWidth !== 80) {
  problems.push(
    '.prettierrc.json: printWidth は 80 にしてください（gts 既定）',
  );
}
if (prettier.bracketSpacing !== false) {
  problems.push(
    '.prettierrc.json: bracketSpacing は false にしてください（gts 既定）',
  );
}
if (prettier.arrowParens !== 'avoid') {
  problems.push(
    '.prettierrc.json: arrowParens は avoid にしてください（gts 既定）',
  );
}

// ------------------
// 対象ファイルの列挙
// ------------------
function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      yield* walk(path);
    } else if (entry.endsWith('.ts')) {
      yield path;
    }
  }
}

// ------------------------------------------------------------
// 文字列・コメントの除去
// 禁止パターンが文字列やコメント内の文字に反応しないよう、両者を空白へ置換する。
// テンプレートリテラルの補間内も一括で除去するため、補間内の禁止構文は検出できない。
// 誤検出でCIを止めるより、検出漏れを許す側に倒した割り切りである。
// ------------------------------------------------------------
function stripLiterals(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1] ?? '';
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (ch === '/' && next === '*') {
      while (
        i < source.length &&
        !(source[i] === '*' && source[i + 1] === '/')
      ) {
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += '  ';
      i += 2;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ' ';
      i++;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') {
          out += '  ';
          i += 2;
        } else {
          out += source[i] === '\n' ? '\n' : ' ';
          i++;
        }
      }
      out += ' ';
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

// ------------------
// 禁止パターン
// ------------------
// 各要素は [正規表現, 違反時の説明, テストコードにも適用するか] の組。
const RULES = [
  [/\bvar\s/, 'var は使わず const / let を使ってください', true],
  [
    /\bexport\s+(let|var)\b/,
    'mutable export は禁止です（getter 関数を使ってください）',
    true,
  ],
  [
    /\bexport\s+default\b/,
    'default export は禁止です（名前付き export を使ってください）',
    true,
  ],
  [
    /^\s*(export\s+)?namespace\s/,
    'namespace は禁止です（モジュールを使ってください）',
    true,
  ],
  [
    /\brequire\s*\(/,
    'require は禁止です（ES モジュールを使ってください）',
    true,
  ],
  [/@ts-(ignore|expect-error|nocheck)\b/, '@ts-ignore 系は禁止です', true],
  [/\bdebugger\b/, 'debugger 文は禁止です', true],
  [/\beval\s*\(/, 'eval は禁止です', true],
  [
    /\bconst\s+enum\b/,
    'const enum は禁止です（通常の enum を使ってください）',
    true,
  ],
  [/\bwith\s*\(/, 'with は禁止です', true],
  [
    /\bnew\s+(Array|Object|String|Number|Boolean)\s*\(/,
    'Array / Object / ラッパー型のコンストラクタは禁止です',
    true,
  ],
  [
    /[:<,(]\s*any\b|\bas\s+any\b/,
    'any は避け、具体的な型か unknown を使ってください',
    true,
  ],
  [
    /(?:[(,]\s*[A-Za-z_][\w]*\??\s*:\s*\{\s*\}\s*[,)=])|<\s*\{\s*\}>/,
    '{} 型は禁止です（unknown / Record / object を検討してください）',
    true,
  ],
  [
    /^\s*#[A-Za-z_]/,
    '#private フィールドは禁止です（private 修飾子を使ってください）',
    true,
  ],
  [
    /\bthrow\s+['"`\d]/,
    'throw は Error のみです（new Error を使ってください）',
    true,
  ],
  [
    /\bthrow\s+(Error|TypeError|RangeError)\s*\(/,
    'Error は new で生成してください',
    true,
  ],
  [
    /\bparse(Int|Float)\s*\(/,
    'parseInt / parseFloat は禁止です（Number を使ってください）',
    true,
  ],
  [
    /\bfor\s*\(\s*(const|let|var)\s+[^)]*\bin\b/,
    'for-in は禁止です（Object.keys / entries を使ってください）',
    true,
  ],
  [
    /^\s*public\s/,
    'public 修飾子は省略してください（非 readonly のパラメータプロパティを除く）',
    true,
  ],
  [
    /\b(Readonly)?Array<[A-Za-z_][A-Za-z0-9_.]*>/,
    '単純型の配列は T[] / readonly T[] 表記にしてください',
    true,
  ],
  [
    /=\s*(async\s+)?function\s*\(/,
    'function 式は禁止です（アロー関数か関数宣言を使ってください）',
    true,
  ],
  [
    /\bas\s+unknown\s+as\b/,
    '二重アサーションは避けてください（型ガードを検討してください）',
    false,
  ],
];

let exportCount = 0;
let documentedCount = 0;

for (const dir of ['src', 'tests']) {
  for (const file of walk(join(root, dir))) {
    const rel = relative(root, file).split(sep).join('/');
    const isTest = dir === 'tests';
    const source = readFileSync(file, 'utf8');
    const stripped = stripLiterals(source);
    const lines = stripped.split('\n');
    const rawLines = source.split('\n');

    lines.forEach((line, index) => {
      const at = `${rel}:${index + 1}`;
      for (const [pattern, message, appliesToTests] of RULES) {
        if (isTest && !appliesToTests) continue;
        if (pattern.test(line)) problems.push(`${at}: ${message}`);
      }
      // -------------------------------
      // 等価演算子（null 比較のみ例外）
      // -------------------------------
      const withoutNullCompare = line
        .replace(/[=!]=\s*null\b/g, '')
        .replace(/\bnull\s*[=!]=/g, '');
      if (/(?<![=!<>])==(?!=)|(?<![=!<>])!=(?!=)/.test(withoutNullCompare)) {
        problems.push(
          `${at}: 等価は === / !== を使ってください（null 比較を除く）`,
        );
      }
      // ------------------------------------
      // 空の catch（理由コメントがあれば可）
      // ------------------------------------
      if (/\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(line)) {
        const nearby = rawLines
          .slice(Math.max(0, index - 2), index + 2)
          .join('\n');
        if (!nearby.includes('//') && !nearby.includes('/*')) {
          problems.push(`${at}: 空の catch には理由コメントを付けてください`);
        }
      }
    });

    // ------------------------------
    // トップレベル export への JSDoc
    // ------------------------------
    if (!isTest) {
      rawLines.forEach((line, index) => {
        if (
          !/^export\s+(async\s+)?(function|class|const|interface|type|enum|abstract\s+class)\b/.test(
            line,
          )
        ) {
          return;
        }
        exportCount++;
        const before = rawLines.slice(Math.max(0, index - 8), index).join('\n');
        if (before.includes('*/')) {
          documentedCount++;
        } else {
          problems.push(
            `${rel}:${index + 1}: トップレベル export には JSDoc を付けてください`,
          );
        }
      });
    }
  }
}

if (problems.length > 0) {
  console.error(`Style-guide problems (${problems.length}):`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(
  `Style-guide scan OK (documented exports ${documentedCount}/${exportCount})`,
);
