import { spawn } from "node:child_process";
export async function generate(prompt) {
  return await new Promise((resolve, reject) => {
    const child = spawn("~/.local/bin/cx", [
      "--no-explore",
      "interactive",
      "-"
    ], {
      env: {
        ...process.env,
        PATH: `~/.local/bin:${process.env.PATH || ""}`
      },
      stdio: [
        "pipe",
        "pipe",
        "pipe"
      ]
    });
    let stdout = "", timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 12e4);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.resume();
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`无法启动 cx：${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error("AI 请求超时（120 秒）"));
      if (code !== 0) return reject(new Error(`cx 运行失败（退出码 ${code}），请检查 cx 配置和日志目录的写入权限`));
      resolve(stdout);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}
