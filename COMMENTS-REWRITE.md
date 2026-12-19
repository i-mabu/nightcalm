# nightcalm コメント文書き直し記録（2026-12-13）

作業場所は `~/workspace/rewrite-20261213/nightcalm-docs`。push・公開・本番接続は行っていない。
コード・利用者向け文面・ドキュメント本文は変更していない（例外は末尾の2点）。

## 棚卸し

対象150ファイル（src の TS 97・SQL 8、tests 36、scripts 3、build.sh / build.bat、
deploy/nightcalm@.service、.github の yml、.env.example）。

| 項目                               |                         変更前 |         変更後 |
| ---------------------------------- | -----------------------------: | -------------: |
| コメント行（行頭判定）             |                        1,374行 |        3,138行 |
| うち JSDoc 開始行                  |                          616行 |          620行 |
| ブロック継続行                     |                          652行 |        2,349行 |
| 行コメント（//）                   |                           30行 |           53行 |
| SQL コメント                       |                            0行 |           34行 |
| シェル・設定コメント               |                           76行 |           82行 |
| 本文行（枠線・記号のみの行を除く） |                          715行 |        1,889行 |
| 同一本文行の重複                   | 87種類・延べ314行（余剰227行） | **0種類・0行** |

変更前の定型表現の実測: 「○○を行います」249件、「○○で使う型定義です」119件、
「○○の処理を行います」47件、「公開APIを再exportします」48件、「○○で使う定数です」26件、
「○○を担うクラスです」14件、「失敗しても処理を続けるため、意図的に無視します」10件。
変更後はすべて0件。

書き換えたコメントは src 全体で約630件（app/domains/features 111件、platform 260件、
backstage/notify/shared 153件、general/read-aloud 107件）に、scripts・build・deploy・
CI・.env.example の調整を加えたもの。tests にはコメントが無かった。
コメントアウトされた死にコードは全範囲で0件だったため、削除したものはない。
追加したコメントは、migration SQL 8ファイルのヘッダー等34行、理由の無かった catch 5か所、
scripts 2ファイルの冒頭説明、関数呼び出し時のパラメータ名コメント1か所。

## 書き直し方針

- 形式: JSDoc は「体言止めの固有見出し（枠形式）＋常体（〜する）の説明1〜3文」。
  見出しだけで十分固有な場合のみ1行形式。行コメントの区切りも同じ枠形式。
- 内容: その宣言固有の役割・前提・制約・副作用・失敗時の挙動・null／空／0・1の意味を書く。
  型はテーブル・キー・JSON列・revision・時刻列の意味、関数は取引境界・冪等性・競合時の
  挙動・戻り値が無い場合の意味、定数は値の意味と単位、再exportは何をどこから公開するかを書く。
- 禁止: 同じ文の使い回し、識別子名の機械的言い換え（「○○を行います」「○○で使う定数です」等）、
  敬体（です・ます）。用語は「サーバー」「メンバー」に統一した
  （利用者向け表示と一致する「ユーザー用」等は維持）。
- 空 catch の理由は、その場でなぜ無視してよいかを個別に書く。

## Google TypeScript Style Guide との関係

規範は英語原文（https://google.github.io/styleguide/tsguide.html）を正とし、
日本語訳（https://qiita.com/yamoridon/items/5870f21c7a2cb966894e 、2025年8月時点の原文の
ChatGPT翻訳、CC BY 3.0）は言い回しの参考にした。訳と原文で食い違う箇所は確認されなかった。

コメント節への対応:

- JSDoc はコード利用者向けの文書、実装メモは `//` 行コメント、という使い分けに沿った。
  非JSDocのブロックコメント（`/* ... */`）は残っていない。
- 全トップレベル export の文書化は維持（check-style で 573/573）。
- `@param` は型から自明でない意味がある場合のみ（1件）。型注釈の重複は書いていない。
- 関数呼び出し時のパラメータ名コメントは、意味が読み取りにくい内部呼び出し1か所
  （`sessions.get(id, /* touch= */ true)`）に追加した。discord.js の
  `getString(name, true)` 等の必須フラグはAPIの慣習として明らかなため付けていない。
- 意図的逸脱: ガイドは「コメントを枠で囲まない」とするが、プロジェクト規約の枠形式
  （`------- ○○ -----------` 等）と日本語コメントを優先した。CONTRIBUTING.md の
  Intentional deviations にその旨を明記し、日本語訳へのリンクも併記した。
  メソッド説明の「動詞句・三人称」は、見出し（体言止め）＋常体の説明文という
  日本語向けの形に置き換えている。

## 実コードと食い違っていたコメント（コメントを実コードに合わせた主なもの）

