# Contributing

[English](CONTRIBUTING.md) | [日本語](CONTRIBUTING.ja.md)

関心を持っていただきありがとうございます。nightcalm は招待制 Bot
スイートで、運営者が5体すべてを自分のギルド向けにだけ運用します。
Issue と Pull Request は歓迎しますが、公開マルチテナント運用を前提と
する機能（ギルド別機能ゲート、クォータ、乱用スコアリング）は意図的に
対象外です。理由は [DESIGN.md](DESIGN.md) を参照してください。

## 開発環境

Node.js 22 以上が必要です。テスト実行に Discord トークンは不要で、
テストが Discord へ接続することはありません。

```sh
npm ci
npm run check        # 型チェック＋lint＋境界検査＋公開可否スキャン（履歴含む）＋スタイル検証＋整形検査＋テスト
```

Pull Request を出す前に `npm run check` が通る必要があります。CI では
加えて `npm audit --audit-level=high` を実行します。

## コードスタイル

TypeScript コードは
[Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)
に準拠します（2025年8月改訂版の
[日本語訳](https://qiita.com/yamoridon/items/5870f21c7a2cb966894e) も
参考にできますが、食い違う場合は英語原文が正です）。
このコードベースでよく出てくる点:

- 文字列リテラルは単一引用符、セミコロンあり、2スペースインデント。
- 型のみの import / export には `import type` / `export type`。
- mutable export（`export let`）禁止。export するのは `const` 値、
  関数、クラス、型。
- `any` を避け、`unknown` を絞り込む。オブジェクト形状にはガイドの
  指定どおり type alias より `interface` を優先。
- 命名: 型・クラス・interface は `UpperCamelCase`、変数・関数・
  メソッドは `lowerCamelCase`、モジュールレベルの定数は
  `CONSTANT_CASE`。プライバシー表示の前後アンダースコアは使わない
  （ガイドの指定どおり TypeScript の `private` / `#private` を使う）。
- トップレベル export すべてに JSDoc。JSDoc はコード利用者が知るべき
  ことを書き、実装メモは `//` 行コメント。コメントは識別子名と型
  シグネチャ以上の情報を加えること（言い換えはしない）。`@param` /
  `@return` は型で分からないことを言う場合だけ付ける。
- 空の `catch` でエラーを握りつぶさない。throw するのは `Error`
  オブジェクトのみ（文字列や他の値は禁止）。通常の制御フローに例外を
  使わない。

機械的に検査できるルールはツールで強制し、すべて `npm run check` の
一部として検証されます:

- [gts](https://github.com/google/gts)（Google 公式の ESLint +
  Prettier 設定）を `npm run lint`（`gts lint`）で実行。`npm run fix`
  （`gts fix`）で自動修正。`eslint.config.js` は共有 gts 設定を拡張し、
  ローカルの上書きは、その設定ファイル自体を ESM として読むこと
  （このパッケージは `type: module`）と、`tests/` の `node:test`
  登録を floating promise と数えないこと（テストランナーが await する
  ため）だけです。
- Prettier 設定は gts の既定（80桁、bracket spacing なし、可能な
  箇所で矢印関数の括弧省略）。`tsconfig.json` は
  `gts/tsconfig-google.json` を拡張し、このプロジェクトの NodeNext
  ESM 構成と衝突するオプションを上書きします（`strict` やより厳しい
  ローカルフラグは弱めません）。
- `scripts/check-style.mjs` は gts で代替できない項目を担当します:
  固定した Prettier 値、gts にルールが無い禁止構文（mutable / default
  export、namespace、`const enum`、`any`、`{}` 型、`#private`
  フィールド、非 `Error` 値の throw、`parseInt`、`for-in`、`public`
  修飾子、`Array<T>` 表記、関数式）、トップレベル export すべてへの
  JSDoc。

残りはレビューで確認します。

### 意図的逸脱

次のプロジェクト規約は、衝突する箇所でスタイルガイドより優先します。
意図的なものなので、Pull Request で「直さない」でください。

- **コメント見出しと言語**: コメントの見出しはプロジェクトの絵文字
  付き1行形式（例: `// 📌 ○○`）を使い、コメント本文は日本語で
  書きます。固有名詞・技術用語・コード識別子・API 名・環境変数名・
  URL・JSDoc タグ・TODO 等のキーワードは原文のままです。JSDoc・
  TODO・ライセンスコメントにも適用しますが、動作に影響する指示
  コメントのトークンは保持します。
- **ファイル名**: kebab-case（`commands-backstage.ts`、
  `guild-guard.ts`）。ガイドのファイル命名ではありません。
- **外部から決まる名前**: 環境変数名（`NIGHTCALM_*`。旧 `P1228_*`
  名は読みません。ただし `NIGHTCALM_TRUSTED_GUILD_IDS` の別名だけ
  例外）、DB のテーブル名・カラム名（互換性のため保持する旧名
  `trusted_guilds` 等を含む）、Discord のコマンド・オプション名、
  外部 API 由来の名前は、ガイドの命名規則と違っても既存の形を
  保持します。

## コードベースのルール

- **レイヤー境界**: `platform` ← `domains`/`features` ← `surfaces` ←
  `app`。`scripts/check-boundaries.mjs` が import の向きを強制し、
  違反すると CI が失敗します。`src/` 直下に置けるのは `index.ts`
  （入口シム）だけです。
- **個人データ禁止**: 実在のギルド・ユーザー・チャンネル ID、Webhook
  URL、トークン、ホスト名、IP をコード・テスト・ドキュメントの
  いずれにもコミットしないでください。テストフィクスチャは明らかに
  偽の ID を使います。`scripts/check-public.mjs`（CI では `--history`
  モード含む）が強制します。旧名が現れてよいのは、スキャンが許可する
  移行・互換ドキュメントとコード経路だけです。
- **データベース互換性**: マイグレーション `001`〜`009` は既存 DB との
  互換性のため凍結されています。スキーマ変更は新しい番号の
  マイグレーションで行い、古いものを編集しないでください。
  `src/platform/database/migrations/` の SQL ファイルと埋め込みコピーは
  同期を保つ必要があります。
- **安全な既定値**: 新機能は未設定時に無効か無害でなければならず、
  秘密情報は環境変数からのみ取得します。Bot が許可リスト
  （`NIGHTCALM_ALLOWED_GUILD_IDS` と DB の許可リスト）の外で動作
  できるようにする変更には、Pull Request で明示的な理由付けが必要です。
- **利用者向け文面**: 日本語の利用者向け文字列、Bot 表示名、コマンド名は
  互換性のため安定させます。意図的な変更は明示してください。

## コミットと Pull Request

- コミットメッセージは [docs/COMMIT_RULES.md](docs/COMMIT_RULES.md) に
  従います: 英語の Conventional Commits、1コミット1テーマ、GPG 署名。
- 挙動変更にはテストを追加・更新し、`npm run check` と
  `npm run format:check` を緑に保ってください。
- 利用者に見える変更（コマンド定義、環境変数、既定値、ログイベント）は
  Pull Request テンプレートを使って明示してください。
- 実在のトークン、Webhook URL、ギルド・ユーザー ID を Issue、Pull
  Request、貼り付けるログに含めないでください。先に伏せ字にしてください。
