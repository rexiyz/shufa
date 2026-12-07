# 练字外挂 · 默认与升级清单

最新版（含 `ipad5-compat` 分支）的默认手感：

- **纸**：洒金红宣（`sajin`）—— 熟宣加工、吸墨 0.1、最沉稳，喜庆题字用。
- **压感**：最沉稳（灵敏度 `0`，笔面板滑块最左「沉稳」）。
- **防抖**：最强（`1`，滑块最右「强」），低通滤波时间常数 0.11s，手抖基本看不出。
- **换**：浮层「换」＝换一个常用字 **+ 铺一张干净的新纸**（复用原版换纸动画，清掉上一张墨迹）。
- 满墨、随机常用字半透明临摹、浮层可拖动等保持原样。

## 这些默认是怎么落的

| 默认 | 落点 | 是否动了原版 |
|---|---|---|
| 洒金红宣 | `packages/core/src/models.ts` 的 `defaultSheet()` 一行 | ✅ 一行 |
| 洒金红宣（直达书桌的「试笔」） | `apps/web/src/app.ts` 一行 | ✅ 一行 |
| 最沉稳 / 最防抖 | `addons/defaults.ts` 写原版本来就读的 `hanmo.pressure` / `hanmo.stabilizer` | ❌ 纯运行时 |
| 换字 + 新纸 | `addons/install.ts` 调用原版 `changeSheet(() => paper.clearSheet())` | ❌ 纯运行时 |

`addons/defaults.ts` 用一次性标记 `hanmo.addons.defaults.v1`：首次进入把旧值也拉到 0/1，
之后用户自己在「笔」面板怎么调都保留 —— 是默认，不是锁死。

## 以后跟原库升级

上游不会有 `addons/` / `compat/` 目录，所以正常 `git pull / rebase` 不会动它们。
需要手工保留的只有这 **4 处**（冲突都一眼能认）：

1. `apps/web/src/main.ts` → `import './addons/install';`
2. `apps/web/src/main.ts` → `import './compat';`（仅 iPad5 兼容分支）
3. `packages/core/src/models.ts` → `defaultSheet()` 里 `paperID: 'sajin'`
4. `apps/web/src/app.ts` → `store.create('试笔', 'sajin', ...)`

其余 `packages/`、`desk/`、shader、存档格式、构建脚本全部原样。
如果上游把 `createContext` / `DeskSession` / `changeSheet` 整个重写，外挂只会静默降级、
不会让构建挂掉；真机复测一遍，改动仍然只落在 `addons/` 或 `compat/` 里。

## 验证

三个包 typecheck、`vite build` 通过；浏览器内自检覆盖：
默认纸 `sajin`、`pressure=0`、`stabilizer=1`、点「换」后换字且调用 `clearSheet()`、0 页面错误。