- `loginBot`「記録を行います」→実際はトークン検証とログイン。失敗時に止めて投げ直す挙動を明記。
- `installCommandSync`「設置」→実際は Ready 時にコマンド全体を置き換える登録。空配列で既存が消える点も明記。
- `snapshotFromGuild` 等「記録」→記録せず通知用の写しを取るだけ。
- `isGuildIdLike`→17〜20桁数字の形式判定のみで、実在・許可は見ない。
- `formatGameConfigSummary`「要約」→実際の文面は保存完了メッセージ。
- `settleGame`「設定を行います」、`truncateToCodePoints` 等「切り詰めの切り詰めを行います」等の誤った定型文。
- `openTicketChannel` の `eventId` は未使用で冪等キーになっていない。
- `menuEmbed` の勝敗ポイント表記は表示専用の固定文で、実増減は精算側が決める二重管理。
- `handleGameButton` は本人確認の前にセッション期限を延長する（他メンバーの操作でも延びる）。
- 読み上げキューの上限50件は待ち行列の件数で、再生中を含めると最大51件。
- `join` は接続 Ready を待たずに戻る。設定・辞書は再生直前に解決される。
- `GENERAL_COMMAND_NAMES` は16件で `/owner` を含まず、登録JSON側（17件）と1件ずれる。
- `handleVcAutoVoice` の `settings` 引数は未使用で、直列化の内側で読み直す。
- `VoiceLogKind` の `move` は現行呼び出しでは使われていない。

## 代表例 before / after

1. `src/app/main.ts`（2定数で同一文だった）
   - before: `/** ------- Bot全体の起動と停止で使う定数です ------- */`
   - after: 見出し「BotIdごとの起動関数表」＋読み上げ2体は同じ起動関数へ BotId を渡して分ける旨／
     見出し「Bot1体あたりの停止待ち上限」＋超過時はログに残して次へ進む旨。
2. `src/app/runtime.ts` `loginBot`
   - before: `/** ------- Bot実行基盤の記録を行います ------- */`
   - after: 見出し「トークン検証とログイン」＋null・空白トークンは例外、失敗時は止めて投げ直す旨。
3. `src/platform/database/rows.ts` `BotRow`
   - before: `/** ------- データベース行で使う型定義です ------- */`（33件重複）
   - after: 見出し「bots の行」＋未取得時の空文字列、enabled の1/0の意味。
4. `src/platform/database/shared.ts` `writeTransaction`
   - before: `/** ------- データベース保存の共通処理の処理を行います ------- */`
   - after: 見出し「即時書き込み取引」＋BEGIN IMMEDIATE 相当、例外時ロールバック、境界内で完結させる旨。
5. `src/platform/database/shop.ts` `buyShopItem`
   - before: `/** ------- ショップと所持品の保存の購入を行います ------- */`
   - after: 見出し「ショップ商品の購入」＋取引範囲、同一 eventId 再実行、付与待ち時の無課金返却、残高不足時のロールバック。
6. `src/surfaces/backstage/index.ts`
   - before: `/** ------- 影縫サーフェスの公開APIを再exportします ------- */`（4件同一）
   - after: 再export先ごとに「何を・どのファイルから公開するか」を個別に明記。
7. `src/surfaces/backstage/message-cache.ts` `MessageCache`
   - before: `/** ------- メッセージ記録とログEmbedを担うクラスです ------- */`
   - after: 見出し「期限付きメッセージ記録の保持」＋キー構成、期限切れの掃除、返却値が複製である旨。
8. `src/surfaces/shared/commands.ts` `GENERAL_COMMAND_NAMES`
   - before: 「星燈に登録するコマンド名の一覧です。」
   - after: 見出し「星燈コマンド名の一覧（owner除く）」＋16件で登録JSON側と1件ずれる旨。
9. `src/surfaces/read-aloud/dictionary.ts` `resolveDictionary`
   - before: `/** ------- 読み上げ辞書の解決の解決を行います ------- */`
   - after: 見出し「3スコープ辞書の解決」＋global→サーバー→本人の重ね順と、userId 無しの場合。
10. `src/surfaces/read-aloud/engine.ts` `AudioCache`
    - before: `/** ------- 音声合成エンジンとキャッシュを担うクラスです ------- */`
    - after: 見出し「合成音声のファイルキャッシュ」＋SHA-256ファイル名、一時ファイル経由の差し替え、追い出し方針。
11. `src/surfaces/read-aloud/command-handlers.ts` `handleSettingsCommand`
    - before: `/** ------- 読み上げコマンドの処理を行います ------- */`（4件重複）
    - after: 見出し「読み上げ設定コマンドの応答」＋表示と変更の権限差、差分だけを渡す旨。
12. 空 catch（複数か所）
    - before: `// ------- 失敗しても処理を続けるため、意図的に無視します -------`（10件重複）
    - after: 例「失敗通知先自体の例外で後続の読み上げまで止めない」
      「話者一覧を引けなくても設定表示は止めず、IDだけの表示に倒す」など、その場固有の理由。

## 検証

- `npm run check` 全通過（typecheck＋境界検査＋公開スキャン＋スタイル検査
  「documented exports 573/573」＋テスト341/341件）。`npm run format:check` 通過。
