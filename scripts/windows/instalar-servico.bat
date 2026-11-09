@echo off
setlocal
REM ============================================================
REM  Instala o Central RH como servico do Windows, usando o NSSM
REM  (https://nssm.cc). O servico sobe no boot, sobrevive a logoff
REM  e reinicia sozinho se o node cair.
REM  >>> RODAR COMO ADMINISTRADOR (botao direito > Executar como admin)
REM  Pre-requisitos: Node.js e NSSM instalados e no PATH
REM  (NSSM: winget install NSSM.NSSM).
REM ============================================================

set "SVC=CentralRH"
for %%I in ("%~dp0..\..") do set "APPDIR=%%~fI"

REM Porta: a mesma do .env (PORT=...); sem .env, o padrao do config.js.
set "PORTA=4005"
if exist "%APPDIR%\.env" (
  for /f "usebackq tokens=1,* delims==" %%A in ("%APPDIR%\.env") do (
    if /i "%%A"=="PORT" set "PORTA=%%B"
  )
)

set "NSSM="
for /f "delims=" %%I in ('where nssm 2^>nul') do if not defined NSSM set "NSSM=%%I"
set "NODE="
for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE set "NODE=%%I"

if not defined NSSM (
  echo [ERRO] nssm.exe nao encontrado no PATH.
  echo Instale com: winget install NSSM.NSSM
  pause & exit /b 1
)
if not defined NODE (
  echo [ERRO] node.exe nao encontrado no PATH.
  pause & exit /b 1
)

echo === Removendo instalacao anterior (se houver) ===
"%NSSM%" stop %SVC% >nul 2>&1
"%NSSM%" remove %SVC% confirm >nul 2>&1

echo === Instalando servico %SVC% (pasta %APPDIR%, porta %PORTA%) ===
"%NSSM%" install %SVC% "%NODE%" "server.js"
"%NSSM%" set %SVC% AppDirectory "%APPDIR%"
"%NSSM%" set %SVC% DisplayName "Central RH - porta %PORTA%"
"%NSSM%" set %SVC% Description "Central RH: leitor e triagem de curriculos."
"%NSSM%" set %SVC% Start SERVICE_AUTO_START

REM --- Reinicio automatico em caso de queda ---
"%NSSM%" set %SVC% AppExit Default Restart
"%NSSM%" set %SVC% AppRestartDelay 5000
"%NSSM%" set %SVC% AppThrottle 3000

REM --- Logs (rotativos) ---
"%NSSM%" set %SVC% AppStdout "%APPDIR%\service-out.log"
"%NSSM%" set %SVC% AppStderr "%APPDIR%\service-err.log"
"%NSSM%" set %SVC% AppStdoutCreationDisposition 4
"%NSSM%" set %SVC% AppStderrCreationDisposition 4
"%NSSM%" set %SVC% AppRotateFiles 1
"%NSSM%" set %SVC% AppRotateBytes 5000000

echo === Liberando a porta %PORTA% no firewall (so rede privada) ===
netsh advfirewall firewall delete rule name="Central RH %PORTA%" >nul 2>&1
netsh advfirewall firewall add rule name="Central RH %PORTA%" dir=in action=allow protocol=TCP localport=%PORTA% profile=private

echo === Iniciando %SVC% ===
"%NSSM%" start %SVC%
timeout /t 3 >nul
"%NSSM%" status %SVC%

echo.
echo Pronto. Verifique em http://localhost:%PORTA%
echo Logs: service-out.log / service-err.log na pasta do sistema.
echo Para o acesso pela rede funcionar, o .env precisa de HOST=0.0.0.0.
pause
