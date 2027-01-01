@echo off
setlocal EnableExtensions


set "CLI_DIR=%~dp0"
set "CLI_JS=%CLI_DIR%cli.mjs"

if not exist "%CLI_JS%" (
  echo windilo: missing cli.mjs next to the launcher. Reinstall Windilo. 1>&2
  exit /b 1
)

if defined WINDILO_ELECTRON if exist "%WINDILO_ELECTRON%" (
  set "ELECTRON=%WINDILO_ELECTRON%"
  goto :run
)

if exist "%CLI_DIR%..\..\Windilo.exe" (
  set "ELECTRON=%CLI_DIR%..\..\Windilo.exe"
  goto :run
)

if exist "%CLI_DIR%..\..\node_modules\electron\dist\electron.exe" (
  set "ELECTRON=%CLI_DIR%..\..\node_modules\electron\dist\electron.exe"
  goto :run
)
if exist "%CLI_DIR%..\..\..\..\node_modules\electron\dist\electron.exe" (
  set "ELECTRON=%CLI_DIR%..\..\..\..\node_modules\electron\dist\electron.exe"
  goto :run
)

echo windilo: could not locate Windilo.exe / electron.exe. 1>&2
exit /b 1

:run
set "NODE_OPTIONS="
set "NODE_REPL_EXTERNAL_MODULE="
set ELECTRON_RUN_AS_NODE=1
"%ELECTRON%" "%CLI_JS%" %*
exit /b %ERRORLEVEL%
