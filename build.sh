# ------------------------------------------------------------
# nightcalm の一括ビルド
# 依存関係が無ければ npm ci し、テストとビルドを順に実行して成果物の場所を表示する。
# 途中で失敗したら set -e によりその場で止まる。
# ------------------------------------------------------------
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d node_modules ]; then
  echo "依存関係をインストールします..."
  npm ci
fi

echo "テストを実行します..."
npm test

echo "ビルドします..."
npm run build

echo ""
echo "成果物: $(pwd)/dist/src/index.js"
echo "起動: npm start（.env が必要です）"
