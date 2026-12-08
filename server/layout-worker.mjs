import { parentPort } from "node:worker_threads";
import { computeGroupLayout } from "../src/lib/groupLayoutCore.ts";

// The same implementation and ELK version as the browser fallback.
let queue = Promise.resolve();
parentPort.on("message", ({ id, lesson }) => {
  queue = queue.then(async () => {
    try { parentPort.postMessage({ id, layout: await computeGroupLayout(lesson) }); }
    catch (error) { parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) }); }
  });
});
