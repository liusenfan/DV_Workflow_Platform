@echo off
setlocal
set "installDir=%~dp0"
set /p "hostspec=Fastone SSH destination [fastone]: "
if not defined hostspec set "hostspec=fastone"
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -Command "& (Join-Path $env:installDir 'Install-Shortcut.ps1') -SshHost $env:hostspec"
if errorlevel 1 pause
