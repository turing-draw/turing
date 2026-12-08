import { readFile } from "node:fs/promises";
export async function generate(_prompt, { message, lesson }) {
  if (!lesson) {
    let title, lessonData;
    if (/https|tls|证书/i.test(message)) {
      const data = JSON.parse(await readFile(new URL("../../src/samples/https.json", import.meta.url), "utf8"));
      title = data.title; lessonData = data;
    } else if (/tcp/i.test(message)) {
      const data = JSON.parse(await readFile(new URL("../../src/samples/tcp.json", import.meta.url), "utf8"));
      title = data.title; lessonData = data;
    } else {
      const data = JSON.parse(await readFile(new URL("../../src/static/turing-self.json", import.meta.url), "utf8"));
      title = data.title; lessonData = data.lesson;
    }
    return JSON.stringify({
      reply: `一起来看看${title}。`,
      lesson: lessonData
    });
  }
  let id = "next_topic", suffix = 2;
  const ids = new Set([...lesson.nodes, ...lesson.edges].map((e) => e.id));
  while (ids.has(id)) id = `next_topic_${suffix++}`;
  const step = lesson.steps.length + 1;
  return JSON.stringify({
    reply: "我加了一个延伸学习提示。",
    ops: [{
      op: "add",
      node: {
        id,
        label: /tcp/i.test(lesson.title) ? "延伸：四次挥手" : "延伸：继续探索",
        shape: "rectangle",
        color: "yellow",
        step
      }
    }],
    steps: [...lesson.steps, {
      id: step,
      title: "继续探索",
      narration: "下一步可以了解连接结束的过程。",
      focus: [id]
    }]
  });
}
