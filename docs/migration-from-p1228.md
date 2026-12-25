# nightcalm から nightcalm への移行ガイド

旧版 nightcalm で稼働中の環境を nightcalm へ切り替えるための、
旧版固有の移行手順である。nightcalm は機能・コマンド・文面・
DB スキーマの互換性を保った再構築版であり、データ変換は不要。
ただし設定の追加が必須の項目が1つある（「最重要」節）。

本書の位置づけ:

- 旧版からの移行で「何が変わり、何が変わらないか」と、環境変数の
  対応、切り戻し条件は本書が正。
- 本番へどう安全に反映するか（並行配置、dry-run、監視、ロールバック
  判断）の一般手順は [production-migration-plan.md](production-migration-plan.md)。
  本書の手順はその一般手順に沿って実施する。
- 最初の本番環境では 2026-12-12 に切り替え済みである
  （[history.md](history.md)、実施記録は production-migration-plan.md）。
  本書は未移行の環境、切り戻し後の再移行、移行内容の確認のために残す。
  「本番未デプロイ」前提の記述はもう当てはまらない。

## 互換性の要点

変わらないもの:

- DB: マイグレーション 001〜009 は既存 DB と互換。既存の
  SQLite ファイルをそのまま使い続けられる（変換・ダンプ・リストア不要）。
  テーブル名（`trusted_guilds` 等）やボタン customId などの永続化された
  識別子も保持しているため、既存メッセージのボタンもそのまま効く。
- 環境変数: 正の名前は `NIGHTCALM_*` で、旧名 `P1228_*` は現在は
  読まれない。既存の環境ファイルは切り替え前に `NIGHTCALM_*` へ
  改名すること（対応表は後述。改名しないとトークン未設定として
  Bot が起動しない）。
- Bot の表示名・ウォッチング文言・利用者向け文面、コマンド名。
- 外部サービス: VOICEVOX、llama-server、whisper、Yanagi サイト API の
  接続先と設定名（改名していないものはそのまま）。補助サービス自体は
  本移行の影響を受けない。

変わるもの（詳細は「挙動の差分」節）:

- アクセス制御が許可ギルドリスト方式になり、許可リストの設定が必須。
- `/owner` サブコマンドの再編、`/debug-admin` と `/features` の廃止、
  管理操作は運営役職の格付けで判定する（表示制限は付けない）。
  コマンド定義は合計38件（星燈19＋影縫11＋読み上げ8）。
- ログが構造化 JSON Lines に統一される。
- 設定値の検証が厳格になり、従来黙って通っていた不正値で
  起動に失敗する場合がある。
- 招待リンクの表示制限、ゲームの無操作期限、辞書の置換方式など、
  利用者から見える小さな挙動変更がある。

## 最重要: 許可リスト（NIGHTCALM_ALLOWED_GUILD_IDS）の設定

nightcalm は**非公開 Bot** であり、許可リストに入ったギルドでのみ
動作する。許可は次の和集合で決まる:

- 環境変数 `NIGHTCALM_ALLOWED_GUILD_IDS`（カンマ区切りのギルド ID
  一覧。旧名 `NIGHTCALM_TRUSTED_GUILD_IDS` もフォールバックで読む。
  `P1228_*` 形式の旧名は存在しない）
- DB の `trusted_guilds` テーブル（旧 `/owner trust-add` で追加した
  行はそのまま許可として引き継がれる。`/owner allow-add` の追加先も
  同じテーブル）

> **警告: 切り替え前に、Bot が参加している全ギルドのうち残したい
> ものをすべて `NIGHTCALM_ALLOWED_GUILD_IDS` に設定すること。**
> 設定し忘れたギルドからは、起動直後の走査（GuildCreate 時と
> 60秒ごとの定期走査）で全 Bot が退出し、インタラクションも
> 「このBotは非公開です」と拒否される。許可リストが空
> （環境変数も DB も空）なら全ギルドから退出する。
> 退出後は Bot がいないため `/owner` でも追加できない。復旧は
> 環境変数を設定して再起動し、Bot を再招待する必要がある。

旧版では常に信頼するギルドの ID がコードに埋め込まれていた。
そのギルドを含め、運用対象ギルドをすべて列挙すること。
DB 側の許可行だけに頼る運用も可能だが、移行時は環境変数へ
明示するのが安全である（DB を取り違えた場合の保険になる）。

ログの読み方に注意: `allowlist_empty` 警告は2か所から出る。
起動直後（service が `nightcalm`）のものは「環境変数が未設定」の
早期警告で、DB に許可行があれば退出はしない。各 Bot の runtime
（service が Bot ID）から出るものは「環境変数も DB も空」を意味し、
こちらが出たら直ちに停止して設定を直すこと。

