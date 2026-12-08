# Third-party notices / 第三方声明

Turing's own source code is licensed under the [MIT License](LICENSE).
Third-party components keep their own licenses, listed below. Full license
texts and copyright notices ship inside each package (`node_modules/<name>/LICENSE*`).
图灵自身代码采用 MIT 许可；第三方组件保留各自许可，完整文本见各包内的 LICENSE 文件。

Generated from `pnpm-lock.yaml` with `pnpm licenses list` (2026-11-16).
Re-check after dependency updates.

## Runtime dependencies bundled into the web app / 打包进网页的运行时依赖

| Component | License | Notes |
|---|---|---|
| @excalidraw/excalidraw 0.18.1, @excalidraw/mermaid-to-excalidraw 3.2.0 and Excalidraw sub-packages | MIT | Copyright (c) 2020 Excalidraw |
| react, react-dom 18.3.1 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates |
| @dagrejs/dagre 3.1.3, @dagrejs/graphlib | MIT | |
| react-markdown, remark-gfm, mdast-util-from-markdown and the unified/micromark ecosystem | MIT | |
| mermaid and its MIT-licensed dependencies | MIT | |
| **elkjs 0.11.0** | **EPL-2.0** | Eclipse Layout Kernel. Not MIT. Source code: <https://github.com/kieler/elkjs> (tag `0.11.0`). Modifications to elkjs files, if any, remain under EPL-2.0. |
| dompurify | MPL-2.0 OR Apache-2.0 | Used under Apache-2.0. |
| pako | MIT AND Zlib | |
| chevrotain and @chevrotain/*, browser-fs-access, crc-32, pwacompat | Apache-2.0 | |
| d3 and d3-* modules, @ungap/structured-clone, other ISC packages | ISC | |
| d3-array, d3-path, d3-sankey, d3-shape, d3-ease, rw, source-map-js | BSD-3-Clause | |
| fractional-indexing | CC0-1.0 | |
| robust-predicates | Unlicense | |
| tslib | 0BSD | |
| khroma | MIT | Package metadata has no license field; upstream repository is MIT (<https://github.com/fabiospampinato/khroma>). |
| fuzzy | MIT | <https://github.com/mattyork/fuzzy> |

About 270 further transitive runtime packages are MIT-licensed; run
`pnpm licenses list --prod` for the exact list.

## Fonts / 字体

The build copies Excalidraw's font directory
(`node_modules/@excalidraw/excalidraw/dist/prod/fonts`) to
`dist/excalidraw-assets/fonts/`. Each font keeps its own license:

| Font | License |
|---|---|
| Excalifont | SIL Open Font License 1.1 |
| Virgil | SIL Open Font License 1.1 |
| Xiaolai (小赖) | SIL Open Font License 1.1 |
| Assistant | SIL Open Font License 1.1 |
| Nunito | SIL Open Font License 1.1 |
| Lilita One | SIL Open Font License 1.1 |
| Cascadia Code | SIL Open Font License 1.1 |
| Liberation Sans | SIL Open Font License 1.1 |
| Comic Shanns | MIT |

OFL fonts may be bundled and redistributed but not sold by themselves, and
modified versions may not use the Reserved Font Names.

## Development-only tools / 仅开发使用

Not part of the built web app or the Worker bundle:

- wrangler (MIT OR Apache-2.0) pulls in miniflare → **sharp 0.35.5 (Apache-2.0)**
  with prebuilt **libvips (LGPL-3.0-or-later)** binaries (`@img/sharp-libvips-*`).
  They are installed for local tooling only and are not redistributed by this
  project. If you redistribute them (for example in a container image), follow
  LGPL-3.0 obligations.
- lightningcss (MPL-2.0), eslint and related packages (MIT / Apache-2.0 / BSD-2-Clause),
  stylelint (MIT), typescript (Apache-2.0), vite / rolldown (MIT), playwright (Apache-2.0).

## Content / 内容

- `src/static/turing-self.json` (the "Turing explains itself" demo) is written for
  this project and is covered by the MIT License together with the code.
- `src/samples/*.json` are short sample lessons written for this project.
  Names of third-party projects mentioned in them belong to their owners.
- Test fixtures under `scripts/fixtures/` are synthetic: their prose is generated
  filler text and contains no real course material.
