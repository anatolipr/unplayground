#!/usr/bin/env bash
# Build the IDE and the library, and deploy both to Cloudflare Pages
# (project "unplayground", custom domain playground.scaffoldify.com).
# functions/ (the Alpine mirror, the GitHub sign-in relay) deploys with them.
set -euo pipefail
cd "$(dirname "$0")"

if ! npx wrangler whoami >/dev/null 2>&1; then
  echo "Not logged in to Cloudflare: opening the browser login..."
  npx wrangler login
fi

VERSION=$(node -p "require('./package.json').version")
npm run build
npm run build:lib
mkdir -p "dist/lib/$VERSION"
cp -R dist-lib/. "dist/lib/$VERSION/"
rm -f "dist/lib/$VERSION/_headers"   # one _headers file: dist/_headers (from public/)

npx wrangler pages deploy dist --project-name unplayground --branch main --commit-dirty=true
