#!/usr/bin/env node
// 发布前目标校验：把 preview / production 拆开，生产必须显式批准。
import { parseReleaseTarget, PRODUCTION_WORKER, PRODUCTION_URL, PRODUCTION_KV_ID } from './lib/release-target.mjs';

const target = parseReleaseTarget(process.argv.slice(2));
const info = target.production
  ? { target: 'production', worker: PRODUCTION_WORKER, url: PRODUCTION_URL, namespace: PRODUCTION_KV_ID }
  : { target: 'preview', note: '须显式传入预览 Worker 名、URL 与独立 KV；禁止默默落到生产' };
console.log(JSON.stringify({ ok: true, ...info, productionApproved: target.approved }, null, 2));
