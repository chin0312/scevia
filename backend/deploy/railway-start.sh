#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
: "${PORT:?Railway must supply the application service port}"
: "${DEPLOYMENT_PROFILE:?Select hosted_demo or production}"
test "$DEPLOYMENT_PROFILE" = hosted_demo || test "$DEPLOYMENT_PROFILE" = production
export NODE_ENV=production HOST=0.0.0.0 AUTH_MODE=external
export WEB_DIST_PATH="$PWD/web/dist"
cd backend
exec node dist/server.js
