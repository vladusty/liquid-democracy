#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
npm install
npm run typecheck
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
