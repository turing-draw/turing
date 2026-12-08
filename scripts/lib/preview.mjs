// 多 worktree 并行：预览端口不写死。
// PORT=固定端口；PORT_RANGE=5251-5259 在区间里找空闲；都没给就让系统分配空闲端口。
import net from 'node:net';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync, linkSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// 先写私有文件，再原子链接成端口锁；其他进程不会读到尚未写入 PID 的空锁。
const LOCK_DIR = join(tmpdir(), 'turing-ports');
const held = new Map();
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
function claim(port) {
  mkdirSync(LOCK_DIR, { recursive: true });
  const f = join(LOCK_DIR, String(port));
  // 先写好私有临时文件再 link 成锁：link 是原子的（已存在就 EEXIST），别人看到的锁永远带完整 pid。
  const tmp = `${f}.${process.pid}.${randomUUID()}`;
  writeFileSync(tmp, String(process.pid));
  try {
    for (let i = 0; i < 2; i++) {
      try { linkSync(tmp, f); held.set(f, statSync(f)); return true; }
      catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let pid = 0, st; try { st = statSync(f); pid = +readFileSync(f, 'utf8') || 0; } catch { continue; }
        if (pid && alive(pid)) return false;
        // 过期锁回收要串行：先原子拿到 <port>.reclaim 回收权，再确认锁还是那个过期文件才删，
        // 否则两个 worker 同时回收时，一个可能删掉另一个刚发布的新锁。拿不到回收权就当端口被占，换下一个。
        const r = `${f}.reclaim`;
        try { linkSync(tmp, r); } catch { try { const rp = +readFileSync(r, 'utf8') || 0; if (!rp || !alive(rp)) unlinkSync(r); } catch {} return false; }
        try { if (sameFile(st, statSync(f))) unlinkSync(f); } catch {} finally { try { unlinkSync(r); } catch {} }
      }
    }
    return false;
  } finally { try { unlinkSync(tmp); } catch {} }
}
// 只删自己建的那把锁（inode 相同），别人接手后的新锁不动。
const releaseFile = f => { const mine = held.get(f); if (!mine) return; held.delete(f); try { if (sameFile(mine, statSync(f))) unlinkSync(f); } catch {} };
const release = port => releaseFile(join(LOCK_DIR, String(port)));
const releaseAll = () => { for (const f of held.keys()) releaseFile(f); };

// 被 Ctrl-C / SIGTERM 打断时 Node 不触发 exit，要显式处理，否则 detached 的预览会留着占端口。
const cleanups = new Set();
const cleanup = () => { for (const fn of cleanups) fn(); cleanups.clear(); releaseAll(); };
process.once('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { cleanup(); process.exit(128 + (sig === 'SIGINT' ? 2 : sig === 'SIGTERM' ? 15 : 1)); });

const canListen = port => new Promise(res => {
  const s = net.createServer();
  s.once('error', () => res(false));
  s.listen(port, '127.0.0.1', () => s.close(() => res(true)));
});
const osPort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.once('error', rej);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});

export async function freePort(env = process.env) {
  if (env.PORT) return +env.PORT;
  const m = /^(\d+)-(\d+)$/.exec(env.PORT_RANGE || '');
  if (m) {
    for (let p = +m[1]; p <= +m[2]; p++) if (claim(p)) { if (await canListen(p)) return p; release(p); }
    throw new Error(`PORT_RANGE ${env.PORT_RANGE} 里没有空闲端口`);
  }
  return osPort();
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// vite preview 起在独立进程组里，stop() 连子进程一起杀，不留残留占端口。
// 启动后校验端口上的 index.html 和 dist 一致，防止连到旧构建。
export function spawnPreview(dist, port, env = {}) {
  const child = spawn('node_modules/.bin/vite', ['preview', '--outDir', dist, '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    { stdio: 'ignore', detached: true, env: { ...process.env, ...env } });
  let exited = false;
  child.once('exit', () => { exited = true; });
  const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} cleanups.delete(kill); release(port); };
  cleanups.add(kill);
  return { pid: child.pid, kill, child, exited: () => exited };
}

export async function waitPreview(base, dist, timeoutMs = 20000, srv = null) {
  const want = readFileSync(`${dist}/index.html`, 'utf8');
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (srv?.exited()) throw new Error(`${base} 预览进程提前退出（端口可能被占）`);
    try {
      const got = await (await fetch(base)).text();
      if (got === want) return;
      throw new Error(`${base} 上不是 ${dist} 的预览（可能有残留进程）`);
    } catch (e) { if (String(e.message).includes('不是')) throw e; await sleep(200); }
  }
  throw new Error(`${base} ${timeoutMs}ms 内没起来`);
}

// 端口被别人抢先绑定时（vite --strictPort 直接退出）换一个端口重试。
export async function startPreview(dist = 'dist', env = {}, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    const port = await freePort();
    const srv = spawnPreview(dist, port, env);
    const base = `http://127.0.0.1:${port}/`;
    try { await waitPreview(base, dist, 20000, srv); return { port, base, stop: srv.kill, kill: srv.kill }; }
    catch (e) { srv.kill(); last = e; if (process.env.PORT) break; }
  }
  throw last;
}
