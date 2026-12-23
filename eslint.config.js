// ⚙️ Google TypeScript Style（gts）の共有 ESLint 設定をそのまま使う。
// 独自規約（絵文字付き1行コメント形式・日本語コメント・全 export への JSDoc 等）は
// scripts/check-style.mjs が別に検査するため、ここでは上書きしない。
// 生成物と依存関係は lint 対象から外す。
import gts from 'gts';

export default [
  {ignores: ['dist/', 'node_modules/', 'data/']},
  ...gts,
  {
    // ⚙️ この設定ファイル自体の読み込み方式
    // gts は eslint.config.js を CommonJS 前提にするが、本プロジェクトは
    // package.json の type: module で ESM として読むため、ここで上書きする。
    files: ['eslint.config.js'],
    languageOptions: {sourceType: 'module'},
  },
  {
    // 📌 意図的に使わない引数の扱い
    // 呼び出し側の形をそろえるためだけに残す引数は _ 接頭辞で明示し、
    // 未使用変数として数えない。それ以外の未使用は通常どおりエラーになる。
    files: ['src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', {argsIgnorePattern: '^_'}],
    },
  },
  {
    // 🧪 テスト登録の Promise の扱い
    // node:test の test() が返す Promise はテストランナーが完了を待つため、
    // 登録呼び出しを floating promise として数えない。src 側は対象外で、
    // 未処理の非同期処理は通常どおりエラーになる。
    files: ['tests/**/*.ts'],
    rules: {'@typescript-eslint/no-floating-promises': 'off'},
  },
];
