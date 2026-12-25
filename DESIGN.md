# nightcalm 設計

nightcalm は、Discord Bot スイート nightcalm（星燈 / 影縫 / 月結 / 言ノ葉 /
紡言 の5体）を、機能パリティを保ったまま再設計・再構築したものである。
本書は nightcalm の監査結果、採用した設計判断とその代替案、パリティ維持の
方針を記録する。現在の構成は `src/` の TypeScript 104ファイル＋
マイグレーション SQL 9ファイル（001〜009）、コマンド定義38件
（星燈19＋影縫11＋読み上げ8）、テストは39ファイル・380件である。
管理操作の判定は運営役職の格付け（設定変更は近侍・月主、日常対応は
夜衛以上など）で行い、コマンドの表示制限は付けていない。埋め込みの色は
`src/platform/embed-style.ts` の共通定義（`EMBED_COLORS`）へ統一した。

使い方と設定は [README.md](README.md)、経緯の概要は
[docs/history.md](docs/history.md)、移行手順は
[docs/migration-from-p1228.md](docs/migration-from-p1228.md)、
2026-12-13 の全コード書き直しの記録は [REWRITE.md](REWRITE.md) を参照。

## 1. nightcalm の監査結果

nightcalm は Phase 1〜6 のモジュラーモノリス移行を経ており（テスト238件、
出力パリティ差分ゼロ）、土台は健全だった。一方で、次の問題が残っていた。

### 1.1 エントリポイントの肥大化

起動処理が if / else の分岐の羅列で、Bot ごとの起動手順が手続き的に
並んでいた。ログも構造化ログ基盤があるにもかかわらず `console.log` が
混在し、起動失敗・スキップの理由が機械可読でなかった。

### 1.2 レイヤー間の逆依存

- `platform` の config が `domains/trust` の環境変数パーサーに依存して
  おり、基盤層からドメイン層への逆向き依存があった。
- health が presence の型に依存しており、基盤層が機能層を知っていた。
- database の集約モジュール（aggregator）がドメインモジュールを
  import しており、永続化とドメインの境界が曖昧だった。

境界を守る仕組みがなく、依存の向きは規約頼みだった。

### 1.3 信頼ギルド ID のハードコード

常に信頼するギルドの ID がコードに埋め込まれていた。公開リポジトリ化の
障害になるだけでなく、運用上も変更に再デプロイが必要だった。

### 1.4 設定検証の欠如

環境変数は読むだけで検証がなかった。URL の形式不正、ID の桁数違い、
数値の範囲外（負数や桁違い）が、起動時ではなく実行時の分かりにくい
エラーとして現れていた。

### 1.5 正常終了（graceful shutdown）の欠如

シグナルハンドリングがなく、systemd の停止や再起動のたびにプロセスが
即時終了していた。タイマーの停止、ボイスチャンネルからの退出、
Discord クライアントの破棄、DB のクローズがいずれも保証されなかった。

### 1.6 ドキュメントと名称の陳腐化

README が現行構成に追随しておらず、旧来の名称（`seitou-shared`、
`SeitouDeps`、`StarSettings`、`P1228EventMap` など）がコード内に
残っていた。プロジェクト名そのものも、実態を表さない旧名のままだった。

## 2. 設計判断

### 2.1 技術スタック: TypeScript / Node.js / discord.js / better-sqlite3 を維持

- 採用: TypeScript、Node.js 22 以上、discord.js 14、better-sqlite3、
  @discordjs/voice、Opus コーデックは純 JS 実装の opusscript。
  nightcalm と同じ構成から opus のみ差し替えた（下記）。
- 代替案: Bun への移行。起動速度や単一バイナリ化の魅力はあるが、
  音声まわりのネイティブ依存（暗号化、DAVE 等）と
  better-sqlite3 のネイティブモジュールが Bun 上で安定動作するかは
  検証コストが高く、パリティ維持が最優先の再構築で同時に
  ランタイムを変えるのはリスクに見合わないと判断した。
- 単一 SQLite DB を5プロセスで共有する方式も維持する。規模に対して
  十分であり、DB 互換性（後述）をそのまま活かせる。
