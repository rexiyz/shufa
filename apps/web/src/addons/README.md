# 练字外挂 · `main`（干净版）

> **分支分工（重要）**
> - **`main` = 上游最新版 + 外挂，仅此而已。** 不含任何兼容层、WebGL 补丁、
>   DOM 镜像、GPU 读回、像素抽样、启动定时器。新设备（iPhone / iPad 新系统 /
>   桌面浏览器）请用这个分支，与原版性能完全一致。
> - **`ipad5-compat`** = `main` + `apps/web/src/compat/` 全套兼容层 + 启动兜底 +
>   DOM 帧镜像 + 设备诊断。**只给 iPad 第五代 / iPadOS 16 / 第三方内嵌预览用**，
>   因为它要不断读回画布，会明显拖慢本来流畅的设备。

之前把兼容层同步进 `main` 是错误决定，已撤销：`main` 回到 `31b7d06` 的干净结构
（上游 `6c64247` + 9 个 `addons/` 文件 + 3 处一行改动），只额外保留
「浮层靠左半透明」和一行纯字符串内核标识。

## 这个分支有什么

- **一直满墨**：运行时接管耗墨，砚台 / 涮笔 / 逼墨动效照常，笔永远不空
- **随机常用字半透明临摹**：复用原版 copybook 通道，499 常用字，不写进作品存档
- **默认**：洒金红宣 `sajin`、压感最沉稳 `0`、防抖最强 `1`
- **「换」**：换一个常用字 + 铺一张干净新纸（复用原版 `changeSheet`）
- **浮层**：默认展开、靠左半透明、可拖动 / 收起 / 归位，位置记住
- **底部一行内核标识**：纯字符串解析 UA，mount 时写一次，零 WebGL / 零定时器

## 对原版的改动（升级时只需保留这 4 处）

| 文件 | 改动 |
|---|---|
| `apps/web/src/main.ts` | 末尾一行 `import './addons/install';` |
| `packages/core/src/models.ts` | `defaultSheet()` 里 `paperID: 'sajin'` |
| `apps/web/src/app.ts` | `store.create('试笔', 'sajin', ...)` |
| `apps/web/src/addons/` | 整个目录原样保留 |

**没有** `compat/` 目录、**没有** `addons/boot.ts`、**没有** `addons/diagnostics.ts`。
`packages/render`、`desk/`、shader、存档格式、构建脚本一行未改。
上游更新时正常 `rebase`，保留上表 4 处即可。

## 为什么 `main` 不能带兼容层

`ipad5-compat` 的 DOM 帧镜像需要在每个绘制帧后做 `drawImage` / `readPixels` /
全屏 `toDataURL`，并常驻轮询定时器。在 GPU 与 CPU 都宽裕的新设备上这是纯浪费，
iOS 真 Safari 上还会造成明显掉帧与「反复刷新」的观感。这类代码只应存在于
明确需要它的分支，用 `?` 开关或「默认不启用」都不够 —— 代码本身就不该在 `main`。

## 两份预览文件

- `hanmo-addons.html` ← 本分支构建，**新设备用这个**
- `hanmo-ipad5.html` ← `ipad5-compat` 构建，只给 iPad5 / 内嵌预览用

两者内容不同、体积不同；如果你拿到的 `addons.html` 里出现「⚙ 诊断」「镜像·自动」
或状态行写着「DOM镜像出图」，说明拿错了文件。
