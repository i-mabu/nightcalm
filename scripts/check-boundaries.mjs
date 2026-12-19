// ------------------------------------------------------------
// レイヤー間の import 方向を検査する。許可方向は下の ALLOWED が正で、
// platform は最下層、app は最上層。逆向き import が1件でもあれば終了コード1で落とす。
// src/index.ts は入口シムで、app と platform への import だけを許す。
// 逆に入口シムを import するファイルがあれば違反として数える。
// ------------------------------------------------------------
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcRoot = join(root, 'src');
const entryShim = join(srcRoot, 'index.ts');

const ALLOWED = {
  platform: ['platform'],
  domains: ['domains', 'platform'],
  features: ['features', 'domains', 'platform'],
  surfaces: ['surfaces', 'features', 'domains', 'platform'],
  app: ['app', 'surfaces', 'features', 'domains', 'platform'],
};

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (path.endsWith('.ts')) yield path;
  }
}

function layerOf(path) {
  const rel = relative(srcRoot, path);
  const parts = rel.split(sep);
  if (parts.length < 2) return null;
  const [first] = parts;
  return first in ALLOWED ? first : null;
}

const SPECIFIER_PATTERN =
  /(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g;

const violations = [];
for (const file of walk(srcRoot)) {
  const layer = layerOf(file);
  const isEntry = file === entryShim;
  if (layer === null && !isEntry) {
    violations.push(
      `${relative(root, file)} はどのレイヤーにも属さない（src/ 直下は index.ts のみ可）`,
    );
    continue;
  }
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(SPECIFIER_PATTERN)) {
    const specifier = match[1];
    const target = resolve(dirname(file), specifier.replace(/\.js$/, '.ts'));
    if (target !== srcRoot && !target.startsWith(srcRoot + sep)) continue;
    if (target === entryShim) {
      violations.push(
        `${relative(root, file)} が入口シムを import している (${specifier})`,
      );
      continue;
    }
    const targetLayer = layerOf(target);
    if (targetLayer === null) {
      violations.push(
        `${relative(root, file)} がレイヤー外のファイルを import している (${specifier})`,
      );
      continue;
    }
    if (isEntry) {
      if (targetLayer !== 'app' && targetLayer !== 'platform') {
        violations.push(
          `${relative(root, file)} (entry) -> ${targetLayer} (${specifier})`,
        );
      }
      continue;
    }
    if (!ALLOWED[layer].includes(targetLayer)) {
      violations.push(
        `${relative(root, file)} (${layer}) -> ${targetLayer} (${specifier})`,
      );
    }
  }
}

if (violations.length > 0) {
  console.error(`Import boundary violations (${violations.length}):`);
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}
console.log('Import boundaries OK');
