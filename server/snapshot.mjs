// lesson → PNG：headless 浏览器打开前端 /snapshot.html，复用前端布局 + Excalidraw exportToBlob。失败返回 null。
import { mkdir, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
let browserP = null, pageP = null;
const frontend = () => `http://127.0.0.1:${process.env.VITE_PORT || 5180}`;
async function getPage() {
  if (!browserP) browserP = import("playwright").then(({ chromium }) =>
    chromium.launch({ headless: true, ...(process.env.SNAPSHOT_CHANNEL ? { channel: process.env.SNAPSHOT_CHANNEL } : {}) }));
  if (!pageP) pageP = (async () => {
    const page = await (await browserP).newPage();
    await page.goto(`${frontend()}/snapshot.html`, { timeout: 60000 });
    await page.waitForFunction(() => window.snapshotReady === true, null, { timeout: 60000 });
    return page;
  })();
  return pageP;
}
export async function makeSnapshot(lesson, dir, id) {
  try {
    const page = await getPage();
    const dataUrl = await page.evaluate((l) => window.renderLessonPng(l), lesson);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${id}.png`);
    await writeFile(path, Buffer.from(dataUrl.split(",")[1], "base64"), { mode: 0o600 });
    await chmod(path, 0o600);
    return { type: "image/png", id, path, url: `/api/snapshot/${id}` };
  } catch (e) {
    console.error(`[snapshot] 失败：${e instanceof Error ? e.message : e}`);
    pageP = null; // 下次重开页面
    return null;
  }
}