旧 premium 環境変数（`NIGHTCALM_PREMIUM_GUILDS` /
`P1228_PREMIUM_GUILDS` / `P1228_PUBLIC_PREMIUM_GUILDS`）は廃止され、
読まれない。許可ギルドでは /ai・読み上げに日次クォータは無い。
環境ファイルに残っていても害はないが、削除してよい。

## 環境変数の対応表

正の名前は `NIGHTCALM_*`。旧名 `P1228_*` は読まれないため、切り替え前に
必ず改名すること（値はそのまま流用できる）。例外として
`NIGHTCALM_ALLOWED_GUILD_IDS` の旧名 `NIGHTCALM_TRUSTED_GUILD_IDS` だけは
今も読める（両方ある場合は正の名前が優先）。空文字・空白のみの値は
「未設定」として扱われる。
既定値と意味の詳細は [../README.md](../README.md) の設定表が正。

| 正の名前                            | 旧名（改名前）                  | 移行時の扱い                   |
| ----------------------------------- | ------------------------------- | ------------------------------ |
| `NIGHTCALM_GENERAL_TOKEN`           | `P1228_GENERAL_TOKEN`           | そのまま流用可                 |
| `NIGHTCALM_BACKSTAGE_TOKEN`         | `P1228_BACKSTAGE_TOKEN`         | そのまま流用可                 |
| `NIGHTCALM_TSUYU_TOKEN`             | `P1228_TSUYU_TOKEN`             | そのまま流用可                 |
| `NIGHTCALM_READ_ALOUD_A_TOKEN`      | `P1228_READ_ALOUD_A_TOKEN`      | そのまま流用可                 |
| `NIGHTCALM_READ_ALOUD_B_TOKEN`      | `P1228_READ_ALOUD_B_TOKEN`      | そのまま流用可                 |
| `NIGHTCALM_ALLOWED_GUILD_IDS`       | `NIGHTCALM_TRUSTED_GUILD_IDS`   | **新規追加が必須**（上記参照） |
| `NIGHTCALM_OWNER_USER_ID`           | `P1228_OWNER_USER_ID`           | そのまま流用可                 |
| `NIGHTCALM_OPS_WEBHOOK_URL`         | `P1228_OPS_WEBHOOK_URL`         | そのまま流用可                 |
| `NIGHTCALM_ALERT_WEBHOOK_URL`       | `P1228_ALERT_WEBHOOK_URL`       | そのまま流用可                 |
| `NIGHTCALM_LOG_LEVEL`               | `P1228_LOG_LEVEL`               | そのまま流用可                 |
| `NIGHTCALM_DB_PATH`                 | `P1228_DB_PATH`                 | 既存 DB ファイルを指すこと     |
| `NIGHTCALM_AUDIO_CACHE_DIR`         | `P1228_AUDIO_CACHE_DIR`         | 再生成可能。書き込み可否を確認 |
| `NIGHTCALM_AUDIO_CACHE_MAX_MB`      | `P1228_AUDIO_CACHE_MAX_MB`      | 整数検証に注意（下記）         |
| `NIGHTCALM_AUDIO_CACHE_TTL_HOURS`   | `P1228_AUDIO_CACHE_TTL_HOURS`   | 整数検証に注意（下記）         |
| `NIGHTCALM_STT_BASE_URL`            | `P1228_STT_BASE_URL`            | そのまま流用可                 |
| `NIGHTCALM_STT_LANGUAGE`            | `P1228_STT_LANGUAGE`            | 言語コード形式を確認           |
| `NIGHTCALM_TSUYU_NOTIFY_CHANNEL_ID` | `P1228_TSUYU_NOTIFY_CHANNEL_ID` | そのまま流用可                 |
| `NIGHTCALM_TSUYU_POLL_SECONDS`      | `P1228_TSUYU_POLL_SECONDS`      | 整数検証に注意（下記）         |
| `VOICEVOX_BASE_URL`                 | （改名なし）                    | そのまま                       |
| `LLAMA_BASE_URL`                    | （改名なし）                    | そのまま                       |
| `YANAGI_API_BASE_URL`               | （改名なし）                    | そのまま                       |
| `YANAGI_INTEGRATION_SECRET`         | （改名なし）                    | そのまま                       |
| `YANAGI_HEARTBEAT_SECRET`           | （新規）                        | heartbeat用。連携シークレットとは別値 |
| （廃止）premium 系3変数             | `NIGHTCALM_PREMIUM_GUILDS` ほか | 読まれない。削除してよい       |

