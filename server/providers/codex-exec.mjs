// 直接调用本机 `codex exec`（非交互）。默认不启用：需 LLM_PROVIDER=codex-exec。
// 可用 CODEX_BIN 指定可执行文件路径（默认从 PATH 找 codex）；超时 CODEX_TIMEOUT_MS（默认 120000）。
// 以只读沙箱运行；工作目录由 CODEX_WORKDIR 指定（每次在其下建临时子目录，用完删除），未设置时用系统临时目录。
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
export async function generate(prompt) {
  const bin = process.env.CODEX_BIN || "codex";
  const timeoutMs = Number(process.env.CODEX_TIMEOUT_MS || 12e4);
  const base = process.env.CODEX_WORKDIR || tmpdir();
  await mkdir(base, { recursive: true });
  const cwd = await mkdtemp(join(base, "codex-"));
  try {
    return await new Promise((resolve, reject) => {
      const args = ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--color", "never"];
      // 默认不加载 ~/.codex/config.toml（避免用户配置与 CLI 版本不兼容/带入额外工具），登录态仍用 CODEX_HOME；
      // 需要加载时设 CODEX_USE_USER_CONFIG=1。--ephemeral：不落盘会话文件。
      if (process.env.CODEX_USE_USER_CONFIG !== "1") args.push("--ignore-user-config");
      args.push("--ephemeral");
      if (process.env.CODEX_MODEL) args.push("-m", process.env.CODEX_MODEL);
      args.push("-");
      const child = spawn(bin, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "", stderr = "", timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (c) => { stdout += c; });
      child.stderr.on("data", (c) => { stderr = (stderr + c).slice(-2000); });
      child.on("error", (err) => { clearTimeout(timer); reject(new Error(`无法启动 codex：${err.message}`)); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) return reject(new Error(`AI 请求超时（${timeoutMs / 1000} 秒）`));
        if (code !== 0) return reject(new Error(`codex exec 运行失败（退出码 ${code}）：${stderr.trim().split("\n").slice(-3).join(" | ")}`));
        resolve(stdout);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}
