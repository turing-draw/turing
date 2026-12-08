import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import dgram from 'node:dgram';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { freePort } from './lib/preview.mjs';
import { pickToc, waitBreathe, breatheIds } from './e2e/helpers.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';

// The host iframe is our shell; the authored document runs in its only child frame.
const innerFrame = async iframe => {
  const shell = await (await iframe.elementHandle()).contentFrame();
  for (let i = 0; i < 100 && !shell.childFrames().length; i++) await new Promise(r => setTimeout(r, 20));
  return shell.childFrames()[0];
};

const fixture = JSON.parse(await readFile('scripts/fixtures/html-explanation.json', 'utf8'));
const port = await freePort();
process.env.VITE_TURING_MODE = 'cloud';
const server = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-html-explanation', server: { host: '127.0.0.1', port, strictPort: true } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 820, height: 1180 }]) for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport, locale: 'zh-CN', reducedMotion: 'reduce' });
    let data = structuredClone(fixture);
    if (viewport.width === 1440 && theme === 'light') {
      data.lesson.diagrams = [{ id: 'main', title: '当前图' }, { id: 'other', title: '其他图' }];
      data.lesson.nodes.push({ id: 'remote', label: '其他图节点', shape: 'rectangle', step: 1, diagram: 'other' });
    }
    const requests = [], warnings = [];
    await page.route('https://html-network.invalid/**', route => { requests.push(route.request().url()); return route.abort(); });
    page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()); });
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/session/current') return route.fulfill({ json: data });
      if (path === '/api/rev') return route.fulfill({ json: { ok: true, sessionId: data.sessionId, updatedAt: data.updatedAt } });
      if (path === '/api/sessions') return route.fulfill({ json: [] });
      return route.fulfill({ json: { ok: true, mode: 'cloud' } });
    });
    const url = `http://127.0.0.1:${port}/?theme=${theme}${viewport.width === 820 ? '&embed=1' : ''}`;
    await page.goto(url, { timeout: NAV_TIMEOUT_MS });
    await page.waitForFunction(() => window.__dlApi?.getSceneElements().some(e => e.id === 'output'));
    await pickToc(page, 1);
    const iframe = page.locator('.dl-html-explanation iframe');
    await iframe.waitFor();
    const frame = await innerFrame(iframe);
    await frame.waitForFunction(() => document.body.dataset.executed === 'yes');
    assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts');
    assert.match(await frame.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'), /default-src 'none'/);
    assert.equal(await frame.locator('html').getAttribute('data-theme'), theme);
    assert.equal(await frame.locator('html').getAttribute('lang'), 'zh');
    assert.equal(await frame.locator('html').getAttribute('data-reduced-motion'), 'true');
    await page.waitForFunction(() => document.querySelector('.dl-html-explanation iframe').getBoundingClientRect().height > 100);
    assert.ok((await iframe.boundingBox()).height <= viewport.height * .7 + 1);
    assert.equal(await page.locator('.dl-html-fallback').count(), 1);
    await page.locator('.dl-html-fallback summary').click();
    assert.equal(await page.locator('.dl-html-fallback').getByText('是传递的数据。', { exact: false }).isVisible(), true);
    await page.locator('.dl-html-fallback summary').click();
    if (process.env.OUT) {
      await mkdir(process.env.OUT, { recursive: true });
      await page.screenshot({ path: `${process.env.OUT}/html-${viewport.width}-${theme}.png` });
    }
    if (viewport.width === 1440 && theme === 'light') {
      assert.equal(await frame.evaluate(() => { try { return !!parent.document; } catch { return false; } }), false, 'opaque origin isolates parent DOM');
      assert.equal(await frame.evaluate(async () => { try { await fetch('https://html-network.invalid/fetch'); return true; } catch { return false; } }), false);
      await frame.evaluate(() => { const image = new Image(); image.src = 'https://html-network.invalid/image'; document.body.append(image); });
      // Inline images the spec allows must load through both layers' policies (the inner srcdoc inherits the shell's).
      assert.deepEqual(await frame.evaluate(async () => {
        const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
        const svg = URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>'], { type: 'image/svg+xml' }));
        const load = src => new Promise(done => { const image = new Image(); image.onload = () => done(image.naturalWidth); image.onerror = () => done(0); image.src = src; });
        return [await load(png), await load(svg)];
      }), [1, 4], 'data: and blob: images load');
      const originalHeight = (await iframe.boundingBox()).height;
      await frame.locator('#grow').click();
      await page.waitForFunction(() => document.querySelector('.dl-html-explanation iframe').getBoundingClientRect().height >= innerHeight * .7 - 1);
      assert.ok((await iframe.boundingBox()).height > originalHeight);
      assert.ok(await frame.evaluate(() => document.scrollingElement.scrollHeight > innerHeight), 'long document scrolls inside iframe');
      await frame.evaluate(() => document.querySelector('#extra').style.height = '0px');
      await page.waitForFunction(() => document.querySelector('.dl-html-explanation iframe').getBoundingClientRect().height < 400);
      assert.deepEqual(requests, [], 'CSP blocks fetch and remote image before network');

      // Forged source, unlisted type/key, malformed height and unknown/cross-graph ids.
      const baseline = await page.evaluate(() => window.__dlApi.getSceneElements().map(e => [e.id, e.strokeWidth]));
      const breatheBefore = await breatheIds(page);
      assert.ok(!breatheBefore.includes('output'), '当前步焦点是 input，点击前 output 不应在叠加层');
      await page.evaluate(() => {
        const iframe = document.querySelector('.dl-html-explanation iframe');
        for (const data of [{ type: 'node', id: 'missing' }, { type: 'node', id: 'remote' }, { type: 'term', id: 'toString' }, { type: 'key', key: 'F5' }, { type: 'height', height: Infinity }, { type: 'unlisted', id: 'output' }]) {
          window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { channel: 'turing-html', ...data } }));
        }
        window.dispatchEvent(new MessageEvent('message', { source: window, data: { channel: 'turing-html', type: 'node', id: 'output' } }));
      });
      assert.deepEqual(await page.evaluate(() => window.__dlApi.getSceneElements().map(e => [e.id, e.strokeWidth])), baseline);
      assert.deepEqual(await breatheIds(page), breatheBefore, '伪造消息不应改变呼吸灯叠加层');
      assert.equal(await page.locator('.dl-term-popover').count(), 0);
      await frame.locator('[data-node]').click();
      // #193 起框高亮在呼吸灯叠加层，画布描边保持原值；再等 strokeWidth===4 会一直超时。
      await waitBreathe(page, 'output');
      assert.deepEqual(await page.evaluate(() => window.__dlApi.getSceneElements().map(e => [e.id, e.strokeWidth])), baseline, '点 data-node 后画布描边保持原值');
      await frame.locator('[data-term]').click();
      await page.locator('.dl-term-popover').waitFor();
      assert.equal(await page.locator('.dl-term-title').innerText(), '消息');
      await page.keyboard.press('Escape');
      await page.locator('.dl-term-popover').waitFor({ state: 'detached' });
      assert.equal(await iframe.count(), 1);
      // Pressing blank space or an ordinary control inside the HTML closes the popover too.
      for (const target of ['body', '#grow']) {
        await frame.locator('[data-term]').click();
        await page.locator('.dl-term-popover').waitFor();
        await frame.locator(target).click({ position: target === 'body' ? { x: 5, y: 5 } : undefined });
        await page.locator('.dl-term-popover').waitFor({ state: 'detached' });
      }
      await frame.evaluate(() => document.querySelector('#extra').style.height = '0px');
      assert.equal(await iframe.count(), 1);

      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('radio', { name: '暗色', exact: true }).click();
      await frame.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      await page.keyboard.press('Escape');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await frame.waitForFunction(() => document.documentElement.dataset.reducedMotion === 'false');
      assert.equal(frame.isDetached(), false, 'theme/motion changes preserve frame');
      await page.emulateMedia({ reducedMotion: 'reduce' });

      // Card handles remain outside the frame and still resize/drag the card.
      const card = page.locator('.dl-pr-card'), before = await card.boundingBox();
      const grip = await page.locator('.dl-pr-resize-sw').boundingBox();
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(grip.x - 70, grip.y + 35, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction(width => document.querySelector('.dl-pr-card').getBoundingClientRect().width > width + 20, before.width);
      const resized = await card.boundingBox();
      const head = await page.locator('.dl-pr-heading').boundingBox();
      await page.mouse.move(head.x + 15, head.y + 12);
      await page.mouse.down();
      await page.mouse.move(head.x - 65, head.y + 52, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction(({ x, y }) => {
        const r = document.querySelector('.dl-pr-card').getBoundingClientRect();
        return Math.abs(r.x - x) > 10 || Math.abs(r.y - y) > 10;
      }, resized);
      assert.equal(frame.isDetached(), false, 'resizing/dragging preserves the frame');

      await frame.locator('[data-node]').focus();
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.point === 'send');
      assert.equal(frame.isDetached(), true, 'switching point destroys previous frame');
      assert.equal(await iframe.count(), 1, 'inactive deck sections have no running frames');
      let pointFrame = await innerFrame(iframe);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('radio', { name: 'English', exact: true }).click();
      await pointFrame.waitForFunction(() => document.documentElement.lang === 'en');
      assert.equal(pointFrame.isDetached(), false, 'language change with no html_en updates the same frame');
      await page.getByRole('radio', { name: '中文', exact: true }).click();
      await pointFrame.waitForFunction(() => document.documentElement.lang === 'zh');
      await page.keyboard.press('Escape');
      await pointFrame.locator('button').focus();
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.point === 'receive');
      assert.equal(pointFrame.isDetached(), true);
      pointFrame = await innerFrame(iframe);
      await pointFrame.locator('body').click();
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(() => document.querySelector('.dl-pr-card')?.dataset.step === '2');
      assert.equal(pointFrame.isDetached(), true, 'switching step destroys frame');
      assert.equal(await iframe.count(), 0);
      await pickToc(page, 1);
      const closing = await innerFrame(iframe);
      await closing.locator('button').first().focus();
      await page.keyboard.press('Escape');
      await iframe.waitFor({ state: 'detached' });
      assert.equal(closing.isDetached(), true, 'Escape from iframe closes card');

      // Changing UI language selects authored English; reload uses the same sandbox.
      await page.goto(url + '&lang=en', { timeout: NAV_TIMEOUT_MS });
      await pickToc(page, 1);
      const english = await innerFrame(iframe);
      await english.getByText('Message transfer').waitFor();
      assert.equal(await english.locator('html').getAttribute('lang'), 'en');
      data.lesson.steps[0].html = '中'.repeat(70000);
      delete data.lesson.steps[0].html_en;
      await page.goto(url, { timeout: NAV_TIMEOUT_MS });
      await pickToc(page, 1);
      assert.equal(await iframe.count(), 0, 'oversized HTML uses Markdown');
      assert.ok(await page.locator('.dl-pr-body .dl-link[data-ids="output"]').isVisible());
      assert.ok(warnings.some(w => w.includes('200 KiB')));

      // Navigation escape attempts. Top navigation, popups and link clicks never leave the sandbox.
      // Self-navigation (location / open('_self') / meta refresh, to http(s), data: or blob:) is refused
      // by the shell's frame-src before any request; if the engine then swaps in an error document,
      // the shell reports it and the host falls back to Markdown. Either way nothing is fetched.
      data = structuredClone(fixture);
      data.lesson.steps[0].html = "<!doctype html><html><body><p id=orig>原始内容</p><a id=link href='https://html-network.invalid/link'>链接</a><script>window.results={};try{top.location='https://html-network.invalid/top';results.top='ok'}catch(e){results.top='blocked'}try{parent.location='https://html-network.invalid/shell';results.shell='ok'}catch(e){results.shell='blocked'}results.popup=String(window.open('https://html-network.invalid/popup'));document.body.dataset.executed='yes';</script></body></html>";
      const outcomes = [];
      for (const escape of ["location.href='https://html-network.invalid/self'", "window.open('https://html-network.invalid/self-open','_self')",
        "const m=document.createElement('meta');m.httpEquiv='refresh';m.content='0;url=https://html-network.invalid/refresh';document.head.append(m)",
        "location.href='data:text/html,<img src=https://html-network.invalid/data>'",
        "location.href=URL.createObjectURL(new Blob(['<img src=https://html-network.invalid/blob>'],{type:'text/html'}))"]) {
        requests.length = 0;
        await page.goto(url, { timeout: NAV_TIMEOUT_MS });
        await pickToc(page, 1);
        const nav = await innerFrame(iframe);
        await nav.waitForFunction(() => document.body.dataset.executed === 'yes');
        assert.deepEqual(await nav.evaluate(() => window.results), { top: 'blocked', shell: 'blocked', popup: 'null' });
        await nav.locator('#link').click();
        await page.waitForTimeout(200);
        assert.equal(await nav.locator('#orig').count(), 1, 'link click does not navigate');
        await nav.evaluate(code => { (0, eval)(code); }, escape).catch(() => {});
        await page.waitForTimeout(800);
        assert.deepEqual(requests, [], `no request leaves the sandbox: ${escape}`);
        assert.equal(new URL(page.url()).pathname, '/', 'top page not navigated');
        assert.equal(page.context().pages().length, 1, 'no popup opened');
        const kept = !nav.isDetached() && await nav.locator('#orig').count() === 1;
        const dropped = await iframe.count() === 0 && await page.locator('.dl-pr-body .dl-link[data-ids="output"]').isVisible();
        assert.ok(kept || dropped, `authored frame either stays on its document or is replaced by Markdown: ${escape}`);
        outcomes.push(kept ? 'kept' : 'markdown');
      }
      console.log(`navigation attempts: ${outcomes.join(', ')}`);

      // WebRTC egress: ICE/STUN is UDP, outside CSP and page.route. A local UDP socket stands in for a
      // STUN server; the bridge removes RTC* before authored code, and a nested frame cannot restore it.
      const udp = dgram.createSocket('udp4'); let stunPackets = 0; udp.on('message', () => stunPackets++);
      await new Promise(done => udp.bind(0, '127.0.0.1', done));
      try {
        const stun = `stun:127.0.0.1:${udp.address().port}`;
        const offer = W => `try{const pc=new ${W}.RTCPeerConnection({iceServers:[{urls:'${stun}'}]});pc.createDataChannel('x');pc.createOffer().then(o=>pc.setLocalDescription(o)).then(()=>results.push('offer'),e=>results.push('offer-error'))}catch(e){results.push(e.name)}`;
        data.lesson.steps[0].html = `<!doctype html><html><body><p>rtc</p><script>window.results=[typeof RTCPeerConnection,typeof webkitRTCPeerConnection,typeof RTCDataChannel];${offer('window')};document.body.insertAdjacentHTML('beforeend','<iframe></iframe>');try{const W=window[0];${offer('W')}}catch(e){results.push('nested-'+e.name)}document.body.dataset.executed='yes';<\/script></body></html>`;
        await page.goto(url, { timeout: NAV_TIMEOUT_MS });
        await pickToc(page, 1);
        const rtc = await innerFrame(iframe);
        await rtc.waitForFunction(() => document.body.dataset.executed === 'yes');
        await page.waitForTimeout(1500);
        const rtcResults = await rtc.evaluate(() => window.results);
        assert.equal(stunPackets, 0, 'no STUN/UDP packet leaves the sandbox');
        assert.deepEqual(rtcResults.slice(0, 3), ['undefined', 'undefined', 'undefined'], 'RTC interfaces removed before authored scripts');
        assert.ok(!rtcResults.includes('offer'), `no peer connection created: ${JSON.stringify(rtcResults)}`);

        // Known residual risk (docs/html-explanation.md): a nested srcdoc frame has fresh globals and its
        // own inline script can still reach STUN. Reported, not asserted, so the spec stays honest.
        stunPackets = 0;
        data.lesson.steps[0].html = `<!doctype html><html><body><iframe srcdoc="<script>try{const pc=new RTCPeerConnection({iceServers:[{urls:'${stun}'}]});pc.createDataChannel('x');pc.createOffer().then(o=>pc.setLocalDescription(o))}catch(e){}<\/script>"></iframe><script>document.body.dataset.executed='yes'<\/script></body></html>`;
        await page.goto(url, { timeout: NAV_TIMEOUT_MS });
        await pickToc(page, 1);
        await (await innerFrame(iframe)).waitForFunction(() => document.body.dataset.executed === 'yes');
        await page.waitForTimeout(1500);
        console.log(`residual risk: nested srcdoc WebRTC STUN packets = ${stunPackets}`);

        // Host URL (session/stream query) must not reach any layer through baseURI, URL or referrer.
        data.lesson.steps[0].html = `<!doctype html><html><body><iframe srcdoc="<p>nested</p>"></iframe><script>document.body.dataset.executed='yes'<\/script></body></html>`;
        await page.goto(url + '&session=host-secret-session&stream=host-secret-stream', { timeout: NAV_TIMEOUT_MS });
        await pickToc(page, 1);
        const leakInner = await innerFrame(iframe), leakShell = leakInner.parentFrame();
        await leakInner.waitForFunction(() => document.body.dataset.executed === 'yes' && frames.length === 1);
        const nested = leakInner.childFrames()[0];
        await nested.waitForLoadState();
        for (const [name, f] of [['shell', leakShell], ['author', leakInner], ['nested srcdoc', nested]]) {
          const seen = await f.evaluate(() => [document.baseURI, document.URL, document.referrer, location.href].join(' '));
          assert.ok(!seen.includes('host-secret') && !seen.includes('127.0.0.1'), `${name} layer must not see the host URL: ${seen}`);
        }
      } finally { udp.close(); }
    }
    await page.close();
    console.log(`PASS HTML browser ${viewport.width}x${viewport.height} ${theme}${viewport.width === 820 ? ' embed' : ''}`);
  }
} finally { await browser?.close(); await server.close(); }
