# 兼容分支 `ipad5-compat` · 升级指南

> ## ⛔ 不要再把这个目录同步到 `main`
>
> 2026-12-08 曾把整个 `compat/` + 启动兜底 + DOM 帧镜像合并进 `main`，
> 结果本来流畅的新 iPhone / iPad 被每帧 `readPixels` 与全屏 JPEG 编码拖到明显卡顿。
> 已撤销（`main` 的 `206caa4`）。
>
> **规则：`main` 永远只有「上游 + 外挂」，`compat/`、`addons/boot.ts`、
> `addons/diagnostics.ts`、DOM 镜像只属于本分支。**
> 需要让新设备也能看到效果时，改 `main` 的外挂即可，不要把本分支的代码 cherry-pick 回去。
> 两份预览也分开：`hanmo-addons.html`（main，新设备用）/ `hanmo-ipad5.html`（本分支，iPad5 与内嵌预览用）。

## 2026-12-09 十一次修复：写几笔后变慢（洇墨湿区累积）

根因在 `packages/render/src/paper.ts`：每笔 `markLive` 把周围 tile 标活
13.4~90 秒，`simulate()` 每帧按 `stepDT=1/240` 跑最多 8 步，每步对
`wetRects` 里每个矩形一次 shader draw → 笔画越多每帧 draw call 线性增长。

新增 `addons/paper-perf.ts`（运行时包装，原版不改）：`stepDT`→1/120、
`dryingTime`→≤6.5s、每帧最多 3 步、`wetRects` 按行合并成 ≤3 组；
autosave 10s→25s，状态行不再每秒强制同步布局。
验证：6 笔后 draw call 稳定 55/秒不再增长，全程 0 读回/编码/异常，
新设备 `paperPerf=null`。详见 `addons/README.md`「十一次修复」。

## 2026-12-09 十次修复：切笔 / 换字卡顿（默认改直出）

真机反馈「切换毛笔、换字比新 iPhone 卡」，同机装画图软件却流畅 → 不是硬件。
拆掉五层额外开销：**浮层强制注入的 `backdrop-filter`**（A9 上每帧重算模糊）、
**默认仍开的 DOM 镜像**（点 canvas 切笔被误判成写字 → 高频截图编码）、
**字帖 1024 大纹理被每个滑杆 input 重建 + generateMipmap**、
**滑杆 input 走 refresh→place 强制同步布局**、
**换字两次离屏重绘 + readPixels 的揉纸动画**。

现在默认 **「镜像·关」＝ WebGL 直出**（零读回、零编码），浮层改不透明纯色，
字帖降到 512 并缓存、纹理在就不重传，滑杆只做局部更新，老设备换字跳过动画。
⚠️ `preserveDrawingBuffer` 试过改 false，A9 上会黑屏，**已撤销**（原版按需渲染）。
验证：切笔 / 换字 / 拖滑杆 / 写字全程 `readPixels 0 / toDataURL 0 / 截图 0`，
换字只上传 1 张 512×378 纹理。详见 `addons/README.md`「十次修复」。

## 2026-12-09 九次修复：书写延迟

旧版每个 rAF 都做同步 GPU 读回 + 全屏 JPEG 编码，A9 上把手写采样挤慢；
默认「最防抖」另有约 0.11s 跟随。现改为：rAF 只计数、截图走降采样 +
`toBlob` 异步、书写时不做同步读回；浮层加「镜像」三态
（**关＝WebGL 直出零延迟**）与「跟手」滑杆（直调原版 `setStabilizer`）。
详见 `addons/README.md`「九次修复」。`main` 干净版不受影响。

## 2026-12-08 八次修复：黑屏真因确定，前七轮全错

真机堆栈 `texImage2D[native code] → upload → get → text → build`：
`gfx/sprites.ts` 的 `SpriteCache` 用 OffscreenCanvas 作 2D scratch，
而 WebKit 16 的 WebGL2 `texImage2D` **不接受 OffscreenCanvas**，抛
`TypeError: Type error` 后 rAF 循环停摆（帧 4/9、画布 0 像素）。

修复在 `compat/polyfills.ts`：本分支一律禁用 OffscreenCanvas（改用等价的
`HTMLCanvasElement`），并新增 `texImage2D` 包装，把 ImageBitmap / ImageData
转成普通画布，任何异常都用纯像素数组重载兜底、渲染帧不再中断。
**原版源码一行未改**，诊断面板新增「纹理上传」计数行。
验证：模拟老 WebKit 故障下所有上传都是 HTMLCanvasElement、0 JS 异常、像素 100%。

## 2026-12-08 七次修复：纠正误判 + 抓到可定位的堆栈