### 設定検証の厳格化（移行前に潰すこと）

不正値は、実際に読んだ環境変数名を明示して起動時例外になる。
旧版で黙って通っていた次のような値は移行前に直すこと:

- 数値は10進整数のみ（`1e3`、`0x10`、小数、負数は不可）。
  上限は音声キャッシュ 1048576 MB、TTL 8760 時間、
  ポーリング間隔 86400 秒で、いずれも1以上。
- URL は `http://` / `https://` のみ。ユーザー情報
  （`user:password@`）とフラグメント（`#` 以降）は不可。
  クエリ文字列は Webhook URL でのみ許可され、ベース URL
  （VOICEVOX / llama / STT / サイト API）では不可。
- Discord の ID は17〜20桁の数字。許可リストはカンマ区切りで、
  区切りだけ（空のリスト）は不可。`/owner` のギルド ID 引数も
  17〜20桁のみ受け付ける。
- `NIGHTCALM_LOG_LEVEL` は `debug` / `info` / `warn` / `error` のみ。
- 同じトークンを複数の Bot に設定すると起動時例外
  （`duplicate_bot_token`）。起動引数は Bot ID 1つか `all` のみで、
  余分な引数は例外になる。
- トークン未設定の Bot は警告ではなく `bot_skipped_missing_token`
  ログを出してスキップされる。起動できる Bot が1つもなければ
  終了コード0で正常終了するため、systemd では「起動したが何も
  動いていない」状態になり得る。トークンの有無は必ず確認すること。

## 挙動の差分（利用者・運用から見えるもの）

| 項目               | 旧版                                          | nightcalm                                         |
| ------------------ | --------------------------------------------- | ------------------------------------------------- |
| 参加ギルド         | 信頼／未信頼の二値、未信頼でも動作            | 許可ギルドのみ。未許可からは全 Bot が退出         |
| 機能ゲート・quota  | `/features`、premium 日次クォータあり         | 廃止。許可ギルドでは全機能有効                    |
| `/owner`           | `trust-add` 等                                | `allow-add` 等へ再編（6サブコマンド）             |
| 管理コマンド表示   | 全員に見える                                  | 全員に見える（実行は運営役職の格付けで判定）      |
| ログ               | `[exec]` テキスト混在                         | 全て構造化 JSON Lines（下記）                     |
| 招待リンク表示     | `/invite stats user:X` で他人のリンクも見えた | 本人と管理者のみ表示。招待作成は本人の権限を確認  |
| ゲーム期限         | 開始から120秒                                 | 無操作120秒（操作のたびに延長）                   |
| 読み上げ辞書       | 置換結果へ後続エントリが連鎖適用              | 最長一致の1パス。連鎖に依存した辞書は結果が変わる |
| 読み上げ DM 実行   | （明示拒否なし）                              | DM 実行を明示拒否                                 |
| 文字起こし         | 他 Bot の発言も拾う場合があった               | 他 Bot の発言は除外。メンション無効化・長文分割   |
| 未知ボタン         | 応答する場合があった                          | 応答しない（他 Bot のパネルと断定しないため）     |
| DB ジャーナル      | WAL 化失敗でも無言で劣化継続                  | WAL 必須。化できない環境では起動失敗              |
| 一括起動時の失敗   | 1体の失敗で後続が起動しない                   | 他 Bot は起動継続。全滅時のみ終了コード1          |
| サイト通知カーソル | 巻き戻りで通知が止まる場合があった            | 後退せず、巻き戻り時は既存分を通知せず合わせ直す  |

辞書の連鎖置換に依存した登録（置換結果をさらに置換させる使い方）を
している場合は、切り替え前に辞書を見直すこと。データ自体は
変換不要で、そのまま残る。

## ログ形式の変更

旧版のコマンド実行ログは `[exec] ... cmd=... result=ok` という
プレーンテキスト形式だった。nightcalm では全ログが構造化 JSON
Lines に統一され、コマンド実行は `event="command_executed"` の
JSON として出る（サブコマンド・所要時間 `duration_ms`・結末
`result`（`ok` / `denied` / `silent` / `error`）つき）。

- `[exec]` 行をパースしている外部ツール（集計スクリプト等）が
  あれば、`command_executed` イベントの JSON パースへ移行すること。
- WARN/ERROR は stderr、DEBUG/INFO は stdout に出る。journald
  経由の閲覧（`journalctl -u nightcalm@<bot>`）では両方が見える。
