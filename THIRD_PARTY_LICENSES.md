# サードパーティライセンス

[日本語](THIRD_PARTY_LICENSES.md) | [English](THIRD_PARTY_LICENSES.en.md)

nightcalm自体はMITライセンスです（[LICENSE](LICENSE) 参照）。以下の直接依存に依存しており、それぞれ固有のライセンスの下にあります。バージョンは執筆時点で `package-lock.json` に解決されたもので、ライセンス名はロックファイル内の各パッケージのメタデータで確認しています。依存関係を更新する場合は、同じ変更でこのファイルも更新してください。

## ランタイム依存

| パッケージ | バージョン | ライセンス | 用途 |
| --- | --- | --- | --- |
| discord.js | 14.29.0 | Apache-2.0 | Discord API／ゲートウェイクライアント |
| @discordjs/voice | 0.19.2 | Apache-2.0 | 音声接続（読み上げ／文字起こし） |
| better-sqlite3 | 12.11.1 | MIT | 共有SQLiteデータベース |
| opusscript | 0.0.8 | MIT | 純JS Opusコーデック（完全固定） |
| prism-media | 1.3.5 | Apache-2.0 | 音声ストリーム処理／Opusエンコード・デコード |

## 開発依存

| パッケージ | バージョン | ライセンス | 用途 |
| --- | --- | --- | --- |
| typescript | 5.9.3 | Apache-2.0 | コンパイラ／型チェック |
| prettier | 3.10.3 | MIT | フォーマット |
| @types/better-sqlite3 | 9.6.0 | MIT | 型定義 |
| @types/node | 22.20.8 | MIT | 型定義 |
| gts | 7.0.0 | Apache-2.0 | Lint／スタイルチェック |

推移的依存は `package-lock.json` に記載されています。そのライセンス文は `npm ci` 後の `node_modules/<package>/` 内に同梱されます。Apache-2.0コンポーネントは、それ自体を再配布する際に著作権とNOTICEの帰属表示を保持する必要があります。nightcalmをそのまま実行するだけでは、上記ライセンス以上の義務は追加されません。
