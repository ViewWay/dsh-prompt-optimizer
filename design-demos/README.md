# design-demos

输入栏（composer）设计探索，纯本地原型，不接持久化、不接生产代码。

| 文件 | 用途 |
| --- | --- |
| `composer-directions.html` | 三个输入栏方向的静态对比稿 |
| `composer-tuner.html` + `.css` + `.js` | 交互调参原型：活的输入栏预览 + 左侧调参 + 插件主动推荐 / 行内补全模拟 + 推荐事件记录 + 参数导入导出 |
| `composer-design-params.schema.json` | 导出 JSON 的字段定义；`$comment` 标出每个字段落在 composer 宿主还是 `PromptOptimizerSettings` 提案 |
| `composer-tuner-dark-float.jpg` | 深色 · 推荐卡浮在输入框上方 |
| `composer-tuner-paper-inline-picker.jpg` | 暖灰 · 推荐卡内嵌 · 角色选择器打开 · 行内灰色补全 |
| `composer-tuner-mobile-card.png` | 420 px 窄屏 · 推荐卡两列布局 |

调参流程：左侧改参数 → 预览即时生效 → 「复制参数」→ 回到对话粘贴。反向：「导入参数」粘回 JSON，按 schema 校验后应用。