- ログ量は減る: プレゼンス更新は DEBUG 化され、継続障害の警告は
  初回のみ WARN になる。詳細が要る調査時は `NIGHTCALM_LOG_LEVEL=debug`。
- 管理操作は `event="admin_action"` に監査記録が残る。
- 起動確認に使うイベント: `bot_ready`（ログイン完了）、
  `application_commands_synced`（`count` が登録コマンド数）、
  月結は `site_integration_enabled`。

## 手順

全体の進め方（並行配置、dry-run、監視期間、切り戻し判断）は
[production-migration-plan.md](production-migration-plan.md) に従い、
ここでは旧版固有の確認点を手順に落とす。

### 1. 棚卸しとスナップショット

1. Bot が参加している全ギルド、DB の `trusted_guilds` /
   `blocked_guilds` の行、環境ファイルの変数一覧を記録する。
   許可リストに入れるギルドをこの時点で確定させる。
2. SQLite DB の整合性の取れたコピー
   （`sqlite3 <db> ".backup <snapshot>/copy.db"`）、環境ファイル一式、
   現行 systemd ユニット定義を保存する。環境ファイルはトークンを
   含むため保管場所と権限に注意する。
3. 旧コード・旧ユニット・旧環境ファイルは、検証が終わるまで
   削除・変更しない。これがそのまま切り戻し手段になる。

### 2. 並行配置してビルド・検証する（本番に影響しない）

1. 旧配置とは別ディレクトリ（テンプレートユニット
   [deploy/nightcalm@.service](../deploy/nightcalm@.service) の想定は
   `/opt/nightcalm`）へ配置し、Node.js 22 以上で
   `npm ci && npm run check` を通す。
2. トークンを渡さずに設定検証だけ行う: 切り替え用環境ファイルを
   読み込んで起動すると、設定値の検証エラーはここで表面化する
   （トークン未設定の Bot はスキップされ、DB は開かれない）。
   実トークンでの二重接続は禁止（コマンド登録や応答が二重になる）。
3. DB コピーで開けることを確認する: スナップショットのコピーを
   指して新コードで開き、integrity・主要テーブル行数・ポイント合計が
   記録と一致すること、マイグレーションが再実行されないことを見る。
   このとき WAL 化が通ることも確認できる（コピーの置き場所が
   書き込み可能なこと）。
4. DB の置き場所の条件を確認する: WAL 必須のため、DB ファイル
   だけでなく同ディレクトリへ `-wal` / `-shm` ファイルを作成できる
   書き込み権限がサービス実行ユーザーに必要。読み取り専用
   ファイルシステムや WAL が使えない置き場所では起動に失敗する。

### 3. 環境ファイルを用意する

1. `/etc/nightcalm/common.env`（共通設定）と
   `/etc/nightcalm/<bot>.env`（Bot ごとのトークン）を用意する。
   `<bot>` は `general` / `backstage` / `tsuyu` / `read_aloud_a` /
   `read_aloud_b`。ファイル権限は旧環境ファイルと同等に絞る。
2. 既存の内容は、変数名を旧名 `P1228_*` から `NIGHTCALM_*` へ
   改名して流用する。旧名は読まれないため、改名は切り替え前に必須。
3. **`NIGHTCALM_ALLOWED_GUILD_IDS` を追加する**（手順1で確定した
   全ギルドを列挙）。旧 premium 変数は削除してよい。
4. DB パスの連続性を確認する。推奨は `NIGHTCALM_DB_PATH`
   を既存 DB ファイルのパスに設定し、ファイルを
   動かさないこと。移動する場合は Bot 停止中に行い、5プロセス
   すべてが同じファイルを指すことを確認する。設定値が指すファイルの
   実在とサイズを切り替え前に必ず見ること（空の新規 DB を作ると
   全データが消えたように見える）。
5. 音声キャッシュは再生成可能なため移行しなくてよいが、
   書き込み可能なパスを指していることは確認する。
6. テンプレートユニットの書き込み可能パス（`StateDirectory` の
   `/var/lib/nightcalm`）が、実際の DB・音声キャッシュの置き場所を
   カバーしているか確認する。既存パスを使い続ける場合は、
   drop-in の `ReadWritePaths` と実行ユーザー（`User=`）を合わせる。
   `systemctl daemon-reload` と `systemd-analyze verify` を通し、
   まだ enable しない。

### 4. Bot を1台ずつ切り替える

Bot ごとに、旧プロセス停止 → 新プロセス起動 → 確認、の順で進める。
同じ Bot の旧・新プロセスを同時に走らせないこと
（コマンド登録やイベント処理が二重になる）。