- コメントのみの差分であることの機械確認: 変更前スナップショットと全170ファイルを比較した。
  TS/mjs は TypeScript プリンタ（removeComments）でコメントを除去して比較、SQL は `--` 行、
  シェル・yml・service・.env.example は `#` 行、build.bat は `rem` 行を除去して比較し、
  空白正規化後の相違は0件（下記2点を除く）。
  - `src/platform/database/migrations.ts` の埋め込みSQL文字列は、同梱 .sql と完全一致を
    テストが要求するため、.sql へ追加したコメントと同じ文を文字列内にも入れた。
    SQL文自体は不変で、比較時は埋め込み文字列内の `--` コメント行も除去して一致を確認した。
  - `CONTRIBUTING.md` は日本語訳リンクとコメント方針の追記のみ（ドキュメント変更として意図的）。

## 残課題

- 実Discord・実機での表示確認は未実施（コメントのみの変更のため影響は想定されない）。
- コメント量は本文行で715行→1,889行に増えた。export 573件すべてへの文書化を維持する
  方針の帰結であり、削る場合は check-style の要件変更とセットで判断が必要。

## gts（google/gts）導入（2026-12-13 追加指示）

`gts init` は実行せず、手作業で組み込んだ。

- バージョン: gts 7.0.0 を devDependency に追加（package-lock 更新、依存231パッケージ追加）。
  インストール時に eslint@9.39.5 の deprecated 警告が出た（gts 7.0.0 の依存範囲内）。
- `eslint.config.js`（新規）: gts の共有設定を extend。ローカル上書きは3点のみ。
  1. この設定ファイル自体を ESM として読む（gts は CommonJS 前提、本プロジェクトは type: module）。
  2. `src/**` で `_` 接頭辞の引数を未使用変数として数えない（意図的に使わない引数の明示）。
  3. `tests/**` で no-floating-promises を無効化（node:test の test() 登録はランナーが待つため。
     src 側では通常どおりエラーになる。導入時点で src 側の違反は0件だった）。
- Prettier: gts 既定に寄せた。printWidth 100→80、bracketSpacing false（`{Foo}`）、
  arrowParens avoid を追加。singleQuote / semi / tabWidth 2 / trailingComma all は現行どおり。
  コメント枠形式・日本語コメントは整形後も維持されている（枠見出し647行を確認）。
- tsconfig: `gts/tsconfig-google.json` を extends。取り込んだ項目は
  allowUnreachableCode / allowUnusedLabels（false）、noEmitOnError、noImplicitReturns。
  衝突項目は現行値を明示して上書きした: module/moduleResolution NodeNext（gts は commonjs）、
  lib ES2022（gts は ES2023）、sourceMap false、composite false、stripInternal false。
  strict と現行の厳格フラグ（noUncheckedIndexedAccess 等）は弱めていない。
- scripts: `lint`（gts lint）と `fix`（gts fix）を追加し、`npm run check` に lint を組み込んだ。
  CI にも Lint (gts) と Style scan のステップを追加した。
- check-style.mjs の切り分け: 整形・引用符・等価演算子・未使用変数・floating promise 等は
  gts が担い、check-style は Prettier 設定値の固定、gts に無い禁止構文
  （mutable/default export、namespace、const enum、any、{} 型、#private、Error 以外の throw、
  parseInt、for-in、public 修飾子、Array<T> 表記、function 式など）と
  全 export への JSDoc（573/573）を残した。CONTRIBUTING.md の「ESLint不採用」は
  gts 採用の記述へ書き直し、README のコマンド表も更新した。

lint 違反の件数（src＋tests、133ファイル）:

| 項目                                              | 導入直後（fix前） | fix後 |                                                       最終 |
| ------------------------------------------------- | ----------------: | ----: | ---------------------------------------------------------: |
| error                                             |             2,845 |   348 |                                                      **0** |
| warning                                           |                22 |     0 |                                                      **0** |
| うち prettier/prettier                            |             2,498 |     0 |                                                          0 |
| no-floating-promises（全て tests の test() 登録） |               341 |   341 |                                      0（tests のみ例外化） |
| quotes                                            |                22 |     0 |                                                          0 |
| no-control-regex                                  |                 3 |     3 |         0（意図的な正規表現3か所に理由付き無効化コメント） |
| no-unused-vars                                    |                 2 |     2 | 0（引数を _settings / _eventId に改名＋argsIgnorePattern） |
| no-useless-escape                                 |                 1 |     1 |    0（文字クラス内の不要なエスケープを除去、等価性を実測） |

自動修正（gts fix）は整形のみで、コード・文面の挙動はテスト341/341件で不変を確認した。
最終検証: `npm run check`（typecheck＋lint＋境界＋公開スキャン＋スタイル検査＋テスト341/341）
と `npm run format:check` が全通過。

意図的逸脱・残課題:

- コメント枠形式・日本語コメント、kebab-case ファイル名、env/DB/Discord 由来名は
  従来どおり既存規約を優先（CONTRIBUTING.md に明記）。
- printWidth 80 化で差分は広く出る（導入前比で128ファイルに差分）。
  日本語コメント行は Prettier が折り返さないため、80字を超えるコメント行は残る。
- `npm audit --audit-level=high` は実行環境のポリシーで audit エンドポイントが
  403 となり未確認。gts 追加で依存が増えたため、CI での audit 結果は要確認。
