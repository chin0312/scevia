#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
test -f web/package-lock.json
npm ci --prefix web --include=dev
npm run build --prefix web
npm ci --prefix backend --include=dev
npm run build --prefix backend
