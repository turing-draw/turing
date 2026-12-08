# 合成测试图解

`authored-course.json`、`e2e-lesson.json` 和 `code-names-lesson.json` 使用自写的“纸卡工坊”：顾客下单，工位准备纸张、描线、交接工单，最后验收归档。工位、代码名和 `examples/workshop/` 路径均为虚构测试数据，不代表真实源码或课程。

两份大型图解各有 17 步、两张图，保留大小不同的焦点、嵌套分组、回程边、子点和旧字段兼容场景。完整版本含 20 个整步分镜和 3 个子点分镜。`note-content.json`、`note-view.mjs`、`semantic-frames.mjs` 和 `glossary.json` 为同一虚构场景补充笔记、独立分镜和术语卡。

合成文字保留长短标签、Markdown 对象链接和术语链接的覆盖；旧格式的图例与范围标记继续用于检验说明块移出画布的行为。基础修订时间使用 `2000-01-01`，与实时更新用例的时间戳分开。

`e2e-lesson.json` 的两份预计算布局由当前图解重算，缓存键也只包含合成文字。其余图解在需要时计算布局。`station_*`、`link_*`、`zone_*` 和 `point_*` 是测试之间共享的标识；更新标识时须同步对应断言。

运行 `node scripts/test-public-fixtures.mjs` 检查内容来源约束、图结构、逐步子点/分镜数量和布局缓存键。修改这些数据后，还需运行笔记、播放器和相关浏览器测试。
