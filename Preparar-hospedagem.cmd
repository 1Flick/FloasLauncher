@echo off
setlocal
cd /d "%~dp0" || exit /b 1
where node >nul 2>&1
if errorlevel 1 (
  echo Instale o Node.js 24 para preparar o pack. Jogadores nao precisam instalar Node.
  pause
  exit /b 1
)
if not exist "node_modules\yauzl\package.json" (
  echo Execute npm ci na pasta do projeto uma vez antes de preparar o pack.
  pause
  exit /b 1
)
node tools\preparar-hospedagem.cjs --assistente
set "LUNAR_RESULT=%errorlevel%"
pause
exit /b %LUNAR_RESULT%
