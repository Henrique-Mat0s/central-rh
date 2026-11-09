@echo off
setlocal
REM Remove o servico CentralRH criado por instalar-servico.bat. Rodar como ADMINISTRADOR.
REM A regra de firewall criada na instalacao continua; apague-a em
REM "Firewall do Windows > Regras de Entrada" se nao for mais usar.
set "SVC=CentralRH"
set "NSSM="
for /f "delims=" %%I in ('where nssm 2^>nul') do if not defined NSSM set "NSSM=%%I"
if not defined NSSM (
  echo [ERRO] nssm.exe nao encontrado no PATH.
  pause & exit /b 1
)
"%NSSM%" stop %SVC%
"%NSSM%" remove %SVC% confirm
echo Servico %SVC% removido. O sistema voltou ao modo manual (iniciar.bat).
pause
