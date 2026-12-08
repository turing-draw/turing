// 图灵发布目标：preview（默认允许）与 production（须显式批准）。
import { DEFAULT_KV_ID } from '../../server/cloud-config.mjs';

export const PRODUCTION_WORKER = 'turing';
export const PRODUCTION_URL = 'https://turing.your-subdomain.workers.dev';
export const PRODUCTION_KV_ID = DEFAULT_KV_ID;

export function parseReleaseTarget(args = [], env = process.env) {
  const options = { target: null, approved: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--target' && args[i + 1]) options.target = args[++i];
    else if (a === '--production') options.target = 'production';
    else if (a === '--preview') options.target = 'preview';
    else if (a === '--approve-production') options.approved = true;
    else throw new Error(`未知参数：${a}`);
  }
  if (!options.target) throw new Error('必须指定 --target preview|production（或 --preview / --production）');
  if (options.target !== 'preview' && options.target !== 'production') {
    throw new Error('target 只能是 preview 或 production');
  }
  const envApproved = env.TURING_PRODUCTION_APPROVED === '1';
  if (options.target === 'production' && !(options.approved || envApproved)) {
    throw new Error('正式发布须加 --approve-production 或设置 TURING_PRODUCTION_APPROVED=1；当前默认只允许预览');
  }
  return {
    target: options.target,
    production: options.target === 'production',
    approved: options.target === 'production',
  };
}

export function assertIsolatedCloudEnv(env = process.env, { allowProduction = false } = {}) {
  const url = env.URL || '';
  const namespace = env.TURING_KV_ID || '';
  const runDir = env.RUN_DIR || '';
  const missing = [];
  if (!url) missing.push('URL');
  if (!namespace) missing.push('TURING_KV_ID');
  if (!runDir) missing.push('RUN_DIR');
  if (missing.length) throw new Error(`云端验收缺少隔离配置：${missing.join(', ')}`);
  const productionUrl = /^https:\/\/turing\.your-subdomain\.workers\.dev\/?$/i.test(url);
  const productionKv = namespace === PRODUCTION_KV_ID;
  if (productionUrl !== productionKv) {
    throw new Error('生产 URL 与生产 KV 必须成对，或都不要用');
  }
  if ((productionUrl || productionKv) && !allowProduction) {
    throw new Error('云端验收默认禁止真实生产 URL/KV；请改用预览入口与独立 TURING_KV_ID');
  }
  return { url, namespace, runDir, production: productionUrl && productionKv };
}
