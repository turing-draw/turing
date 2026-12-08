import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { routeLocalHost } from './lib/local-host-route.mjs';

const requests = [];
const host = 'demo.turing.cztcode.com';
const server = createServer((req, res) => {
  requests.push([req.headers.host, req.url]);
  if (req.url === '/probe.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end('window.probe = { host: location.host, origin: location.origin };');
  } else {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<link rel="icon" href="data:,"><script type="module" src="/probe.js"></script>');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext();
  await routeLocalHost(context, host, port);
  const page = await context.newPage();
  const base = `http://${host}:${port}`;
  const response = await page.goto(base + '/?probe=1');
  assert.equal(response.status(), 200);
  await page.waitForFunction(() => window.probe);
  assert.equal(page.url(), base + '/?probe=1');
  assert.deepEqual(await page.evaluate(() => window.probe), { host: `${host}:${port}`, origin: base });
  assert.deepEqual(requests, [[`${host}:${port}`, '/?probe=1'], [`${host}:${port}`, '/probe.js']]);
  console.log('PASS local host routing: document and module reach loopback with original browser origin and Host');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
