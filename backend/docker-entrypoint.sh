#!/bin/sh
# Entrypoint của image runtime: kiểm env (thoát trước khi migrate nếu sai) -> migrate -> exec node.
# `exec` để node là PID 1 và nhận SIGTERM (kết hợp `init: true` ở compose). Không dùng npx, không cần mạng.
set -e
node dist/checkEnv.js
node_modules/.bin/prisma migrate deploy
exec node dist/server.js
