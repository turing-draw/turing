import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const base = process.env.APP_URL || "http://127.0.0.1:5180";
const outputDir = process.env.SCREENSHOT_DIR || "/workspace";
await mkdir(outputDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1
  });

  // Default empty board + chat on the right
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  await page.locator(".excalidraw canvas").first().waitFor({ state: "visible" });
  await page.waitForTimeout(800);
  const emptyPath = path.join(outputDir, process.env.EMPTY_NAME || "draw-learn-layout-clean.png");
  await page.screenshot({ path: emptyPath });
  console.log(emptyPath);

  // With a sample loaded: step controls should sit above the canvas
  await page.getByRole("button", { name: "加载示例" }).click();
  await page.getByRole("option", { name: "TCP 三次握手" }).click();
  await page.locator(".lesson-bar .step-count").waitFor();
  await page.locator(".lesson-bar .controls").waitFor({ state: "visible" });
  await page.waitForTimeout(1000);
  const lessonPath = path.join(outputDir, process.env.LESSON_NAME || "draw-learn-layout-clean-lesson.png");
  await page.screenshot({ path: lessonPath });
  console.log(lessonPath);
} finally {
  await browser.close();
}
