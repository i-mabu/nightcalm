@echo off
rem ------------------------------------------------------------
rem nightcalm の一括ビルド
rem 依存関係が無ければインストールし、テストとビルドを順に実行して成果物の場所を表示する。
rem ------------------------------------------------------------
setlocal
cd /d "%~dp0"

if not exist node_modules (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 exit /b 1
)

echo Running tests...
call npm test
if errorlevel 1 exit /b 1

echo Building...
call npm run build
if errorlevel 1 exit /b 1

echo.
echo Artifact: %CD%\dist\src\index.js
echo Start: npm start (.env is required)
endlocal
