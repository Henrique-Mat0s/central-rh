@echo off
REM Sobe o Central RH nesta janela (modo manual). Feche a janela para parar.
cd /d "%~dp0"
if not exist "node_modules" (
  echo Dependencias nao instaladas. Rode "npm install" nesta pasta primeiro.
  pause & exit /b 1
)
if not exist ".env" echo AVISO: arquivo .env nao encontrado. Copie .env.example para .env e preencha.
echo === Central RH ===
node server.js
pause
