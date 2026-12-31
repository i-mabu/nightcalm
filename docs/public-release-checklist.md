# 公開リリースチェックリスト

[日本語](public-release-checklist.md) | [English](public-release-checklist.en.md)

このリポジトリの公開と、公開リリースを切るための再利用可能なチェックリストです。順番に進めてください。最初の3節のいずれかに未チェック項目がある間は、公開もタグ付けもしないでください。

状態メモ（履歴であり、再確認の代わりにはなりません）: リポジトリは2026-12-12に初めて公開され、説明とトピックが設定され、公開状態へ変更され、Secret scanning、Push protection、Dependabot alertsとsecurity updates、Private Vulnerability Reportingが有効化されました。ブランチ保護とリリース／タグは当時意図的に先送りされました。このメモに頼る前に、現在のGitHub側の状態を再確認してください。

コーディング規約は [CONTRIBUTING.md](../CONTRIBUTING.md) で定義されています。このチェックリストはチェックが通ることの確認だけを行います。

## 1. リポジトリの内容

- [ ] MIT `LICENSE` があり、`package.json` に `license` フィールドが設定されている。`private: true` は意図的に保持します。これは誤った `npm publish` を防ぐだけであり、リポジトリの公開状態へ影響せず、nightcalmはnpmからインストールされるのではなくソースから実行されます。
- [ ] `THIRD_PARTY_LICENSES.md` が、`package-lock.json` に解決されたバージョンで直接依存を網羅している。依存変更後に再確認してください。
- [ ] `README.md`、`DESIGN.md`、`SECURITY.md`、`CONTRIBUTING.md`、`docs/` が現在の動作を説明している。特に、古い状態の主張（例: 「未デプロイ」「未公開」、現在のものとして提示された古いテスト件数）が残っておらず、すべての相対リンクが解決します。
- [ ] `.github/` 配下にIssue/PRテンプレートがある。
- [ ] `.env.example` がすべての環境変数を空またはプレースホルダー値のみで列挙している。`.gitignore` が `.env*`（`.env.example` を除く）、`data/`、`-wal`／`-shm` を含むSQLiteファイルを除外している。
- [ ] 安全な既定値が保たれている。空の許可リストはすべてのギルドから退出し、秘密情報は環境からのみ取得し、管理コマンドはスタッフロールランク（またはギルド管理権限）で制限され、`/owner` は設定されたオーナーユーザーIDを要求します。

## 2. 自動チェック（すべてローカルで通ること）

クリーンなチェックアウトから、Node.js 22以降で実行します。

```sh
npm ci
npm run check
npm run format:check
node scripts/check-public.mjs --history
npm audit --audit-level=high
```

- [ ] `npm run check` が通る。これには型チェック、import境界チェック、作業ツリーの公開準備走査、Google TypeScript Style Guide準拠チェック、全テストスイートが含まれます。スタイルガイドチェックが失敗した場合は、コードを直すか、意図的な逸脱を `CONTRIBUTING.md` へ記録してください。チェックが赤いまま、または回避して公開しないでください。
- [ ] `npm run format:check` が通る。
- [ ] `node scripts/check-public.mjs --history` が通る。作業ツリーにも過去のコミットにも、実際のトークン、Webhook URL、snowflake ID、ループバックでないIP、私的なインフラ名がありません。走査はパターンベースであり、第3節の手作業レビューの代わりにはならないことに注意してください。
- [ ] `npm audit --audit-level=high` がhighまたはcriticalの脆弱性を報告しない。medium以下はDependabotの週次プルリクエストで追跡します。
- [ ] 公開するコミットでCI（`.github/workflows/ci.yml`）がグリーンであり、最小限の `permissions: contents: read` である。CIは同じチェックに加えて履歴走査も実行します。ローカルがグリーンでもCIが赤ければ合格ではありません。

## 3. 秘密情報と個人データの手作業レビュー

自動走査ではすべてを捕捉できません。公開前、および文書やフィクスチャを追加するリリースの前に行ってください。

- [ ] ツリーと最近の履歴から、実際のギルド／ユーザー／チャンネルID、ホスト名、IPアドレス、本番マシンのファイルパス、特定のデプロイのユニット名を探す。テストフィクスチャは明らかに偽のIDを使わなければなりません。
- [ ] `.env` ファイル、データベースファイル、音声キャッシュ、ログ、スナップショットが追跡されていないことを確認する（`git ls-files` と、ログアウト状態でのリポジトリ表示）。
- [ ] コミットメッセージに秘密情報や私的なインフラ詳細が含まれていないことを確認する（[COMMIT_RULES.md](COMMIT_RULES.md) 参照）。漏れた秘密情報を取り除くための履歴書き換えは最後の手段です。まずローテーションしてください。
- [ ] すべてのコミットがGPG署名されていることを確認する（`git log --format='%h %G?'` が `G` を報告）。

## 4. GitHub側の設定（想定せず確認する）

1. Settings → General: 説明とトピックが設定され、今も正確である（例: 「Private Discord bot suite (5 bots) — TypeScript modular monolith, shared SQLite store」、トピック `discord-bot`、`discord-js`、`typescript`、`sqlite`、`text-to-speech`）。
2. Settings → General → Danger Zone: 公開状態である（初めて公開する場合のみ）。
3. Settings → Code security: **Secret scanning**、**Push protection**、**Dependabot alerts**、**Dependabot security updates**、**Private Vulnerability Reporting** が有効である（`SECURITY.md` は報告者を後者へ案内します）。
4. DependabotがnpmとGitHub Actionsについて、週次・グループ化で設定されており（`.github/dependabot.yml`）、未解決のcritical/highアラートがない。
5. 任意だが推奨: `main` のブランチ保護（CI必須、署名付きコミット必須）。

## 5. リリース／タグ

- [ ] `package.json` のバージョンが意図したタグと一致し、CHANGELOGまたはリリースノートがユーザー・運用者から見える変更（コマンド定義、環境変数、既定値、動作変更）を明示している。
- [ ] タグ付けするコミットが第1〜3節を通ったものである。先にタグ付けして後から確認しないでください。
- [ ] タグで起動するリリースワークフロー（`.github/workflows/release.yml`）が、リリース作成前にタグ、バージョン、CHANGELOG節の一致を確認する。

## 6. 公開後の確認

- [ ] ログアウト状態でリポジトリを開く。READMEが表示され、LICENSEがMITとして検出され、`.env` やデータファイルが見えず、文書リンクが動作します。
- [ ] SecurityタブでPrivate Vulnerability Reportingと、critical/highがゼロのDependabotアラートを確認する。
- [ ] 公開リポジトリでCIがグリーンに実行されることを確認する。
- [ ] 新しい公開クローンで `node scripts/check-public.mjs --history` を再実行する。
- [ ] 公開／リリース（日付、バージョン、確認したこと）を [history.md](history.md) へ記録し、古くなった状態の主張を同じ変更で文書から取り除く。
