// 图标：index.html 引用的 favicon / Apple 图标 / manifest 图标都在 public/ 里，尺寸和格式对得上（与官网同一枚图标）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url));
const html = read('index.html').toString();
for (const href of ['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png', '/site.webmanifest']) assert.ok(html.includes(`href="${href}"`), `index.html 缺 ${href}`);
const pngSize = buf => { assert.equal(buf.subarray(1, 4).toString(), 'PNG'); return [buf.readUInt32BE(16), buf.readUInt32BE(20)]; };
assert.deepEqual(pngSize(read('public/apple-touch-icon.png')), [180, 180]);
const manifest = JSON.parse(read('public/site.webmanifest'));
for (const icon of manifest.icons.filter(i => i.type === 'image/png')) {
  const n = Number(icon.sizes.split('x')[0]);
  assert.deepEqual(pngSize(read(`public${icon.src}`)), [n, n], icon.src);
}
assert.ok(manifest.icons.some(i => i.sizes === '512x512') && manifest.icons.some(i => i.sizes === '192x192'));
const ico = read('public/favicon.ico');
assert.equal(ico.readUInt16LE(2), 1, 'favicon.ico 不是 ICO');
const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + i * 16] || 256).sort((a, b) => a - b);
assert.deepEqual(sizes, [16, 32, 48]);
const svg = read('public/favicon.svg').toString();
assert.match(svg, /fill="#6965db"/, 'favicon.svg 应是官网的紫色图标');
console.log('PASS icons: favicon.ico 16/32/48, favicon.svg, apple-touch 180, manifest 192/512');
