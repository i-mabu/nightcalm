# コミットルール

[日本語](COMMIT_RULES.md) | [English](COMMIT_RULES.en.md)

このリポジトリのコミットメッセージのルールです。文書のみのコミットを含め、すべてのコミットへ適用します。形式は [Conventional Commits](https://www.conventionalcommits.org/) に従います。

コードスタイルはここでは定義しません。[CONTRIBUTING.md](../CONTRIBUTING.md) がコーディング規約の正本です（`npm run check` の一部として実行されるGoogle TypeScript Style Guide準拠チェックを含みます）。この文書はコミットメッセージと署名だけを扱います。

## 件名

- `<type>: <subject>` 形式、スコープが役立つ場合は `<type>(<scope>): <subject>` 形式を使ってください。
- 件名は英語で、命令形で書いてください（例: "add"、"fix"、"migrate"）。
- 件名は小文字で始めてください。ただし固有名詞や、大文字小文字を保持しなければならない識別子で始まる場合は除きます（例: `fix: WAL failure must abort startup`）。
- 件名の末尾にピリオドを付けないでください。
- 件名は50文字程度に収めてください。収まらない場合、そのコミットはおそらく複数のことをしています（「粒度」参照）。
- 触ったファイルではなく、観測できる効果を名前にしてください。`fix: update invite-handler.ts` ではなく `fix(invite): hide other users' invite links in stats` のようにします。

スコープは任意です。使う場合は、読者が探す領域を選んでください。レイヤー（`platform`、`domains`、`features`、`surfaces`、`app`）、Bot（`general`、`backstage`、`tsuyu`、`read-aloud`）、サブシステム（`config`、`database`、`access`、`invite`、`deploy`、`docs`）などです。

## 型

件名は次のいずれかの型で始めてください。

| 型 | 用途 |
| --- | --- |
| feat | 新機能、または機能の移行 |
| fix | バグ修正 |
| docs | 文書のみ |
| test | テストまたは検証のみ |
| refactor | バグ修正でも機能追加でもないコード変更 |
| style | 動作へ影響しないフォーマットなど |
| perf | パフォーマンス改善 |
| build | ビルドシステムまたは外部依存 |
| ci | CI設定ファイルとスクリプト |
| chore | srcやテストファイルを変更しないその他の変更 |
| revert | 以前のコミットの取り消し（本文で明記） |

## 本文

- 本文は件名と空行で分けてください。
- 件名だけでは変更を説明できない場合は本文が必須です。動作変更、設定や環境変数の変更、コマンド定義の変更、データベース変更、運用者が対応しなければならないものが該当します。誤字修正は1行コミットで構いません。
- 何が変わり、なぜ変わったかを説明してください。問題、判断の理由、受け入れたトレードオフです。diffを言い直さないでください。
- ユーザーや運用者から見える効果を明示し（例: コマンドがDM利用を拒否するようになった、設定が起動時に検証で失敗するようになった）、CIから明らかでない場合は変更の検証方法も記してください。
- 本文の行は72文字程度で折り返してください。
- フェーズ番号やDEC番号などの追跡IDは、専用フッターではなく件名か本文へ入れてください。

## 破壊的変更

- 破壊的変更は型またはスコープの後ろの `!`（例: `feat(config)!: drop the legacy env fallback`）、または破壊内容と運用者が移行のためにしなければならないことを説明する `BREAKING CHANGE:` フッターで示してください。
- 環境変数、コマンドやサブコマンド、永続化された識別子（ボタンcustomId、テーブル名）、誰がBotを使えるかを変える既定値の削除・改名は、コード変更が小さくても破壊的変更です。

## 粒度

- 1コミット1話題です。件名に "and" が必要なら分割してください。
- 動作変更は、文書のみの変更や純粋なフォーマット（`style`）変更とは別のコミットに保ち、それぞれ単独でレビュー・revertできるようにしてください。
- 動作変更のテストは、後続ではなく同じコミットへ入れてください。

## 署名

- すべてのコミットはGPG署名しなければなりません。これは既存の慣行を明文化したもので、未署名コミットは受け入れません。
- gitはマシンごとに一度設定し（`gpg.format` を `openpgp` に、署名鍵を設定し、コミット署名を有効化）、push前に新しいコミットへ署名が付いていることを確認してください。例: `git log --show-signature`、または `git log --format='%h %G?'` が各新しいコミットについて `G` を報告することの確認。
- 署名できないpush経路（例: Web/APIでのファイル編集）を、署名付きローカルコミットの代わりに使わないでください。

## 内容のルール

- コミットメッセージへ秘密情報や私的なインフラ詳細を決して入れないでください。トークン、Webhook URL、実際のギルド／ユーザー／チャンネルID、ホスト名、IPアドレスは禁止です。コードや文書と同じルールが適用され、`node scripts/check-public.mjs --history` は過去のコミットも走査します。

## 例

良い例:

```text
fix(read-aloud): apply dictionary entries in a single pass

Chained replacement let a later entry rewrite the output of an
earlier one, so readings depended on entry order. Match the
longest entry once per position instead; existing dictionaries
keep working, but entries that relied on chaining no longer
compose.
```

```text
docs: record the production cutover in the history
```

悪い例:

```text
feat: fixed stuff.
```

（件名が命令形でなく、曖昧で、ピリオドで終わり、複数の話題が混ざっています。）
