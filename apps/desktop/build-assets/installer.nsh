!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadEnvStr $0 LOCALAPPDATA
    DeleteRegKey HKCU "Software\Classes\windilo"
    Delete "$0\Windilo\bin\windilo.cmd"
    RMDir "$0\Windilo\bin"
    RMDir "$0\Windilo"
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -Command "$$bin = Join-Path $$env:LOCALAPPDATA 'Windilo\bin'; $$userPath = [Environment]::GetEnvironmentVariable('Path', 'User'); if ($$userPath) { $$kept = @($$userPath -split ';' | Where-Object { $$_ -and ($$_.TrimEnd('\') -ne $$bin) }); [Environment]::SetEnvironmentVariable('Path', ($$kept -join ';'), 'User') }"`
    Pop $0
  ${endIf}
!macroend