四张新诊断证明上一轮「load reject」没发生（事件里没有 load 失败），
`TypeError: Type error` 来自渲染帧且 rAF 循环因此停摆。本轮：
全局异常保留 `stack + filename:lineno`、L3 不再覆盖异常、rAF 回调加 try/catch 并
有限重启、load 包装增加 5 秒超时兜底。详见 `addons/README.md`「七次修复」。
**下一张截图请展开「⚙ 诊断」，把「JS异常」那一行的完整堆栈发来**——现在能定位到具体行。

## 2026-12-08 六次修复：黑屏真凶不在渲染层

三份设备诊断证明 GPU / WebGL2 / 上下文都正常（离屏红色读回 255,0,0,255），
真正原因是 `DeskScreen.load()` 的 `Promise.all` 被 `TypeError: Type error` 打断，
`loaded` 永为 false、纸没铺出来。修复在 `addons/install.ts` 的运行时包装：
失败时记录堆栈并降级铺空纸；L3 无限重试风暴同步停掉。
**前几轮的 DOM 帧镜像对「load 失败」型黑屏无效**，保留只为确实不合成图层的宿主，
且已降频到 1.2s、判空后静止。详见 `addons/README.md`「六次修复」。

## 先回答那个问题：以后拉原库最新版，会不会破坏这个分支？

**不会。** 分支不会被删、不会被覆盖（我们只 push 新分支，不 force push），
冲突面被压到了 `apps/web/src/main.ts` 的**两行 import**，半分钟就能解决。

原因是这个仓库被刻意分成三层，上游永远碰不到：

| 层 | 内容 | 上游会不会改 |
|---|---|---|
| 上游基线 | `6c64247` 的全部文件 | 会（这是我们要跟的） |
| 外挂 `addons/` | 满墨 + 随机字帖，`main.ts` 一行 `import './addons/install'` | 不会 |
| 兼容 `compat/` | 本目录，`main.ts` 一行 `import './compat'` | 不会 |

兼容层**没有 import 任何原版模块，也没有被任何原版模块 import**；
`packages/`、`apps/web/src/desk/`、`app.ts`、shader、构建脚本全部一行未改。
它只是在 `new App(canvas)` 之前往全局补了几个 Safari 缺的 API，
运行时包装，不改类、不改函数签名。

## 上游出新版时的标准动作

```bash
# 1. main：纯上游 + 外挂，先跟上原库
git checkout main
git fetch upstream
git rebase upstream/main          # 冲突最多在 main.ts 的那一行 import，保留即可

# 2. 兼容分支：rebase 到新的 main 上
git checkout ipad5-compat
git rebase main                   # 同样最多是 main.ts 两行 import，保留两行

# 3. 验证并推送（令牌已存好，不用再登 GitHub）
./gh_push.sh ipad5-compat
```

`git rebase` 不会丢分支历史；兼容层的 commit 会自动重放到新基线上。

## 什么情况下需要动 `compat/`

只有当上游**开始使用新的、Safari 16.4+ 才有 Web API** 时，才在
`polyfills.ts` 里补一条（同现有写法：先检测原生实现，没有再补）。
常见候选：`ResizeObserver`、`Array.prototype.at`、`Object.hasOwn`、
`CanvasRenderingContext2D.reset`、`marker-segment` 等。

如果上游把 `createContext` 或 `pixelRatio` 整个重写了，`webgl.ts` /
`low-power.ts` 的运行时包装可能**静默失效**（不会崩，只是老设备上又变卡或白屏），
真机复测一遍即可，改动的仍然只是 `compat/` 里的文件。

## 这个分支具体补了什么

针对 iPad 第五代（A9，iPadOS 16 Safari）：

1. **WebGL2 白屏**（最关键）：原版 `createContext` 强查
   `EXT_color_buffer_float`，而 iOS WebKit 只保证 16 位半浮点，
   老设备上只上报 `EXT_color_buffer_half_float`。本项目所有 FBO 都是
   `RGBA16F/RG16F/R16F`，本来就是半浮点，所以这条门禁判错了扩展名。
   `webgl.ts` 运行时包一层 `getContext`，让门禁在缺 32 位扩展时接受半浮点扩展；
   FBO 的 `checkFramebufferStatus` 仍照常校验。
2. **`roundRect()`**：Safari 16.4 才有，原版 6 处调用（笔头、橡皮、笺纸格子、画廊卡片）。
3. **`OffscreenCanvas`**：Safari 16.2–16.6 只是部分支持，2D 可能拿不到 context；
   实测不可用就关掉它，让原版走 `HTMLCanvasElement`。
4. **`createImageBitmap` 的 `premultiplyAlpha` 选项**：Safari on iOS 17 才支持，
   老版本忽略或抛错时降级为无选项解码（字帖是透明底+不透明字，视觉无差）。
5. **`crypto.randomUUID` / `structuredClone`**：补齐纯数据兜底。
6. **像素比 2 → 1**：A9 上像素量降到 1/4，笔触按 cm 布局，手感不变；
   `?fullfx` 可关掉降级。
7. `-webkit-backdrop-filter`：外挂浮层在 iOS Safari 上需要前缀。