- 依存関係の脆弱性対応（2026-12-12）: Dependabot 警告26件
  （critical 1 / high 21 / moderate 4）は全て `@discordjs/opus` の
  インストール時依存 `@discordjs/node-pre-gyp` 経由の `tar@6.2.1`
  （25件）と `glob@7.2.3`（1件）だった。Bot 本体はどちらも
  import せず、到達経路は `npm install` 時に opus の prebuild
  tarball を展開する場面のみ。まず `overrides` で `tar@^7.5.21` /
  `rimraf@^6.0.0`（glob 14 を引く）に差し替え22件まで減らしたが、
  残る22件（high 21 / moderate 1、全て tar）は修正版が tar 8 系
  のみで、tar 8 は node-pre-gyp のストリーム展開 API と互換が無く
  （実測で install 失敗）解消できなかった。そこで opus 自体を
  ネイティブ実装 `@discordjs/opus@^0.11.0` から純 JS 実装
  `opusscript@0.0.8`（exact pin）に置き換え、`overrides` も
  撤去した。符号化（@discordjs/voice の読み上げ再生）と復号
  （transcribe.ts の文字起こし）はどちらも prism-media の
  `opus.Encoder` / `opus.Decoder` 経由で、prism-media が実行時に
  実装を選ぶ（@discordjs/opus → node-opus → opusscript の順）ため
  コード変更は不要。結果、lockfile のパッケージ数は152→106に
  減り、OSV API による全パッケージ監査は22件→0件になった。
  注意: prism-media は @discordjs/opus を optional peer として
  宣言しているが、lockfile から外した後は `npm install` でも
  再追加されないことを確認済み。逆に誰かが @discordjs/opus を
  入れると prism-media がそちらを優先し、tar の警告も戻る。
  - トレードオフ: opusscript は Emscripten 生成の純 JS で、
    ネイティブ版より CPU を使う。実測（48kHz ステレオ10秒、
    prism-media 経由）で符号化約310〜370ms・復号約50〜130ms、
    合計でもリアルタイム比約4%で、読み上げ Bot 2台の規模では
    問題にならない。往復変換の正しさは tests/opus-codec.test.ts で
    固定した。一方 opusscript は更新が止まっており、将来の
    Node.js で壊れた場合は exact pin のままでは追随できない。
    代わりに opus のネイティブビルド（node-pre-gyp 経由の
    prebuild 取得、python / make 等）は不要になった。
    ネイティブ依存は better-sqlite3（通常は prebuild 取得）のみ
    残る。
  - 戻し方: `npm install @discordjs/opus@^0.11.0` して
    opusscript を外せば、prism-media が自動でネイティブ版を
    優先する（コード変更不要）。ただし上流（@discordjs/opus /
    node-pre-gyp）が tar を更新するまでは Dependabot 警告が
    戻るため、その場合は `overrides` の再追加も検討する。
  - CI の audit 閾値は、警告0件を受けて
    `npm audit --audit-level=high` へ引き上げた（2026-12-12、
    アクセス制御簡素化と同時）。medium 以下は引き続き
    Dependabot 週次 PR で追跡する。

### 2.2 構成: モジュラーモノリスを維持（マイクロサービス化しない）

- 採用: 1コードベース、Bot ごとに1プロセス（systemd テンプレート
  ユニット）。共有 DB と共有コード（アクセス制御、読み上げエンジン等）を
  そのまま共有する。
- 代替案: Bot ごとの独立サービス／独立リポジトリ化。デプロイ単位は
  分かれるが、共有ロジックの重複か内部パッケージの版管理が発生し、
  運用者1人の規模ではコストが上回る。

### 2.3 レイヤー分割と境界の機械的検査

- 採用: `platform`（基盤）/ `domains`（Discord 非依存ロジック）/
  `features`（横断機能）/ `surfaces`（Discord に面する層）/
  `app`（composition root）のレイヤー分割。依存の向きは
  `scripts/check-boundaries.mjs` で検査し、CI でも実行する。
  監査で見つかった逆依存（config → trust の env パーサー、
  health → presence の型、database aggregator → ドメイン）は
  いずれも解消した。
- 代替案: npm workspaces 等によるパッケージ分割／モノレポ化。
  境界はより強固になるが、ビルド・型解決・デプロイの複雑さが増す。
  現規模では import 検査スクリプトで十分と判断した。
