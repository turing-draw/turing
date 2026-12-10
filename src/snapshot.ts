import { applyDocumentLocale, readLocale } from "./lib/i18n.mjs";
// 无界面导出页：服务端用 headless 浏览器打开 /snapshot.html，调用 window.renderLessonPng(lesson)
import { exportToBlob } from "@excalidraw/excalidraw";
import { toSkeleton, prepareLayout } from "./lib/toSkeleton";
import { validateLesson } from "./lib/validate";
import type { Lesson } from "./lib/types";
declare global { interface Window { renderLessonPng: (l: Lesson) => Promise<string>; snapshotReady: boolean } }
applyDocumentLocale(readLocale(), "snapshotTitle");
window.renderLessonPng = async (input) => {
  const lesson = validateLesson(input) as Lesson;
  await prepareLayout(lesson);
  const elements = toSkeleton(lesson);
  const blob = await exportToBlob({
    elements,
    appState: { exportBackground: true, viewBackgroundColor: "#ffffff", exportScale: 2 },
    files: null,
    mimeType: "image/png",
    exportPadding: 32,
  });
  return await new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = bad; r.readAsDataURL(blob); });
};
window.snapshotReady = true;
