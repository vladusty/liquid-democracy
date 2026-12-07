#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."
npm install
npx wrangler login
npx wrangler d1 create liquid-democracy-db --binding DB --update-config --jurisdiction eu
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