- エントリポイントは `src/app/main.ts` のデータ駆動レジストリ
  （`BOT_STARTERS`）に集約し、`src/index.ts` は薄い入口シムとした。
  Bot の追加・起動手順の変更はレジストリへの登録で完結する。
  起動ログは構造化ログに統一した。

### 2.4 永続化: Store アクセサは platform/database に置く

- 採用: 全テーブルのアクセサと Store を `src/platform/database/` に
  集約する。ドメイン層は Store のインターフェース経由で永続化に触れる。
- 代替案: ドメインごとの永続化（domain-owned persistence）。
  理想形ではあるが、テーブルが複数ドメインにまたがる現行スキーマでは
  移行量が大きく、パリティリスクが高い。境界検査で逆依存を防いだ上で
  集約を維持し、将来の分割余地を残す。

### 2.5 設定: 環境変数の改名と旧名フォールバック

- 採用: 正の名前を `NIGHTCALM_*` とする。当初は改名した全変数について
  旧名 `P1228_*` をフォールバックとして読んだが、移行完了後に廃止し、
  現在は読まない（旧名のままではトークン未設定として起動しない）。
  許可ギルド一覧だけは旧名 `NIGHTCALM_TRUSTED_GUILD_IDS` を今も読む。
  改名していない外部サービス系
  （`VOICEVOX_BASE_URL`、`LLAMA_BASE_URL`、`YANAGI_API_BASE_URL`、
  `YANAGI_INTEGRATION_SECRET`、`YANAGI_HEARTBEAT_SECRET`）はそのまま。
  premium 系の環境変数は 4.3 で廃止し、現在は読まれない。
- 代替案: 破壊的な一括改名。移行時に環境ファイルの書き換えが必須になり、
  切り戻し時に旧コードが新環境ファイルを読めなくなる。フォールバック
  方式なら、環境ファイルを無変更のまま切り替え・切り戻しができる。
- あわせて起動時検証を導入した。URL は http / https のみで
  ユーザー情報・フラグメント・（Webhook を除く）クエリ文字列を
  禁止し、Discord ID は17〜20桁の数字、数値には上限がある
  （音声キャッシュ 1048576 MB、TTL 8760 時間、ポーリング 86400 秒）。
  不正値は、実際に読んだ環境変数名を明示して起動失敗とする。
  トークン未設定の Bot は構造化ログを出してスキップし、起動可能な
  Bot が無ければ正常終了する。同一トークンの重複設定と不正な
  起動引数は起動前に検出して終了コード1とする。

### 2.6 信頼ギルドの環境変数化

- 採用: ハードコードされていた信頼ギルド ID を環境変数
  （カンマ区切りの snowflake 一覧、既定は空）に移した。コードから
  個人インフラ情報を除去でき、公開可否スキャン
  （`scripts/check-public.mjs`）でも担保する。その後 4.3 の
  アクセス制御簡素化で、正の名前は `NIGHTCALM_ALLOWED_GUILD_IDS`
  になり、旧名 `NIGHTCALM_TRUSTED_GUILD_IDS` はフォールバック
  として残る。
- 注意: 移行時に許可リストを設定し忘れると、Bot はそのギルドから
  退出する（4.3）。移行手順の最重要項目として
  [docs/migration-from-p1228.md](docs/migration-from-p1228.md) に
  明記した。

### 2.7 正常終了の導入

- 採用: `src/app/runtime.ts` の `BotRuntime` / `BotHandle` に終了処理を
  集約。SIGINT / SIGTERM でタイマー（ヘルスチェック、プレゼンス、
  未許可ギルドの定期スキャン、サイト通知ポーラー）を停止し、
  読み上げは全ボイス接続を退出（leaveAll）、クライアントを破棄し、
  DB を閉じる。Bot ごとの停止には10秒のタイムアウトを設け、
  2回目のシグナルは即時終了（終了コード1）。systemd ユニット側は
  `TimeoutStopSec=30` で猶予を確保する。

### 2.8 名称の整理と、永続化された識別子の保持

コード内の旧名は改めた。

