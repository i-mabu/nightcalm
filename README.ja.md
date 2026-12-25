# nightcalm

[English](README.md) | [日本語](README.ja.md)

nightcalm は、Discord Bot 5体で構成される招待制 Bot スイートです。
TypeScript / Node.js 22 以上で動作し、5体が単一の SQLite データベースを
共有します。コードベースは1つ（モジュラーモノリス）で、Bot ごとに
1プロセスで起動します。

機能・コマンド・利用者向け文面・データベース互換性を保ちながら
内部アーキテクチャを再設計したものです。設計判断は
[DESIGN.md](DESIGN.md)、旧版からの移行手順は
[docs/migration-from-p1228.md](docs/migration-from-p1228.md)、経緯は
[docs/history.md](docs/history.md) を参照してください。

> **nightcalm は招待制 Bot です。** 許可リスト
> （`NIGHTCALM_ALLOWED_GUILD_IDS` と、`/owner allow-add` で DB に追加した
> 分）に入ったギルドでのみ動作します。それ以外のギルドからは全 Bot が
> 退出し、インタラクションも拒否します。許可ギルドでは全機能が有効で、
> 機能ゲートや日次クォータはありません。初回起動前に、参加中の全ギルド ID
> を許可リストへ設定してください（空のままだと安全側の既定として
> 全ギルドから退出します）。

## Bot 一覧

| Bot ID         | 表示名 | 役割                                                                                            | コマンド |
| -------------- | ------ | ----------------------------------------------------------------------------------------------- | -------- |
| `general`      | 星燈   | 汎用 Bot。ポイント、ゲーム、ショップ、チケット、募集、AI 応答（現在は保留中）、招待追跡、ロールパネル、`/owner` | 19件     |
| `backstage`    | 影縫   | 管理・裏方 Bot。参加/退出通知、自動ロール、各種ログ、スティッキー、VC 自動作成など              | 11件     |
| `tsuyu`        | 月結   | サイト連携通知 Bot。サイト API をポーリングし、更新を Embed で通知                              | なし     |
| `read_aloud_a` | 言ノ葉 | 読み上げ Bot（A）。VOICEVOX 互換 API による読み上げと、whisper 互換 API による文字起こし        | 8件      |
| `read_aloud_b` | 紡言   | 読み上げ Bot（B）。言ノ葉と同じ機能の2台目                                                      | 8件      |

コマンド定義は合計38件です（星燈19＋影縫11＋読み上げ8。読み上げの8件は
言ノ葉・紡言の両方に登録されるため、登録件数の合計は46件になります）。

- 星燈（19件）: `/ping`、`/role-panel`、`/omikuji`、`/points`、
  `/lottery`、`/shop`、`/buy`、`/ticket`、`/tsukigakure`、`/game`、
  `/today`、`/random`、`/profile`、`/ranking`、`/ai`、`/invite`、
  `/recruit`、`/staff-roles`、`/owner`
- 影縫（11件）: `/welcome`、`/goodbye`、`/autorole`、`/blacklist`、
  `/logs`、`/sticky`、`/game-config`、`/vc-auto`、`/game-points`、
  `/game-logs`、`/game-stats`
- 言ノ葉・紡言（各8件）: `/join`、`/leave`、`/say`、`/config`、
  `/guild-config`、`/dictionary`、`/speakers`、`/transcribe`

`/recruit` は募集テンプレート（タイトル・日時・内容・募集人数・備考）を
入力フォームで受け取り、参加／辞退／締切ボタン付きの募集メッセージを
投稿します。募集人数は参加ボタンで入れる人数（1〜50人、募集者自身は
自動では数えません）で、定員に達すると参加ボタンが押せなくなり、
超過して押した場合はエラー文が本人だけに返ります。辞退で空きが出れば
再び参加でき、締切と再開は募集者本人（または夜衛以上の役職・
サーバー管理権限の保持者）だけができます。募集と参加者は DB に保存されるため、
Bot の再起動後もボタンはそのまま使えます。

