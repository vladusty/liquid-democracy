@echo off
setlocal
cd /d "%~dp0\.."
call npm install || goto failed
call npx wrangler d1 migrations apply DB --local || goto failed
call npx wrangler dev || goto failed
exit /b 0
:failed
echo Local development setup failed.
pause
exit /b 1