| 旧                                   | 新                  |
| ------------------------------------ | ------------------- |
| `seitou-shared`                      | `surfaces/shared`   |
| `SeitouDeps`                         | `GuildDeps`         |
| `SeitouState`                        | `GuildState`        |
| `StarSettings`                       | `GuildSettings`     |
| `P1228EventMap`                      | `NightcalmEventMap` |
| ロガーの既定 service 名 `nightcalm`  | `nightcalm`         |
| 運用レポートのタイトル `[nightcalm]` | `[nightcalm]`       |

一方、永続化・外部に露出している識別子はパリティのため意図的に保持する。

- ボタン customId の `star-role:` プレフィックス
- `star_feature_actions` テーブルをはじめとする全 DB スキーマ・テーブル名
  （`trusted_guilds` 等、旧モデル由来の名前を含む）
- 利用者向けの日本語文面、Bot 表示名、ウォッチング文言
- コマンド名（現在の定義38件。廃止した2件は 4.2 / 4.3 参照）

これらを変えると、既存メッセージのボタンが効かなくなる、DB 変換が
必要になる、利用者の見た目が変わる、といった実害が出るためである。

### 2.9 型の厳格化とコードスタイル

`strict` に加え `noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、
`noImplicitOverride`、`noFallthroughCasesInSwitch`、
`noUncheckedSideEffectImports`、`forceConsistentCasingInFileNames`、`verbatimModuleSyntax` を
有効化した。`noPropertyAccessFromIndexSignature` は意図的に採用して
いない。設定パースまわりで書き換え量（churn）が大きい割に得られる
安全性が小さいためである。

コードスタイルは
[Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)
に準拠する。要点と、既存規約を優先する意図的逸脱（絵文字付き1行コメント形式・
日本語コメント、kebab-case のファイル名、env / DB / Discord 由来の
名前）は [CONTRIBUTING.md](CONTRIBUTING.md) にまとめた。機械的に
検証できる項目は `npm run check` に含まれる検証で担保する。

## 3. パリティ維持の方針

再構築の最優先事項は「利用者と運用から見て何も変わらないこと」である。

1. **テストを先に移植する。** nightcalm のテスト238件を基準（baseline）とし、
   nightcalm でも全件通過させる。その上で新規分（環境変数フォールバックと
   検証、許可ギルド一覧のパース、app レジストリと正常終了、書き直し時の
   回帰テスト）を追加し、現在は39ファイル・380件が通過している。
2. **マイグレーションは互換。** `001`〜`009` の SQL は既存 DB に
   そのまま適用できる形を保ち、DB ファイルの変換・移行作業を不要にした。
3. **文面・コマンド・識別子は不変。** 利用者向け日本語文面、コマンド名、
   Bot 表示名、永続化された識別子（2.8）は変更しない。例外は非公開化に
   伴う意図的な廃止・再編（4.2 / 4.3）のみ。
4. **設定は後方互換。** 旧名環境変数のフォールバック（2.5）により、
   既存の環境ファイルを無変更で使える。例外は信頼ギルドの環境変数化
   （2.6）のみで、これは移行手順で明示的に対応する。
5. **境界と公開可否を機械検査する。** `scripts/check-boundaries.mjs` と
   `scripts/check-public.mjs` を CI に組み込み、逆依存の再発と
   個人インフラ情報の混入を防ぐ。公開可否スキャンは現行ツリーと
   履歴（`--history`）の両方を対象とする。

## 4. ログ出力と管理・デバッグ系の最適化（2026-12-12）

再構築後の追加監査で見つかった問題と対処。

### 4.1 ログ形式

- 旧 `[exec]` プレーンテキストと JSON の二形式併存を廃止し、
  コマンド実行も `command_executed` 構造化イベントへ統一した。
  サブコマンド・interaction ID・所要時間・結末
  （ok/denied/gated/silent/error）を持ち、ボタン操作も記録する。
  dispatcher は結末を返すようになり、拒否やゲート遮断が
  「成功」と区別できる。
- `debug` レベルと `NIGHTCALM_LOG_LEVEL` フィルタを追加。
  アクセス判定・プレゼンス更新は debug に置き、通常運用（info）を
  静かに保ちつつ調査時に有効化できる。
- 予約キー（timestamp/level/service/event）の上書き事故を
  構造的に防止した（衝突フィールドは `field_<key>` へ退避）。
  実際に `event_handler_failed` が `event` フィールドで
  上書きされ、イベント名が消えていた。
- Error は name/message/stack/cause を保持して直列化し、
  循環参照・BigInt でもロガーが落ちない。伏せ字はキー名に加え
  値中の Webhook URL / Bearer / クエリ token にも適用し、
  設定検証エラーが Webhook URL をそのまま表示する経路も塞いだ。
- WARN/ERROR は stderr へ。継続障害（DB ヘルス30秒周期、
  サイト通知ポーラー、退出失敗60秒周期、プレゼンス1分周期）の
  ログ洪水は「初回 WARN・以後 DEBUG・復旧 INFO」に抑制した。

### 4.2 管理・デバッグ系

- 影縫 dispatcher が当時の信頼パイプラインを丸ごと迂回していた
  （ブラックリスト/段階3のギルドでも設定コマンドが通る）。
  表側と同じ判定を適用した。その後 4.3 で信頼モデル自体を
  許可リスト方式へ置き換えた。
- 状態変更する管理・オーナー操作を `admin_action` 監査イベント
  として記録する（実行者・対象・結果。自由入力は記録しない）。
- 破壊的操作（blacklist-add / allow-remove）に確認ボタンを追加。
  ロールパネル削除は登録済みパネル以外を消せないようにし、
  タイトルのメンション通知を抑制した。
- 一覧出力の Discord 上限超過（game-logs の Embed 説明、
  vc-auto list、ログ Embed 等の無言切り捨て）を共通の切り詰め
  ヘルパーで解消した。
- 管理専用コマンド（影縫11件と `/role-panel`）に
  `default_member_permissions`（ManageGuild）を付け、一般メンバー
  から隠した。`/owner`（管理権限なしギルドでも使う）には付けない。
- `/owner status` と `/ping` の診断情報を追加した。
- ハニーポット `/debug-admin` を廃止した（2026-12-12）。Bot を
  非公開化する方針のため、未信頼ギルド向けの罠コマンドは不要に
  なった。コマンド定義は38件から37件になった。濫用イベント種別
  `honeypot` と運営通報種別も削除した（過去のスコア自体は DB に
  残る）。信頼モデル全体（機能ゲート・濫用段階・premium）の
  簡素化は、その後 4.3 で実施した。

### 4.3 アクセス制御の簡素化: 非公開 Bot の許可ギルドリスト方式（2026-12-12）

Bot を非公開化する方針に合わせ、信頼モデル全体を許可リスト方式へ
置き換えた。ドメインは `domains/trust` から `domains/access` へ改名。

- 変更前: 信頼済み／未信頼（監視下）の二値。未信頼ギルドでは
  機能ゲート（デフォルト OFF、`/features` で ON）、濫用スコアと
  段階（タールピット・機能全停止）、レート検知、premium
  許可リストと日次クォータ（/ai 20回/日、読み上げ5000字/日）、
  応答へのギルド指紋、`/features integration` カナリアが働き、
  自動退出はブラックリスト登録時のみだった。
- 変更後: 許可ギルドでのみ動作する。許可は設定の許可リスト
  （正: `NIGHTCALM_ALLOWED_GUILD_IDS`、旧名
  `NIGHTCALM_TRUSTED_GUILD_IDS` はフォールバック）と、DB の
  `trusted_guilds` テーブル（旧 `/owner trust-add` の行をそのまま
  引き継ぐ）の和集合。許可ギルドでは全機能が有効で、ゲート・
  クォータ・指紋・スコア記録は無い。資源保護（/ai 同時実行1件、
  読み上げキュー上限・本文長上限）は維持する。
- 許可されていないギルドからは全 Bot が退出する（GuildCreate 時＋
  READY 後60秒ごとの走査。`domains/access/guild-guard.ts`）。
  インタラクションは星燈・影縫・読み上げとも
  「このBotは非公開です。このサーバーでは利用できません。」と
  ephemeral で拒否して退出を試みる。影縫の自動処理と招待追跡も
  許可ギルドでのみ動く。退出時は運営通報（種別
  `unknown_guild_left` / `blocked_guild_left`）を送る。
- 空の許可リスト（設定も DB も空）は安全側の既定動作として
  全ギルドから退出する。設定漏れに気づけるよう、起動時に
  `allowlist_empty` 警告を出す（main と各 Bot の runtime）。
  この状態では `/owner` も使えない（退出が先）ため、復旧は
  環境変数を設定して再起動する。
- ブラックリストは維持する。DB 許可追加分より優先し、解除すれば
  許可に戻る（許可行は残す）。設定の許可ギルドは登録自体を拒否し、
  万一 `blocked_guilds` に行があっても退出しない。
  `/owner` だけは許可状態によらずオーナーが実行できる
  （退出前の競合で allow-add できるように）。ただし
  ブラックリスト登録中ギルドでは無応答で退出する。
- `/owner` サブコマンドは再編した: `status` / `allow-add` /
  `allow-remove` / `blacklist-add` / `blacklist-remove` /
  `guilds`（許可・ブラックリスト・参加中未許可の一覧）の6件。
  旧 `trust-add` / `trust-remove` は改名、`untrusted-list` /
  `scores` は廃止。コマンド定義は合計37件→36件
  （星燈17＋影縫11＋読み上げ8。ギルド専用 `/features` 1件を削除。
  星燈・影縫・読み上げの登録件数自体は不変）。
- 削除したもの: 機能ゲート、`/features` とカナリア、濫用スコア・
  段階・タールピット・レート記録、premium クォータと
  `NIGHTCALM_PREMIUM_GUILDS` 系環境変数、ギルド指紋、運営通報の
  旧種別（canary / forbidden / rate / disabled_premium /
  quota_spam / stage_up / guild_joined）。
  `GuildSettings` は一般設定（ゲーム・チケット・ログ等）で使うため
  `platform/guild-settings.ts` へ移して維持した
  （`features.enabled` キーは読み書きされなくなる）。
- DB: マイグレーション 001〜008 は互換のまま。
  `abuse_scores` / `premium_usage` と `guild_feature_settings` の
  `features.enabled` 行は未使用になるが、破壊的マイグレーションは
  行わない（手動削除は将来の判断）。テーブル名 `trusted_guilds` も
  互換のため保持する。
- テストは当時 `tests/trust-model.test.ts`（28件）を
  `tests/access-model.test.ts`（17件）へ置き換え、全体は
  263件→252件になった。減分は廃止機能（ゲート・スコア・premium・
  指紋・カナリア）のテストであり、水増しはしていない。その後の
  全コード書き直しで回帰テストを追加し、現在は341件である
  （[REWRITE.md](REWRITE.md)）。

## 5. 全コード書き直し（2026-12-13）

2026-12-13 に全コードの監査と書き直しを行った。主な発見は、DB
書き込み取引が deferred で `SQLITE_BUSY_SNAPSHOT` になり得たこと、
メンション注入経路、他人の専用招待リンク開示、競合による二重作成、
読み上げキューの停止などである。修正内容・意図的な挙動変更・検証
結果は [REWRITE.md](REWRITE.md) に記録した。要点のみ挙げる。

- 全書き込み取引を `BEGIN IMMEDIATE`（`writeTransaction`）へ統一し、
  pragma 順序と WAL 失敗の明示エラー化を行った。
- ギルド/チャンネル単位の直列化（KeyedMutex）と、全再投稿経路への
  メンション抑制を導入した。
- 外部 fetch（サイト通知 / STT / VOICEVOX）にタイムアウト・
  サイズ上限・スキーム検証を入れた。
- DB スキーマとマイグレーション 001〜008、env 名、コマンド名・
  オプション・登録順序、systemd ユニット形式は変更していない。
- `src/` は責務分割により TypeScript 83ファイルから97ファイルに
  なり、回帰テスト4ファイル・88件を追加した（合計341件）。

## 6. 残課題

- 未使用の DB テーブル（`abuse_scores` / `premium_usage` 等）と
  `features.enabled` 行の整理は、破壊的マイグレーションを伴うため
  将来の判断とする。
- `NIGHTCALM_ALERT_WEBHOOK_URL` は読み込みと検証のみで、送信する
  機能はまだ無い。警告通知を実装する際に使う予約変数である。
- opusscript は更新が止まっている。将来の Node.js で壊れた場合は
  2.1 の戻し方（`@discordjs/opus` への差し戻し）か代替実装の
  検討が必要になる。
- `package.json` の `private: true` は npm 誤公開防止のため維持する。
  nightcalm はソースから実行する。
