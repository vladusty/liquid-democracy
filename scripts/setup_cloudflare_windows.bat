@echo off
setlocal
cd /d "%~dp0\.."
title Liquid Democracy v0.4.1 - First Cloud Setup

echo ============================================================
echo Liquid Democracy v0.4.1 - first Cloudflare deployment
echo ============================================================
echo.
echo This will:
echo   1. install Node dependencies
echo   2. open Cloudflare login in your browser
echo   3. create an EU-jurisdiction D1 database
echo   4. add the DB binding to wrangler.jsonc
echo   5. apply database migrations
echo   6. deploy the Worker + static assets
echo.

where npm >nul 2>nul
if errorlevel 1 (
  echo Node.js / npm was not found. Install current Node.js LTS first.
  pause
  exit /b 1
)

call npm install || goto failed
call npx wrangler login || goto failed
call npx wrangler d1 create liquid-democracy-db --binding DB --update-config --jurisdiction eu || goto failed
call npx wrangler d1 migrations apply DB --remote || goto failed
call npx wrangler deploy || goto failed

echo.
echo ============================================================
echo DEPLOYED
 echo ============================================================
echo Wrangler printed your permanent *.workers.dev URL above.
echo Keep wrangler.jsonc: it now contains your D1 database binding.
echo.
pause
exit /b 0

:failed
echo.
echo Setup stopped because one of the commands failed.
echo Read the error above; completed Cloudflare resources are not automatically deleted.
pause
exit /b 1
