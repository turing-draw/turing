import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { validateLesson, applyOps } from "../src/lib/lesson.mjs";
process.env.LLM_PROVIDER = "mock";
const { chat, extractJson } = await import("../server/index.mjs");
const lesson = validateLesson({
  nodes: [{
    id: "a",
    label: "甲"
  }, {
    id: "b",
    label: "乙",
    step: 2
  }],
  edges: [{
    id: "ab",
    from: "a",
    to: "b"
  }]
});
assert.equal(lesson.nodes[0].step, 1);
assert.equal(lesson.edges[0].step, 2);
assert.equal(lesson.steps.length, 2);
assert.throws(() => validateLesson({
  ...lesson,
  nodes: [...lesson.nodes, lesson.nodes[0]]
}), /重复/);
assert.throws(() => validateLesson({
  ...lesson,
  edges: [{
    id: "bad",
    from: "a",
    to: "missing"
  }]
}), /端点/);
assert.throws(() => applyOps(lesson, [{
  op: "add",
  node: { id: "a" }
}]), /重复/);
const updated = applyOps(lesson, [{
  op: "update",
  id: "b",
  patch: { label: "新乙" }
}, {
  op: "add",
  node: {
    id: "c",
    label: "丙",
    step: 3
  }
}]);
assert.equal(updated.nodes.find((n) => n.id === "b").label, "新乙");
assert.equal(updated.steps.length, 3);
assert.equal(lesson.nodes.length, 2);
const removed = applyOps(lesson, [{
  op: "remove",
  id: "b"
}]);
assert.equal(removed.edges.length, 0);
assert.equal(lesson.edges.length, 1);
assert.deepEqual(extractJson("cx#3: running\n```json\n{\"a\":{\"text\":\"} \\\"\"}}\n```"), { a: { text: "} \"" } });
const first = await chat({
  message: "TCP 握手",
  lesson: null,
  history: []
});
assert.equal(first.lesson.title, "TCP 三次握手");
const follow = await chat({
  message: "继续",
  lesson: first.lesson,
  history: []
});
const merged = validateLesson({
  ...applyOps(first.lesson, follow.ops),
  steps: follow.steps
});
assert.equal(merged.steps.length, 5);
console.log("通过：mock 首轮及追问、JSON 提取、字段修补、重复 ID、无效端点、增改删与级联删除");
// Bundle the real browser converter for Node; no HTTP server or browser is started.
// Text metrics below are deterministic approximations, not visual assertions.
const { rolldown } = await import("rolldown");
const { mkdtemp, readFile, rm } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { pathToFileURL } = await import("node:url");
const temp = await mkdtemp(`${tmpdir()}/draw-learn-core-`);
const bundle = await rolldown({
  input: fileURLToPath(new URL("../src/lib/toSkeleton.ts", import.meta.url)),
  platform: "browser",
  onwarn(warning, warn) {
    if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
  },
  plugins: [{
    name: "omit-css",
    // Vite 的 ?url 资源导入在 Node 测试里用不到（Node 走 elk.bundled），给个空串。
    resolveId(source) {
      if ((source.endsWith("?url") || source.endsWith("?worker"))) return "\0url-stub";
    },
    load(id) {
      if (id === "\0url-stub") return "export default ''";
      if (id.endsWith(".css")) return "";
    }
  }]
});
try {
  await bundle.write({
    file: `${temp}/layout.mjs`,
    format: "esm",
    codeSplitting: false
  });
  globalThis.devicePixelRatio = 1;
  globalThis.Element = class {};
  globalThis.FontFace = class {
    status = "loaded";
    load() {
      return Promise.resolve(this);
    }
  };
  // 原型指向 globalThis：elkjs(GWT) 会经 $wnd 访问 Error/Math 等内建对象
  globalThis.window = Object.assign(Object.create(globalThis, { navigator: { value: globalThis.navigator, writable: true } }), {
    location: {
      origin: "http://localhost",
      href: "http://localhost"
    },
    navigator: globalThis.navigator,
    devicePixelRatio: 1,
    addEventListener() {}
  });
  const context = {
    measureText(text) {
      return {
        width: Array.from(text).length * 16,
        actualBoundingBoxAscent: 16,
        actualBoundingBoxDescent: 4
      };
    },
    canvas: {},
    font: ""
  };
  globalThis.document = {
    documentElement: { style: {} },
    createElement() {
      return {
        style: {},
        getContext() {
          return context;
        },
        setAttribute() {},
        appendChild() {},
        remove() {}
      };
    },
    addEventListener() {},
    querySelector() {
      return null;
    }
  };
  globalThis.Image = class {};
  const { toSkeleton, prepareLayout } = await import(pathToFileURL(`${temp}/layout.mjs`).href);
  for (const name of [
    "tcp",
    "https"
  ]) {
    const sample = validateLesson(JSON.parse(await readFile(new URL(`../src/samples/${name}.json`, import.meta.url), "utf8")));
    for (const mode of ["sequence", "flow"]) {
      const input = { ...sample, layout: mode };
      await prepareLayout(input);
      const elements = toSkeleton(input);
      if (mode === "flow" && sample.groups?.length) {
        // ELK 分组布局：外框包住所有子项；兄弟组互不重叠
        const box = (id) => elements.find((element) => element.id === id);
        const inside = (a, b) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.width <= b.x + b.width + 0.5 && a.y + a.height <= b.y + b.height + 0.5;
        for (const group of sample.groups) for (const child of group.children) assert.ok(inside(box(child), box(group.id)), `${group.id} 未包住 ${child}`);
      }
      assert.equal(new Set(elements.map((element) => element.id)).size, elements.length);
      for (const edge of sample.edges) {
        const arrow = elements.find((element) => element.id === edge.id);
        assert.equal(arrow?.type, "arrow");
        assert.ok(arrow.points.length >= 2);
        assert.ok(arrow.points.some(([x, y]) => x !== 0 || y !== 0));
        if (mode === "flow") {
          assert.equal(arrow.startBinding?.elementId, edge.from);
          assert.equal(arrow.endBinding?.elementId, edge.to);
        }
        const label = elements.find((element) => element.type === "text" && element.text === edge.label);
        assert.ok(label, `Missing label ${edge.id}`);
        assert.equal(label.customData.step, edge.step);
      }
      if (mode === "sequence") {
        const lines = elements.filter((element) => element.type === "line");
        assert.equal(lines.length, sample.nodes.filter((node) => node.kind !== "note").length);
        assert.ok(lines.every((line) => line.strokeStyle === "dashed"));
        const arrows = elements.filter((element) => element.type === "arrow").sort((a, b) => a.y - b.y);
        for (let i = 1; i < arrows.length; i++) assert.ok(arrows[i].y - arrows[i - 1].y >= 90);
      }
      for (const group of sample.groups || []) {
        assert.equal(elements.find((element) => element.id === group.id)?.customData.step, group.step);
        assert.ok(elements.findIndex((element) => element.id === group.id) < elements.findIndex((element) => element.id === sample.nodes[0].id));
      }
    }
  }
  const demoReply = await chat({
    message: "介绍图灵",
    lesson: null,
    history: []
  });
  assert.match(demoReply.lesson.title, /拆解图灵/);
  assert.equal(validateLesson({
    nodes: [],
    edges: []
  }).layout, "flow");
  assert.throws(() => validateLesson({
    nodes: [],
    edges: [],
    layout: "bad"
  }), /layout/);
  console.log("通过：sequence/flow 示例真实 toSkeleton 转换、ID 唯一、每条边的箭头/标签、flow 绑定、生命线/行距、分组层级、公开 demo mock");
} finally {
  await bundle.close();
  await rm(temp, {
    recursive: true,
    force: true
  });
}
