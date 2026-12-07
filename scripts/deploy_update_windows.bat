@echo off
setlocal
cd /d "%~dp0\.."
title Liquid Democracy v0.4.1 - Deploy Update
call npm install || goto failed
call npm run typecheck || goto failed
call npx wrangler d1 migrations apply DB --remote || goto failed
call npx wrangler deploy || goto failed
echo.
echo Update deployed successfully.
pause
exit /b 0
:failed
echo Deployment failed. Read the error above.
pause
exit /b 1
