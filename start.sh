#!/usr/bin/env bash
# 后台启动图灵 demo：后端 8787（默认 codex provider）+ 前端 5180
cd "$(dirname "$0")" && mkdir -p logs
pkill -f "node server/index.mjs" ; pkill -f "vite --host 127.0.0.1 --port 5180"
nohup node server/index.mjs > logs/server.log 2>&1 &
nohup pnpm run dev > logs/vite.log 2>&1 &
sleep 2; echo "打开 http://127.0.0.1:5180/  （日志在 logs/）"
