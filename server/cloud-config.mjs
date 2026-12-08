// 账户和命名空间不是密钥；凭据只从进程环境读取。
export const DEFAULT_ACCOUNT_ID = "00000000000000000000000000000a01";
export const DEFAULT_KV_ID = "00000000000000000000000000000b01";

export function cloudConfig(env = process.env) {
  const token = env.CLOUDFLARE_KV_TOKEN || env.CLOUDFLARE_API_TOKEN || "";
  return {
    token, accountId: env.CLOUDFLARE_ACCOUNT_ID || DEFAULT_ACCOUNT_ID,
    namespaceId: env.TURING_KV_ID || DEFAULT_KV_ID,
    enabled: !!token && env.TURING_CLOUD_SYNC !== "0",
  };
}