```sh
systemctl stop <旧ユニット>            # 旧ユニット名は実環境に合わせる
systemctl enable --now nightcalm@<bot>
journalctl -u nightcalm@<bot> -f       # 起動ログを確認
```

各 Bot の確認項目:

- `bot_ready` が出ていること。出ていない場合は
  `bot_skipped_missing_token`（トークン未設定でスキップ）や
  設定検証エラー、`duplicate_bot_token` が出ていないか見る。
  スキップ時は終了コード0で終わるため、ユニットの成否だけでは
  分からない。
- runtime 側の `allowlist_empty`（service が Bot ID）が出ていないこと。
  出ていたら直ちに停止して切り戻し、許可リストを直す。
- `application_commands_synced` の `count` が期待どおりであること:

  | Bot                    | 期待されるコマンド数                                   |
  | ---------------------- | ------------------------------------------------------ |
  | 星燈（general）        | グローバル19件                                         |
  | 影縫（backstage）      | 11件                                                   |
  | 月結（tsuyu）          | 0件（コマンドなし。`site_integration_enabled` を確認） |
  | 言ノ葉（read_aloud_a） | 8件                                                    |
  | 紡言（read_aloud_b）   | 8件                                                    |

- Bot の表示名・ウォッチング文言が従来どおりであること。
- 代表的な操作が従来どおり動くこと（例: 星燈のポイント照会と
  `/owner guilds`、影縫のログ出力と管理コマンドの権限判定、
  月結の通知、読み上げの参加・発話・辞書適用）。

1台の確認が終わってから次の Bot に進む。問題が出たらその Bot だけ
切り戻し（後述）、原因を切り分けてから再開する。

### 5. 全台切り替え後の確認

1. 5台すべてが `nightcalm@*` で稼働し、旧ユニットがすべて
   停止していること。再起動時の二重接続を防ぐため、旧 Bot ユニットは
   無効化する（`systemctl disable <旧ユニット>`）。ユニットファイルと
   旧コードの削除は、安定確認後（目安1週間）に別作業として判断する。
2. `/owner guilds` で許可・ブラックリスト・参加中ギルドの一覧が
   想定どおりであること。運用レポートのタイトルが
   `[nightcalm] アクセス制御レポート` になっていること
   （Webhook 通知先は従来どおり）。
3. 停止・再起動で正常終了すること
   （`systemctl restart nightcalm@general` 等で、SIGTERM 後に
   タイマー停止・クライアント破棄・DB クローズを経て終了し、
   `TimeoutStopSec=30` 内に収まること）。
4. 監視と後片付けは
   [production-migration-plan.md](production-migration-plan.md) の
   切替後手順に従う。

### 6. 環境変数の改名（切り替え前に必須）

環境ファイルの `P1228_*` は、切り替え前にすべて `NIGHTCALM_*` へ
書き換える。旧名フォールバックは廃止済みで、旧名のままでは
トークン未設定として Bot が起動しない。切り戻し可能性を残したい間は、
旧名も併記しておくと旧コードがそのまま読める（新コードは旧名を
無視するため、併記しても影響はない）。

## 切り戻し（ロールバック）

検証が終わるまで旧コード・旧ユニット・旧環境ファイルは無変更で
残すため、切り戻しは Bot 単位で次のとおり行える。

```sh
systemctl stop nightcalm@<bot>
systemctl start <旧ユニット>           # 旧ユニット名は実環境に合わせる
```

- DB は同一ファイルを共有しており、スキーマ変更もないため、
  切り戻しに伴うデータ変換は不要。nightcalm 稼働中に書かれた
  データも旧コードからそのまま読める。WAL ファイル（`-wal` / `-shm`）
  が残っていても旧コードは同じ DB を開けるが、切り戻し前に新プロセスが
  正常終了し、DB がクローズされていることを確認すること。
- 環境ファイルに旧名も併記していれば、旧コードがそのまま読める。
  旧名を消してある場合は、切り戻し時に旧名を戻すこと
  （許可リスト変数は旧コードでは不要で、無視される）。
- DB ファイルを移動した場合は、旧環境ファイルの `P1228_DB_PATH` が
  移動後のパスを指すよう合わせるか、ファイルを元の場所へ戻すこと。
- Bot が既にギルドから退出してしまった場合のみ、切り戻しでも
  参加状態は戻らない。再招待が必要になる。これを避けるため
  許可リストの事前確認を必須とする。
- コマンド定義は起動時に再登録されるため、切り戻し後は旧版の
  定義に戻る。利用者側の作業は不要。
