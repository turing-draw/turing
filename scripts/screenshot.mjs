import { chromium } from "playwright";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
const outputDir = process.env.SCREENSHOT_DIR || "/workspace";
await mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ locale: 'zh-CN',
    viewport: {
      width: 1440,
      height: 900
    },
    deviceScaleFactor: 1
  });
  for (const [sample, step] of [
    ["tcp", 1],
    ["tcp", 4],
    ["https", 3],
    ["https", 1],
    ["https", 99]
  ]) {
    const shownStep = step === 99
      ? JSON.parse(await readFile(new URL(`../src/samples/${sample}.json`, import.meta.url), "utf8")).steps.at(-1).id
      : step;
    await page.goto(`http://127.0.0.1:5180/?sample=${sample}&step=${step}`, { waitUntil: "networkidle" });
    await page.locator(".excalidraw canvas").first().waitFor({ state: "visible" });
    await page.getByText(new RegExp(`第 ${shownStep}/\\d+ 步：`)).waitFor();
    await page.waitForTimeout(1e3);
    const target = path.join(outputDir, `draw-learn-demo-${sample}-${step === 99 ? "last" : step}.png`);
    await page.screenshot({ path: target });
    console.log(target);
  }
} finally {
  await browser.close();
}