Bot の表示名、「〜中」のウォッチング文言、利用者向けの日本語文面は
nightcalm から原則変更していません。

## クイックスタート

### 前提

- Node.js 22 以上
- Discord アプリを Bot ごとに1つ、合計5つ
  （[Discord Developer Portal](https://discord.com/developers/applications)
  で作成）
- 任意の外部サービス（文字起こしは未設定で無効、読み上げと `/ai` は
  既定の接続先でサービスが動いていないと実行時にエラーになります）:
  - 読み上げ: VOICEVOX ENGINE 互換 API
  - 文字起こし: whisper.cpp server 互換 API
  - `/ai`: llama-server の OpenAI 互換 API

Opus コーデックは純 JS 実装（opusscript）のため、ネイティブビルドは
不要です。ネイティブ依存は better-sqlite3 のみで、通常は prebuild が
取得されます。prebuild が無い環境ではソースビルドに
python3 / make / g++ が必要です。

特権インテントは次の Bot で有効化が必要です。

| Bot                              | 必要な特権インテント                          |
| -------------------------------- | --------------------------------------------- |
| 影縫（backstage）                | Server Members Intent、Message Content Intent |
| 言ノ葉・紡言（read_aloud_a / b） | Message Content Intent                        |
| 星燈（general）・月結（tsuyu）   | なし                                          |

招待時は `bot` と `applications.commands` スコープを使い、使う機能に
応じた権限（メッセージ送信・埋め込み・ロール管理・チャンネル管理・
VC 接続/発言など）を付与してください。

### 起動

```sh
npm ci
cp .env.example .env   # トークンと許可ギルド ID を記入する（.env はコミットしない）
npm run build
node --env-file=.env dist/src/index.js            # 全 Bot
node --env-file=.env dist/src/index.js general    # 星燈のみ
```

起動引数は `general` / `backstage` / `tsuyu` / `read_aloud_a` /
`read_aloud_b` のいずれか1つ、または無指定・`all` で全 Bot です。
`npm start` でも `.env` を読んで全 Bot を起動できます。

起動時の挙動:

- トークンが未設定の Bot は構造化ログ
  （`bot_skipped_missing_token`）を出して起動対象から外れます。
  起動できる Bot が1つもなければ正常終了（終了コード0）します。
- 同じトークンが複数の Bot に設定されている場合、起動引数が不正な
  場合、設定値の検証に失敗した場合は、起動せず終了コード1で終了します。
- 1体の起動に失敗しても、他の Bot の起動は継続します。全滅した場合のみ
  終了コード1で終了します。

## 設定（環境変数）

雛形は [.env.example](.env.example) です。各変数の用途・必須/任意・
既定値はそちらにもコメントで書かれています。

正の名前は `NIGHTCALM_*` です。旧名 `P1228_*` は読みません。
例外は次の2点です。

- `NIGHTCALM_ALLOWED_GUILD_IDS` の旧名
  `NIGHTCALM_TRUSTED_GUILD_IDS` も読めます。
- `VOICEVOX_BASE_URL`、`LLAMA_BASE_URL`、`YANAGI_API_BASE_URL`、
  `YANAGI_INTEGRATION_SECRET`、`YANAGI_HEARTBEAT_SECRET` は
  接頭辞なしの名前です。

設定値は起動時に検証されます。URL は http / https のみで、ユーザー情報
（`user:password@`）やフラグメントを含められません。Discord の ID は
17〜20桁の数字、数値には上限があります（音声キャッシュ 1048576 MB、
TTL 8760 時間、ポーリング間隔 86400 秒）。不正な値があると、実際に
読んだ環境変数名を明示して起動に失敗します。

### Bot トークン

| 名前                           | 既定値               | 意味                  |
| ------------------------------ | -------------------- | --------------------- |
| `NIGHTCALM_GENERAL_TOKEN`      | 未設定（起動しない） | 星燈の Bot トークン   |
| `NIGHTCALM_BACKSTAGE_TOKEN`    | 未設定（起動しない） | 影縫の Bot トークン   |
| `NIGHTCALM_TSUYU_TOKEN`        | 未設定（起動しない） | 月結の Bot トークン   |
| `NIGHTCALM_READ_ALOUD_A_TOKEN` | 未設定（起動しない） | 言ノ葉の Bot トークン |
| `NIGHTCALM_READ_ALOUD_B_TOKEN` | 未設定（起動しない） | 紡言の Bot トークン   |

### アクセス制御・運用

| 名前                          | 既定値                  | 意味                                                                                                                                                                                                |
| ----------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NIGHTCALM_ALLOWED_GUILD_IDS` | 空                      | **必須**。動作してよいギルド ID のカンマ区切り一覧。`/owner` では削除できず、ブラックリストにも登録できない。DB の許可リストと合わせて空だと全ギルドから退出する（起動時に `allowlist_empty` 警告） |
| `NIGHTCALM_OWNER_USER_ID`     | 未設定（`/owner` 無効） | Bot オーナーのユーザー ID。`/owner` を有効化する                                                                                                                                                    |
| `NIGHTCALM_OPS_WEBHOOK_URL`   | 未設定（通知なし）      | 運営通報（未許可／ブラックリストギルドからの退出）の送信先 Webhook URL                                                                                                                              |
| `NIGHTCALM_ALERT_WEBHOOK_URL` | 未設定                  | 将来の警告通知用に予約。現在は読み込みと検証のみで、送信する機能はない                                                                                                                              |
| `NIGHTCALM_LOG_LEVEL`         | `info`                  | ログの最小レベル（`debug` / `info` / `warn` / `error`）。調査時は `debug`                                                                                                                           |

### ストレージ

| 名前                              | 既定値                   | 意味                                        |
| --------------------------------- | ------------------------ | ------------------------------------------- |
| `NIGHTCALM_DB_PATH`               | `data/nightcalm.sqlite3` | 共有 SQLite データベースのパス              |
| `NIGHTCALM_AUDIO_CACHE_DIR`       | `data/audio-cache`       | 読み上げ音声キャッシュのディレクトリ        |
| `NIGHTCALM_AUDIO_CACHE_MAX_MB`    | `512`                    | 音声キャッシュの上限（MB、上限 1048576）    |
| `NIGHTCALM_AUDIO_CACHE_TTL_HOURS` | `24`                     | 音声キャッシュの保持時間（時間、上限 8760） |

### 外部サービス・サイト連携

| 名前                                | 既定値                     | 意味                                        |
| ----------------------------------- | -------------------------- | ------------------------------------------- |
| `VOICEVOX_BASE_URL`                 | `http://127.0.0.1:50021`   | VOICEVOX ENGINE 互換 API（読み上げ合成）    |
| `LLAMA_BASE_URL`                    | `http://127.0.0.1:8080`    | llama-server OpenAI 互換 API（`/ai`）       |
| `NIGHTCALM_STT_BASE_URL`            | 未設定（文字起こし無効）   | whisper.cpp server 互換 API（文字起こし）   |
| `NIGHTCALM_STT_LANGUAGE`            | `ja`                       | 文字起こしの言語（言語コードまたは `auto`） |
| `YANAGI_API_BASE_URL`               | 未設定（サイト連携無効）   | サイト API のベース URL                     |
| `YANAGI_INTEGRATION_SECRET`         | 未設定（サイト連携無効）   | サイト API の連携シークレット               |
| `YANAGI_HEARTBEAT_SECRET`           | 未設定（heartbeat 無効）   | heartbeat 専用シークレット（連携とは別値）  |
| `NIGHTCALM_TSUYU_NOTIFY_CHANNEL_ID` | 未設定（通知ポーラー無効） | 月結の通知先チャンネル ID                   |
| `NIGHTCALM_TSUYU_POLL_SECONDS`      | `60`                       | 月結・星燈のポーリング間隔（秒、上限 86400）|

月結の通知ポーラーは、`YANAGI_API_BASE_URL`、
`YANAGI_INTEGRATION_SECRET`、`NIGHTCALM_TSUYU_NOTIFY_CHANNEL_ID` の
3つがすべて設定されている場合のみ有効になります。通知の種別は
`application` と `contact` の2種で、`contact` は Discord ID の無い
（ログインなし）問い合わせだけを通知します。Discord ID のある問い合わせは
星燈が通常チケットを開いて取り込みます（`YANAGI_API_BASE_URL` と
`YANAGI_INTEGRATION_SECRET` の2つで有効、初回は過去分を取り込みません）。
全5体は `YANAGI_API_BASE_URL` と `YANAGI_HEARTBEAT_SECRET` が設定されて
いれば、Discord 接続中のみ60秒ごとに heartbeat を送ります。

## 運用

### アクセス制御

- 許可されていないギルドからは、参加時（GuildCreate）と60秒ごとの
  走査で全 Bot が退出し、インタラクションは「このBotは非公開です」と
  拒否します。
- ブラックリストは DB の許可追加分より優先します。設定の許可ギルドは
  ブラックリストへの登録自体を拒否します。
- `/owner` だけは許可状態によらずオーナーが実行できます（ただし
  ブラックリスト登録中のギルドでは無応答で退出します）。

### 管理・デバッグ

- 管理コマンドの実行可否は運営役職の配分で判定します。星燈の
  `/staff-roles set` で月主・近侍・月司・宵守・夜司・夜衛のロールを
  登録すると、設定変更は近侍・月主のみ、日常対応は夜衛以上、のように
  役職で分かれます。未登録の間は従来どおりサーバー管理権限
  （ManageGuild）／管理者での判定です。ManageGuild／管理者保持者は
  登録後も全操作ができます。コマンドの表示制限は付けていません
  （役職保持者にも見えるようにするため）。中間は、ポイント変更が
  宵守・月司以上、月隠れの限定チャンネル・専用VC作成が夜司以上、
  `/invite recent` が夜衛以上・`/invite panel` が近侍・月主です。
  読み上げと文字起こしはメンバー全員が使え（サーバー用設定・辞書の
  変更は近侍・月主のみ）、チケットを閉じられるのは開いた本人と
  夜衛以上です。`/owner` はオーナー本人専用です。
- `/owner` のサブコマンドは `status` / `allow-add` / `allow-remove` /
  `blacklist-add` / `blacklist-remove` / `guilds` の6件です。
  破壊的な操作（`blacklist-add` / `allow-remove`）は対象ギルド名を
  示す確認ボタンを挟みます。
- `/owner status` で稼働時間・Gateway ping・DB 状態・ギルド数・
  運営通報 Webhook の設定有無・ログレベルを、`/owner guilds` で
  許可・ブラックリスト・参加中ギルドの一覧を確認できます。
  `/ping` にも ping と稼働時間が出ます。

### ログ

全ログは構造化 JSON Lines（1行1JSON）です。コマンド実行も
`event="command_executed"` の構造化イベントとして記録されます。

```json
{"timestamp":"2026-12-12T04:30:00.000Z","level":"INFO","service":"general","event":"command_executed","command":"owner","subcommand":"guilds","route":"slash","result":"ok","guild_id":"...","channel_id":"...","user_id":"...","interaction_id":"...","duration_ms":12}
{"timestamp":"2026-12-12T04:30:01.000Z","level":"WARN","service":"backstage","event":"health_check_failed","bot_id":"backstage","consecutive_failures":1,"error":{"name":"Error","message":"..."}}
```

| フィールド  | 意味                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `timestamp` | ISO 8601（UTC）                                                                                         |
| `level`     | `DEBUG` / `INFO` / `WARN` / `ERROR`                                                                     |
| `service`   | Bot 識別子（`general` / `backstage` / `tsuyu` / `read_aloud_a` / `read_aloud_b`、起動前は `nightcalm`） |
| `event`     | snake_case のイベント名                                                                                 |
| その他      | イベント固有フィールド（`guild_id` / `user_id` / `duration_ms` 等）                                     |

- 出力先は DEBUG/INFO が stdout、WARN/ERROR が stderr です
  （journald は両方を取り込みます）。
- 最小レベルは `NIGHTCALM_LOG_LEVEL`（既定 `info`）で制御します。
- 状態を変更する管理・オーナー操作は `event="admin_action"` に
  実行者・対象・結果が残ります（理由文などの自由入力は記録しません）。
- 秘匿情報はキー名と値の両面で伏せ字にします（トークン、Webhook URL、
  Bearer トークン、URL クエリ中の `token=` 等）。ユーザーの入力
  テキスト（オプション値・メッセージ本文）は記録しません。
- 継続障害（DB ヘルス、サイト通知ポーラー、退出失敗）は初回だけ
  WARN し、以後は DEBUG、復旧時に INFO を1回出します。

調査の例（systemd + jq）:

```sh
# エラーだけ
journalctl -u 'nightcalm@*' -o cat | jq -c 'select(.level=="ERROR")'
# 特定ギルドのコマンド実行
journalctl -u nightcalm@general -o cat | jq -c 'select(.event=="command_executed" and .guild_id=="<ID>")'
# 管理操作の監査
journalctl -u 'nightcalm@*' -o cat | jq -c 'select(.event=="admin_action")'
```

### 正常終了（graceful shutdown）

SIGINT / SIGTERM を受けると、タイマー（ヘルスチェック、プレゼンス、
許可されていないギルドの定期スキャン、サイト通知ポーラー）を止め、
読み上げ Bot はボイスチャンネルから退出し、Discord クライアントを
破棄してデータベースを閉じてから終了します。Bot ごとの停止には
10秒のタイムアウトがあり、終了処理中に2回目のシグナルを受けると
即時終了（終了コード1）します。

### デプロイ（systemd）

Bot ごとに1プロセスで運用する想定のテンプレートユニット
[deploy/nightcalm@.service](deploy/nightcalm@.service) を用意しています。

- 配置先: `/opt/nightcalm`（ビルド済み `dist/` を含む）
- 実行ユーザー: 専用システムユーザー `nightcalm`（root では動かしません）。
  事前に作成してください
  （例: `useradd --system --home-dir /var/lib/nightcalm --shell /usr/sbin/nologin nightcalm`）。
  既存 DB が root 所有の場合は、停止中に
  `chown -R nightcalm:nightcalm /var/lib/nightcalm` で所有者を移してください
- 環境ファイル: `/etc/nightcalm/common.env`（共通設定）と
  `/etc/nightcalm/<bot>.env`（その Bot のトークン）。
  `nightcalm` ユーザーが読める権限にしてください
- 書き込み可能パス: `/var/lib/nightcalm`（`StateDirectory`）。
  作業ディレクトリもここなので、既定の相対パス
  （`data/nightcalm.sqlite3`、`data/audio-cache`）はそのまま使えます。
  環境変数で別の場所を指す場合は、その場所も書き込み可能にしてください
- 停止猶予: `TimeoutStopSec=30`（SIGTERM での正常終了を待つ）

```sh
systemctl enable --now nightcalm@general
systemctl enable --now nightcalm@backstage
systemctl enable --now nightcalm@tsuyu
systemctl enable --now nightcalm@read_aloud_a
systemctl enable --now nightcalm@read_aloud_b
```

既存データベースからの移行は
[docs/migration-from-p1228.md](docs/migration-from-p1228.md) を
参照してください。

## 開発

`src/` は次のレイヤーに分かれています。依存の向きは
`scripts/check-boundaries.mjs` で機械的に検査されます。

```text
src/
  index.ts        入口シム（実体は app/main.ts）
  app/            composition root
    main.ts         データ駆動の BOT_STARTERS レジストリ、シグナル処理
    runtime.ts      BotRuntime / BotHandle（正常終了の共通処理）
    bots/           Bot ごとの起動処理（general / backstage / tsuyu / read-aloud）
  surfaces/       Discord に面する層
    general/        星燈のコマンド・イベント
    backstage/      影縫の管理コマンド・イベント自動化
    notify/         月結のサイト通知
    read-aloud/     読み上げ・文字起こし
    shared/         surfaces 共通部（コマンド定義、状態、応答ヘルパー等）
  domains/        Discord 非依存のドメインロジック
    access/         アクセス制御（許可ギルドリスト、退出監視、運営通報、オーナー）
    economy/        ポイント・ゲームのロジック
    invite/         招待追跡のロジック
  features/
    presence/       プレゼンス表示
  platform/       基盤
    config.ts       環境変数の読み込みと検証
    logger.ts       構造化ログ
    events.ts       型付きイベントマップ（NightcalmEventMap）
    health.ts       ヘルスチェック
    database/       SQLite 接続、マイグレーション、全テーブルのアクセサと Store
```

- データベースのマイグレーションは
  `src/platform/database/migrations/` の 001〜009 で、既存 DB と
  互換です（009 は募集テーブル2件の追加のみで、変換不要）。スキーマ名・テーブル名は互換性のため
  旧来のまま保持しています。
- TypeScript は `strict` に加え `noUncheckedIndexedAccess`、
  `exactOptionalPropertyTypes`、`noImplicitOverride`、
  `noFallthroughCasesInSwitch`、`noUncheckedSideEffectImports`、
  `forceConsistentCasingInFileNames`、`verbatimModuleSyntax` を有効化しています。
- コードスタイルは Google TypeScript Style Guide に準拠します
  （意図的逸脱を含む詳細は [CONTRIBUTING.md](CONTRIBUTING.md)）。

| コマンド                                  | 内容                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| `npm run build`                           | TypeScript を `dist/` へコンパイル                                                   |
| `npm run typecheck`                       | 型チェックのみ（出力なし）                                                           |
| `npm test`                                | ビルドしてテストを実行                                          |
| `npm run check:boundaries`                | レイヤー間の import 境界を検査（`scripts/check-boundaries.mjs`）                     |
| `npm run check:public`                    | 公開可否スキャン（個人インフラ情報・秘密情報の混入検査、`scripts/check-public.mjs`） |
| `npm run lint` / `npm run fix`            | gts（公式ESLint＋Prettier設定）で検査 / 自動修正                                     |
| `npm run check:style`                     | gtsで代替できない項目の機械検査（`scripts/check-style.mjs`）                         |
| `npm run check`                           | 型チェック＋lint＋境界検査＋公開可否スキャン（履歴含む）＋スタイル検証＋整形検査＋テスト                   |
| `npm run format` / `npm run format:check` | Prettier で整形 / 整形検査                                                           |

CI（`.github/workflows/ci.yml`）では `npm run check` に加え、
`npm audit --audit-level=high` を実行します。Release ワークフローも
タグ時点で `npm run check` を通してから Release を作成します。

コミットは英語の Conventional Commits 形式＋ GPG 署名が必須です。
詳細は [docs/COMMIT_RULES.md](docs/COMMIT_RULES.md) と
[CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

## ライセンス

[MIT License](LICENSE) です。直接依存パッケージのライセンスは
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) を参照してください。
`package.json` の `private: true` は npm への誤公開防止のためで、
リポジトリの公開可否とは無関係です（nightcalm はソースから実行します）。

脆弱性の報告は [SECURITY.md](SECURITY.md)、開発への参加は
[CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。