新设备上一律走浏览器原生实现，行为与 `main` 完全一致。

## 验证

`pnpm typecheck`（三个包）、`pnpm --filter @hanmo/web build` 均通过；
浏览器内自检可看 `window.__hanmoIPad5Compat`。
真机上建议再开一次「大雪」样例：它带逐帧雪特效，A9 上仍会吃力，
属于可预期的性能边界，不是兼容 bug。

## 2026-12-08 六次修复：真 Safari 也黑 → 双环境镜像

真机 Safari 截图（`帧4 · 1536×1828` 纯黑）证明上一版只在 `embedded` 开镜像是错的。
现在 `mirrorEnabled = embedded || oldIOS`；本文件 `webgl.ts` 相应在老 iOS Safari
也设 `preserveDrawingBuffer:true`（供 DOM 镜像与 `readPixels` 软件截图读取），
老 iOS 的 `loseContext` 空操作保持。其余兼容逻辑不变。
三级兜底与诊断面板见 `addons/README.md`「六次修复」。

## 2026-12-08 五次修复：镜像卡住与反复刷新

`boot.ts` 的镜像注册提前到 60ms、加独立轮询兜底（原版按需渲染停在几帧也能出图）、
`webglcontextlost` 每会话最多重载一次、单文件预览剔除 3.5MB 样例资源（6.0MB→1.1MB）。
`compat/` 这轮没有改动，兼容逻辑保持；详见 `addons/README.md`「五次修复」。

## 2026-12-08 四次修复：内嵌 webview 不合成 WebGL 图层

真机截图 `帧4 · 768×948 · 非Safari环境` 表明：启动、存储、绘制都已正常，
帧数停在个位数是原版按需渲染的正常行为，黑屏出在宿主 webview 的合成层。
解法是 `addons/boot.ts` 的 **DOM 帧镜像**（把 WebGL 帧同步成全屏 `<img>`，
`pointer-events:none`），本文件的 `webgl.ts` 相应在 `embedded` 环境给 context
加 `preserveDrawingBuffer:true`。真 Safari 下两者都不启用。
详见 `addons/README.md`「四次修复」。

## 2026-12-08 三次调整：兼容层两个分支共用

真机反馈「还是只有外挂」后确认：main 分支在 iPad5 上会因
`EXT_color_buffer_float` 门禁直接白屏。因此 `compat/` 现在 **main 与 ipad5-compat 都带**，
`main.ts` 两行 import 一致；这样以后从 Gitee / GitCode / Pages 默认部署任何一个分支，
iPad5 都能起来。`ipad5-compat` 仍保留为明确的兼容快照分支。

为避免影响新设备，`low-power.ts` 的 dpr 2→1 现在**只在老 iOS（iPadOS ≤16.x）
或 `?lowpower` 时生效**；桌面 / iPadOS 17+ / Chrome 分辨率不变，`?fullfx` 可强制关闭。

## 与 main 共用的新默认（2026-12-08）

本分支已 cherry-pick 了 main 上的 `31b7d06`，所以两个分支默认完全一致：

- 纸：**洒金红宣**（`sajin`）
- 压感：**最沉稳**（0）；防抖：**最强**（1）
- 浮层「换」＝换字 **+ 铺一张干净的新纸**

升级时要保留的清单因此变成 4 处（前两行是 import，后两行是默认纸）：

1. `apps/web/src/main.ts` → `import './addons/install';`
2. `apps/web/src/main.ts` → `import './compat';`
3. `packages/core/src/models.ts` → `defaultSheet()` 里 `paperID: 'sajin'`
4. `apps/web/src/app.ts` → `store.create('试笔', 'sajin', ...)`

详见 `apps/web/src/addons/README.md`。

## 2026-12-08 二次修复（真机反馈）

iPad 第 5 代 / iPadOS 16.7.16 上「只看见外挂浮层、原版空白」的根因是
原版 `ArtworkStore` 的 `indexedDB.open` 在老 WebKit 上失败/挂起，
`store.ready` 永不 resolve，画廊与书桌都不画；外挂是独立 DOM，所以只剩它。

修复落在 **`addons/boot.ts`**（两个分支共用，main.ts 第一行 import）：
内存版 IDB 兜底 + `onsuccess` setter 派发 + Compression Streams 直通 +
`window.__hanmoBoot` 启动诊断 + `.fatal` 层级抬到浮层之上。
`compat/` 里的 WebGL / polyfills / 低电量设置保持不变。

模拟「禁用 IndexedDB」「open 永不返回」两种老 Safari 场景，
配合原有的老 API 模拟，三种情况都是 `desk=true` / `boot.phase=ok` / 0 页面错误；
`file://` 单文件预览和 http 托管产物都验证过。

升级清单因此变成 5 处（见 `addons/README.md`）：第一行 boot import、
addons install import、compat import（仅本分支）、`defaultSheet()` 的 sajin、
「试笔」的 sajin。
