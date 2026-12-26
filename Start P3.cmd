@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if exist "%USERPROFILE%\.bun\bin\bun.exe" set "PATH=%USERPROFILE%\.bun\bin;%PATH%"
bun run fork/start.ts
if errorlevel 1 pause
endlocal
