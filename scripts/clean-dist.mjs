// 🧹 ビルド前に dist/ を丸ごと消す
// 削除・改名したソースの古い生成物が残ると、テスト実行や配布に混入するため、
// tsc の前に毎回まっさらにする。dist/ が無ければ何もしない。
import {rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
rmSync(join(root, 'dist'), {recursive: true, force: true});
