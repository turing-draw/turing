// 首屏提速（11-11）：Excalidraw 字体随站点一起发布到 /excalidraw-assets/fonts/，不再先连 esm.sh。
// index.html 设置 window.EXCALIDRAW_ASSET_PATH；本地缺文件时 Excalidraw 仍会回退到它自带的 CDN 地址。
import { cpSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function excalidrawFontsDir(root = process.cwd()) {
  return join(root, 'node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod', 'fonts');
}

export function selfHostExcalidrawFonts() {
  let outDir = 'dist', root = process.cwd();
  return {
    name: 'turing-self-host-excalidraw-fonts',
    apply: 'build',
    configResolved(config) { root = config.root; outDir = resolve(config.root, config.build.outDir); },
    writeBundle() {
      const from = excalidrawFontsDir(root);
      if (!existsSync(from)) throw new Error(`找不到 Excalidraw 字体目录：${from}`);
      cpSync(from, join(outDir, 'excalidraw-assets', 'fonts'), { recursive: true });
    },
  };
}
