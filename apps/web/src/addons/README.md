# 练字外挂 · 默认与升级清单

最新版（含 `ipad5-compat` 分支）的默认手感：

- **纸**：洒金红宣（`sajin`）—— 熟宣加工、吸墨 0.1、最沉稳，喜庆题字用。
- **压感**：最沉稳（灵敏度 `0`，笔面板滑块最左「沉稳」）。
- **防抖**：最强（`1`，滑块最右「强」），低通滤波时间常数 0.11s，手抖基本看不出。
- **换**：浮层「换」＝换一个常用字 **+ 铺一张干净的新纸**（复用原版换纸动画，清掉上一张墨迹）。
- 满墨、随机常用字半透明临摹、浮层可拖动等保持原样。

## 2026-12-09 十一次修复：「一开始快，写几笔又慢」——洇墨湿区累积

上一轮拆掉五层开销后初始很快，但真机反馈**写几笔之后逐渐变慢**。
这不是残留的 DOM 开销，是**原版洇墨物理模拟随笔画线性累积**：

```
每落一笔 → applyStamps() → markLive(box, now + dryingTime)
  → 笔周围的 tile 变成「活」，默认活 13.4 秒（上限 90 秒）
  → simulate() 每帧按 stepDT = 1/240 追物理步（60fps 下 4 步/帧，
    掉帧时最多 8 步/帧），**每一步**都对 wetRects 里每个矩形
    做一次全屏 shader draw（scissor 限制）
  → 笔画越多 → 活 tile 越多 / wetRects 越多 → 每帧 draw call 线性增长，
    而且抬笔后还要持续跑十几秒
```

诊断脚本实测：第 1 笔后 `live=36`、第 3 笔 `live=56`、wetRects 4→7，
每秒 draw call 在 0~150 之间剧烈波动，帧数只有约 20fps。
A9 上 draw call 的 CPU/driver 开销远大于像素填充，所以「越写越卡」。

**新增 `addons/paper-perf.ts`（独立文件，运行时包装，原版一行未改）**，
由 `onDesk()` 调用，只对老 iPad / 内嵌 webview 生效：

| 项 | 原版 | 老设备 | 效果 |
|---|---|---|---|
| `stepDT` | 1/240 | 1/120 | 60fps 下 4 步/帧 → 2 步，draw call 减半（simClock 仍按真实 dt 累加，物理总时间守恒） |
| `dryingTime` | 13.4~90s | ≤6.5s | 活 tile 更快释放，不再跨笔画累积 |
| `simulate(dt)` | `min(dt,0.05)`，最多 8 步 | 夹到 `3×stepDT` | 掉帧时不「越慢越追步、越追越慢」 |
| `wetRects` | 4~7 个 | 按行合并成 ≤3 组 | 减少每步 draw call，保留局部性、不扩成整张纸 |

附带：`autosave` 10s → 25s（`save()` 会 readHalves 整张 RGBA16F +
离屏重绘缩略图 + gzip + IndexedDB，停笔后触发一次就是明显卡顿；
关页面/切后台时原版 visibilitychange 仍立即保存，数据不丢）；
状态行文本变化不再调 `place()`（原每秒一次强制同步布局）、定时器 1000→1500ms；
满墨兜底 1000→2000ms；镜像关闭时清掉 1.2s 空轮询。
诊断面板新增「纸面限流」行：`step=120Hz 干燥6.5s 湿区≤3 存25s`。

**⚠️ 没动的**：`InkRecording`（书写回放数据）、`undoStack`、
每笔 `beginUndoStep` 的整张 wet/dry 快照 —— 这些是原版功能，
裁剪会破坏回放/撤销，只靠延后 autosave 降低其触发频率。

**验证**（真机 UA，计数器挂 `drawArrays` / `readPixels` / `toDataURL` / `toBlob`）：
- 连续 6 笔：每秒 draw call `135→103→44→55→55→55`，**第 3 笔后完全平坦**；
  `live` 稳定 36~43 不再增长、`wetRects` 恒 3（旧版 36~56 / 4~7 且波动）
- 全程 `readPixels 0 / toDataURL 0 / toBlob 0`，0 JS 异常，画面与墨迹完整
- 新 iPhone UA：`paperPerf=null`（不启用限流）；`main` 干净版 0 异常、无此模块
- 镜像三态切换仍即时出图（`mirror=ok`、快照 2、0 异常）

## 2026-12-09 十次修复：「切笔 / 换字比新 iPhone 卡」——五层额外开销

真机反馈：能写字了，但**切换毛笔、换字**明显卡顿，而同一台 iPad 装画图软件很流畅。
说明不是硬件问题，是我们叠上去的开销。逐项定位并拆掉：

| # | 开销 | 为什么卡 |
|---|---|---|
| 1 | **浮层毛玻璃** `backdrop-filter:blur(12px)` | `compat/low-power.ts` 无条件注入前缀版，盖在实时 WebGL 画布上；画布每变一帧都要重算整块模糊，A9 上最典型的掉帧源 |
| 2 | **默认仍开 DOM 镜像** | 第九轮默认还是「自动」。原版所有 UI（含笔架、切换毛笔）都画在 canvas 里，`watchWriting()` 把「点笔」也判成写字 → 45ms 抽样 + 80ms JPEG 编码全速跑。而 `texImage2D` 根因修好后 WebGL 本来就正常显示，镜像从头到尾多余 |
| 3 | **字帖大纹理反复重建** | `applyGlyphCopybook` 每次都新建 1024×1350 画布、重画 N 字、再 `deleteTexture + texImage2D + generateMipmap`；而 `applyAll` 由浮层每个滑杆 `input` 触发 —— 拖一下墨量就重传一张 5MB 纹理 |
| 4 | **滑杆每帧强制同步布局** | `changed()` → `refresh()` → `place()` 读 `offsetWidth/offsetHeight`，`input` 事件每帧一次 |
| 5 | **换字走揉纸动画** | 原版 `changeSheet` 先 `snapshot()` 两次：每次离屏重绘整张纸再 `gl.readPixels` 读回（实测 736×544 ×2） |

**改动（只在 `ipad5-compat`，`main` 不动）：**

- **默认改为「镜像·关」＝ WebGL 直出**（`state.mirror='off'` + 一次性迁移旧 auto/on，
  `boot.mirrorChoice` 初值同步改 off）。`watchWriting` 在非镜像状态下完全不介入。
  需要备份的用户仍可点按钮切「开」，即时出图、**不需要重载**。
- 浮层去掉 `backdrop-filter`（改不透明纯色 `#181613`），并删掉 `low-power.ts` 里
  那条强制注入；切「关」时顺手移除全屏 canvas 的 `will-change/translateZ(0)` 合成层 CSS。
- 字帖：长边 1024 → **512**（面积 1/4），按「字+排布+尺寸」缓存画布（最多 8 张），
  **纹理还在就绝不重传**；浓度只改配置、墨量/满墨完全不碰纹理；`rev` 不再随机。
- 滑杆 `input` 走 `lightChanged()`：只改数值文本 + 应用外挂，不做全量 `refresh/place`。
- 老 iPad / 内嵌 webview 的「换」直接 `clearSheet()`，**跳过揉纸动画**；
  新设备与 `main` 分支仍保留原版动画。

**⚠️ 撤销了一个看似合理的优化**：曾把 `preserveDrawingBuffer` 在直出时改成 false
想省一份缓冲，实测 A9 / WebKit16 上**画布直接黑掉**（只剩浮层和工具栏）——
原版是按需渲染，不是每帧重画，合成完缓冲被清空就没了。已恢复原版值 true，
并在 `compat/webgl.ts` 写明原因，防止以后再踩。

**验证**（真机 UA，计数器挂 `readPixels` / `toDataURL` / `toBlob` / `texImage2D`）：
- 默认：`镜像·关`、`blur=none`、`preserve=true`、完整书桌出图、0 JS 异常
- **点 canvas 切换毛笔**：读回 0、编码 0、纹理 0、截图 0
- **换字**：`readPixels 0`（跳过动画），只上传 **1 张 512×378** 字帖纹理
  （原为 1024 大纹理 + 两次 736×544 离屏重绘）
- **拖墨量 / 浓度滑杆各 10 次**：字帖纹理重建 **0 次**
- **真实书写**：读回 0、编码 0、截图 0，帧数正常推进
- 切「镜像·开」：不重载即 `DOM镜像出图 ✓`；再切回「关」立刻生效
- 新 iPhone UA 与 `main` 干净版：0 异常，未受影响

## 2026-12-09 九次修复：能写字了，但笔画有延迟

黑屏修好后真机反馈「笔画有延迟」。两个叠加原因：

1. **DOM 镜像太重**：旧版 `countFrames()` 每个 rAF 回调都跑 `captureFrame(true)`，
   内含 `sampleGL()` 的同步 `gl.readPixels`（等 GPU）与全屏 `toDataURL`
   同步 JPEG 编码；A9 上一帧阻塞上百毫秒，手写采样被挤掉。诊断面板展开时
   还会每 2s 再做一次 GPU 读回。满墨兜底定时器 150ms 唤醒一次也是主线程噪声。
2. **默认「最防抖」本身让笔迹慢跟**：`packages/core/src/stroke.ts` 的低通
   `steady = stabilizer² × 0.11`，默认 `stabilizer=1` → 约 0.11s 跟随。

**改动（只在 `ipad5-compat`，`main` 不动）：**

- `boot.ts`：rAF 回调只计数 + 渲染异常兜底，**首图之后不再抓帧**；
  `captureFrame` 改为 32×32 轻量抽样 + 签名去重，GPU 读回每 2s 最多一次，
  诊断抽样在书写时直接返回缓存；截图改为**降采样 + `toBlob` 异步**
  （书写时最长边 640、静止 1024），带防重入与 600ms 超时解锁，
  不再用同步全屏 `toDataURL`；首图/切换/抬笔恢复不依赖 rAF（原版按需渲染，
  静止后可能一帧都不请求）。
- 新增 `watchWriting()`：书写期间不读 GPU、不做同步编码；浮层新增「镜像」按钮
  三态 **自动（轻量高频镜像约 80ms）/ 关（WebGL 直出、零截图、最跟手）/
  开（持续镜像）**，即时生效并持久化到 `state.mirror`。
  ⚠️ 当时默认仍是「自动」——下一轮实测发现这才是切笔卡顿的主因，默认已改为「关」。
- 浮层新增「跟手」滑杆，直接调原版 `session.setStabilizer(v)`
  （同时更新 `brushState`、`localStorage` 和原版面板）；默认手感仍是原先的
  「最沉稳 + 最防抖」，由用户自己拖，不擅自改既定默认值。
- `full-ink.ts` 兜底定时器 150ms → 1000ms。

**验证**（真机 UA 模拟、计数器挂 `readPixels` / `toDataURL` / `toBlob`）：
- 自动模式书写期间：`readPixels 0`、`toDataURL 0`、`toBlob 8`（异步）、
  帧 61 正常推进、镜像持续更新、0 报错
- 切「镜像·关」：书写期间三项计数全 0，状态行 `WebGL 直出 ✓ 零截图（最跟手）`
- 切「镜像·开」：复用已有帧立即恢复显示，状态不再卡「等待首帧」
- 「跟手」拖到 0.25：`localStorage` 与 `brushState.stabilizer` 同步生效
- 新 iPhone UA 与 `main` 干净版：完全无镜像、0 异常

## 2026-12-08 八次修复：堆栈到手，真因是 `texImage2D` 不吃 OffscreenCanvas

23:48–23:49 六张诊断终于给出完整堆栈（iPad 16.7.16 内嵌 WKWebView 与
Mac Safari 16.6.2 **一字不差**）：

```
TypeError: Type error
  texImage2D[native code]
  upload → get → text → build / gaugeColumn      (index.html:1730)
```

`upload/get/text` 就是 `apps/web/src/gfx/sprites.ts` 的 `SpriteCache`。
它的构造函数写的是
`typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1,1) : <canvas>`，
而 **Safari / WebKit 16 的 OffscreenCanvas 2D 可用、但 WebGL2 的
`texImage2D` 不接受 OffscreenCanvas 作 TexImageSource**，一传就抛 TypeError。
`App.frame()` 没有兜底 → rAF 循环当场停摆 → 帧 4/7/9 卡住、画布 0 像素，
而离屏 GPU 自检仍是红色 255,0,0,255。这解释了为什么两个完全不同的宿主都黑。

旧 `guardOffscreenCanvas()` 用 `probe.getContext('2d')` 判断「2D 可用就放行」，
恰好放过了这个坑 —— 前七轮都在渲染层瞎猜，根因其实只是一个 source 类型。

**改动（只在 `ipad5-compat`，`main` 不动）：**

1. `compat/polyfills.ts`：本兼容分支**一律禁用 OffscreenCanvas**，让 SpriteCache
   的 scratch 本来就是普通 `HTMLCanvasElement`（2D 小画布，功能等价、性能无差）。
2. 新增 `installTexImage2DFallback()`：包 `WebGL2RenderingContext.prototype.texImage2D`，
   只拦 6 参数 DOM-source 重载。遇到 OffscreenCanvas / ImageBitmap / ImageData
   先转普通画布；任何抛错都用 9 参数纯像素数组重载兜底（全透明贴图），
   **保证渲染帧绝不因纹理上传中断**。原版一行未改。
3. 诊断面板新增「纹理上传」行：`禁Offscreen / 转换 / 兜底` 三个计数。

**验证**（真机 UA + 精确模拟老 WebKit 的 `texImage2D` 拒绝 OffscreenCanvas）：
- 上传 source **全部是 `HTMLCanvasElement`**，OffscreenCanvas 上传 **0 次**，
  `JS异常=空`、rAF 重启 0 次、2D100%/GPU100%（内嵌 WKWebView）
- Mac 真 Safari（`mirror=off`）同样零异常、帧数持续增长到 25
- 更极端的「所有 DOM source 都抛」：像素兜底 34 次、渲染循环不断、像素仍 100%
- 正常环境与新 iPhone UA 回归：0 报错；`main` 干净版 `texSafe=null`（完全未受影响）

## 2026-12-08 七次修复：上一轮判断错了，真机没有 load reject

23:33–23:35 四张新诊断（Mac Safari 16.6.2 ×2、iPad 16.7.16 内嵌 WKWebView ×2）
推翻了上一轮的结论：

- 事件里**没有「load 失败」**，只有 `书桌打开 · 已加载=false`（那是 onDesk 打日志时
  load 还没完成的正常状态）→ `desk.load()` 既没 reject 也没 resolve。
- `启动 ok 帧4 / 帧13`、`错误:TypeError: Type error`、离屏 GPU 自检仍正常、
  `mirror=off` 的 Mac Safari 一样 0% → 异常来自**渲染帧**，不是宿主合成层。
- 旧版 `window.onerror` 只存 `e.message`，把 `stack` / `filename:lineno` 全丢了；
  L3 又用「GPU 缓冲无像素」把 `boot.error` 覆盖掉 —— 所以连着几轮只能看到
  一句 `Type error`，没法定位。

**这轮三个改动（都在 `ipad5-compat`，`main` 不动）：**

1. `boot.ts` 全局异常监听保留 **完整堆栈 + 文件行列号**，写进
   `boot.jsError` / `boot.jsWhere`；L3 改写到独立的 `boot.mirrorError`，
   绝不覆盖真实异常。诊断面板新增「JS异常 / 渲染判定 / load」三行，事件流扩到 14 条。
   浮层状态行只要 `jsError` 存在就显示来源（Mac Safari 的 `mirror=off` 也能看到）。
2. `countFrames()` 给 rAF 回调包 try/catch：原版 `App.frame()` 的 `render()` 抛异常时
   没有兜底，rAF 不再续 → **渲染循环永久停摆**（帧 4 / 13 停住的机制）。
   现在记录堆栈并有限次（3 次）重启同一个回调，画面有机会自己恢复。
3. `install.ts` 的 load 包装从「只 catch reject」改为 **reject + 5 秒不返回双兜底**，
   两种情况都降级铺空纸，并接入统一的 `recordJsError`。

**验证**（真机 UA 模拟）：
- 全局抛 `TypeError`：诊断面板拿到 `at <anonymous>:4:11` 级堆栈，状态行显示
  `JS异常 window.error · ... · 点⚙诊断看堆栈`，`boot.error` 不再被 L3 覆盖
- 让 `desk.load()` 永不 resolve：`5s 未返回` → `loadRecovered=true`、`loaded=true`、像素 100%
- 直接给 rAF 传抛错回调：`jsWhere=rAF/render`、重启 3 次、堆栈入档
- 正常环境回归：`DOM镜像出图 ✓`、2D100%/GPU100%、0 报错

## 2026-12-08 六次修复：真凶是 `desk.load()` 被一个 `TypeError` 打断

三份设备诊断（iPad 16.7.16 元宝内嵌 WKWebView ×2、Mac 真 Safari 16.6.2 ×1）一致：

- `WebGL2=true · lost=false · err=0 NO_ERROR`，离屏 GPU 自检 **红色 255,0,0,255 正常**
- 主画布 `2D 0% / GPU 0%`，`FBO=默认framebuffer`，`mirror=off` 的真 Safari 同样黑
- 事件：`书桌打开 · 纸 sajin · 已加载=false`，启动错误 **`TypeError: Type error`**
- `L3 放弃` 每 600ms 一条，从 40s 持续到 128s（上百次）

两个完全不同的宿主都 0% → **不是宿主不合成 WebGL 图层，是应用根本没画出那一帧**。
前面几轮的 DOM 镜像 / `translateZ(0)` / resize 重画全在做无用功。

真正原因：`DeskScreen.load()` 用
`Promise.all([loadInk, loadFine, loadRecording, loadCopybook])`，
Safari 16.x 上任一子任务抛 `TypeError: Type error`（存档解压 / 解码），
整个 `load()` reject → `paper.layOut()` 不执行、`loaded` 永为 false → 渲染循环画空帧。

**修法（`addons/install.ts`，不改原版任何一行）**：运行时包一层 `DeskScreen.prototype.load`。
- 成功原样透传；
- 失败把 `e.stack` 写进 `dlog` / `window.__hanmoBoot.error`，浮层与「⚙ 诊断」直接可见；
- 然后**降级铺一张干净空纸**（`paper.layOut(w,h,null,null,null)` + `loaded=true` + `invalidate`），
  纸、格线、砚台、毛笔、桌面立刻出现，外挂字帖随后照常贴。

**同时停掉卡顿源**：L3 判过 `empty` 后彻底静止（不再 `dispatchEvent(resize)` 逼原版重画）、
重画上限 6→2、轮询 300ms→1200ms。诊断里的上百次重试不会再出现。

验证（故障注入让 `desk.load()` 的 Promise.all 首项 reject `TypeError('Type error')`）：
- 内嵌 WKWebView：`loadFailed="Type error"` → `loadRecovered=true`、`loaded=true`、
  `2D100%/GPU100%`、字帖在、0 报错
- **真 Safari（`mirror=off`、完全不跑镜像）**：同样 `loadRecovered=true`、`loaded=true`、0 报错
  → 证明修的是根因，与镜像无关
- 正常环境回归：`loaded=true`、像素 100%、L3 次数 1、无 resize 风暴

## 2026-12-08 二次修复：iPad5「只有外挂、没有原版」

真机（iPad 第 5 代 / iPadOS 16.7.16）反馈：浮层在，原版画布一片空白。
根因**不是外挂**：原版 `ArtworkStore` 构造时立刻 `indexedDB.open(...)`，
老 WebKit / `file://` / 隐私模式下这一步失败或永不返回，
`store.ready` 就永远不 resolve，画廊与书桌都不画；外挂是独立 DOM，所以只剩它。

`addons/boot.ts`（**必须在 main.ts 第一行 import**）解决：
- 包 `indexedDB.open`：原生成功用原生；抛错 / onerror / 1.5s 超时 → 内存版 IDB，
  作品列表镜像到 localStorage，`store.ready` 一定 resolve；
- 用 `onsuccess` 属性 setter 派发结果，避开老 WebKit 的「handler 与结果错序」；
- `CompressionStream` / `DecompressionStream` 缺失时直通（写入不压缩、读取不解压，数据一致）；
- `window.__hanmoBoot` 记录启动状态，浮层底部会显示「原版已启动 / 未启动：原因」；
- `.fatal` 层级抬到浮层之上，浮层自身降到 `z-index:40`，错误页不再被盖住。

模拟验证（三种存储环境 × 老 Safari API 组合）：全部 `desk=true`、`fatal=false`、
`boot.phase=ok`、0 页面错误、默认 `sajin` / 压感 0 / 防抖 1 / 字帖在。
`file://` 单文件预览与 http 托管产物都跑过。

## 2026-12-08 三次修复：「已启动」但画布全黑

真机截图显示浮层写「原版已启动 · 原生存储」，说明 IndexedDB 兜底已生效、
`App.showDesk` 成功，但整块画布仍是纯黑。这是**渲染层**问题，不是启动问题。
两个高危点：

1. `boot.ts` 上一版 `probeWebGL()` 会**新建一个临时 WebGL2 context 再主动
   `loseContext()`**。iPadOS 16 对同时存在的 context 很敏感，这一下很可能把
   主画布一起回收 → 不抛任何 JS 错误、画布全黑。已删除，改为 `reportCanvas(canvas)`
   只从已有主画布读信息（版本、drawingBuffer 尺寸、是否 lost），全程只读。
2. 原版 `rebuild.ts` / `desk/paperSwap.ts` 在铺样例墨、换纸动画收尾时也会
   新建临时 context 再 `loseContext()`。`compat/webgl.ts` 在老 iOS 上把
   `WEBGL_lose_context.loseContext` 变成空操作（只是少一次主动释放，功能不受影响）。

另外 `boot.ts` 现在统计 `requestAnimationFrame` 帧数、监听 `webglcontextlost`
（丢失后 1.8s 未恢复自动重载），浮层状态行会写出
「帧数 · 画布尺寸 · 是否上下文丢失 · 是否非 Safari 环境」，并加了「⟳ 重载」按钮。
以后再黑屏，一张截图就能定位，不用猜。

用真实 iPadOS 16.7.16 UA + 老 Safari API + 三种存储环境验证：
全部 `desk=true`、`fatal=false`、`frames>10`、`buffer=1024×768`、`loseContext=()=>{}`、
0 页面错误；http 托管与 `file://` 单文件都跑过。

## 2026-12-08 四次修复：「非Safari环境 · 帧4 · 768×948」仍全黑

真机截图的状态行给出了决定性信息：`原版已启动 · 原生存储 · 帧4 · 768×948 · 非Safari环境`。

- **帧4 不是卡死**：原版是按需渲染（`frame()` 末尾只有 `wantsFrame / flight / desk.active`
  才继续 `invalidate()`），书桌静止时画完就停，帧数停在个位数是设计如此。
- **768×948 不是 0×0**：画布尺寸正常。
- **没有任何 JS 错误**：绘制命令全部提交成功。

所以黑屏锁定为：**第三方 App「代码/预览」内嵌 webview 不把 WebGL 图层合成到页面上**。
DOM 浮层正常、canvas 整块纯黑 —— 这是宿主环境的限制，不是应用逻辑错误。

修法是绕开合成层，加一层 **DOM 帧镜像**（`boot.ts`）：
- 在原版每次绘制刚结束（同一个 rAF 回调内、合成之前）把主画布快照成 JPEG，
  贴到覆盖全屏的 `<img id="ha-gl-mirror">`；图片是 DOM，宿主一定会合成。
- `pointer-events:none`，手写事件仍落到 WebGL 画布；前 4 帧每帧抓，之后 300ms 节流。
- `compat/webgl.ts` 在内嵌环境给 context 加 `preserveDrawingBuffer:true`，保证快照读得到。
- 32×32 像素抽样自检：有画面 → `mirror=ok` 并显示；缓冲本身空 → `mirror=empty`，
  浮层明确写「此预览不输出 WebGL 像素，请用 Safari 打开」，不再让人猜。
- **只在非 Safari 内嵌环境启用**；真 iPad Safari / 桌面浏览器 `embedded=false`，
  完全不创建镜像、不改 context 属性。

验证（宿主 webview UA + 真 iPadOS 16.7.16 UA 对照）：
- webview：原生存储 / 禁用 IDB 两种都 `mirror=ok`、像素抽样 100%、img 已解码显示、0 错误
- 真 Safari：`mirror=off`、无镜像节点、0 错误（零影响）
- 交互：点「换」+ 手写一笔后，快照数 3→39、图片内容长度 48KB→91KB，镜像跟得上书写

## 2026-12-08 五次修复：「镜像启动中」卡住 + 「反复刷新 / 加载慢」

真机状态行 `原版已启动 · 原生存储 · 帧6 · 768×948 · 镜像启动中`，并反馈
「前面加载还很慢，看起来像反复刷新」。两个都是真问题，不是错觉：

1. **镜像永远 pending**：上一版 `registerMirrorCanvas` 要等 `reportCanvas` 在
   **1.2 秒后**才注册，而原版按需渲染、书桌静止时不再请求 rAF ——
   注册前的几帧全被跳过，注册后又没有新帧，于是永远停在「镜像启动中」。
   现在：注册提前到 **60ms**，立刻抓两次（50ms / 450ms），另有**独立 300ms
   轮询兜底**，完全不依赖原版是否继续出帧；缓冲空时主动 `dispatchEvent(resize)`
   请原版重画（App 监听 resize → invalidate），最多试 3 次才判 `empty`。
2. **无限重载循环**：上一版 `webglcontextlost` 后 1.8s 无条件 `location.reload()`，
   老 webview 里丢了 context 重载后又丢 → 一直很慢、看起来反复刷新。
   现在整个会话**最多重载一次**（sessionStorage 计数），第二次直接停在
   可诊断状态；平稳跑过 8 秒会清掉计数。
3. **加载慢 / 闪烁**：单文件预览原本把 11 个样例的 `strokes.bin` + `thumb.jpg`
   （约 3.5MB）全塞进 base64，而 `?desk` 直达书桌根本不会加载它们。
   生成器已剔除 → **6.0MB 降到 1.1MB**。另外镜像抽样签名改为 16 级量化、
   静止时抓帧间隔从 260ms 拉到 600ms、画面没变就不换 `img.src`。

验证（宿主 webview UA / 真 iPadOS 16.7.16 UA、http + `file://`）：
- 1.2 秒时 `mirror=ok`、像素 100%（不再卡住）；首图约 1.0–1.6s
- 静止 1.6 秒快照 **5→5**（零闪烁），点「换」+ 手写一笔后 5→7（跟手）
- 预置「已重载 1 次」再连发两次 contextlost：**无额外导航**、状态明确写「已停止自动重载」
- 真 Safari：`mirror=off`、无镜像节点、0 错误
- 全部 0 页面错误；默认 `sajin` / 压感 0 / 防抖 1 不变

## 2026-12-08 六次修复：真机两边都黑 → 全环境镜像 + 三级兜底 + 完整诊断

两张真机截图把上一轮的判断推翻了：
- 内嵌预览：`此预览不输出 WebGL 像素（抽样0%）· 62.9s`
- **Safari**：`原版已启动 · 原生存储 · 帧4 · 1536×1828`，画布同样纯黑

也就是说「真 Safari 零影响、不用管」是错的 —— 我上一版只在 `embedded=true`
时开镜像，Safari 那边 `mirror=off`，黑屏原样留着。这轮：

1. **两个环境都开镜像**：`mirrorEnabled = embedded || oldIOS`。
   状态行会写明原因（`老iOS Safari` / `内嵌webview` / `off（新设备/桌面）`）。
2. **修掉抽样 0% 的真 bug**：上一版定时器在 rAF 之外读到空缓冲后仍更新
   `lastShot`，把节流占掉，于是唯一能读到像素的「rAF 内、绘制刚结束」那次
   被跳过。现在只有**成功出图**才记时间，rAF 内读取只受 90ms 限速。
3. **三级兜底**：
   - L1 `drawImage(canvas)` 有像素 → `toDataURL` 贴全屏 `<img>`
   - L2 canvas 读不回但 `gl.readPixels` 有像素 → **软件截图**
     （readPixels 全屏 → 降采样到 2D canvas → JPEG），绕过 `preserveDrawingBuffer` 失效
   - L3 两条都 0 → 注入 `translateZ(0)` 合成层 CSS + 请原版重画，
     状态行写「画布无像素 · 2D0%/GPU0% · 点⚙诊断截图给我」
4. **诊断系统**（`addons/diagnostics.ts`，用户点浮层「⚙ 诊断」展开）：
   UA 全文 / 设备与 iOS 版本 / **WebKit · Safari · Chrome 内核版本** /
   WebGL VENDOR·RENDERER·VERSION·GLSL / contextAttributes / 8 个关键扩展 / 尺寸链
   （视口·dpr·canvas attr·CSS·drawingBuffer）/ GL 上限 / FBO 绑定 / gl.getError /
   **2D 与 GPU 两条独立抽样** / 一次性离屏 GPU 清屏自检 / 宿主特征 /
   最近 8 条带时间戳事件。另有「复制全文」「导出JSON」按钮，
   控制台可用 `shufaDebug()` / `shufaDebugText()` / `shufaEvents()`，
   URL 加 `?debug` 自动展开。收起浮层时「⚙ 诊断」仍可点。
5. `compat/webgl.ts` 在老 iOS Safari 也加 `preserveDrawingBuffer:true`。

验证（真 iPadOS 16.7.16 UA / webview UA / 桌面 UA，六场景）：
- iPad Safari：`mirrorMode=老iOS Safari` → **DOM镜像出图 ✓**、2D100%/GPU100%、0 错误
- webview：出图 ✓
- 模拟 canvas 读不回：`mirror=software` **软件截图出图 ✓**（2D0%/GPU100%）
- 模拟 GPU 也无像素：`mirror=empty`，文案明确
- 桌面：`mirror=off`，无镜像节点（零影响）
- `?debug`：诊断面板 29 行，含 WebKit 版本与 GPU 信息
- 全部 0 页面错误、无额外导航；静止 1.6s 仅换图 3 次（320ms 节流）

**关于「能不能直接和浏览器通讯」**：我无法主动连到你的 iPad（没有这个通道）。
但诊断可以一键复制全文或导出 JSON，你粘贴给我比截图信息更全；
若宿主能开控制台，`shufaDebug()` 也可直接取。
如果真机仍是 `2D0%/GPU0%`，把「⚙ 诊断」的文本发我 ——
其中「GPU自检」一行会判定是宿主 GPU 完全不执行绘制，还是原版渲染链路失败，
据此再决定要不要做纯 2D 降级渲染（那会另起一层，不动原版结构）。

## 顺带：浮层不再压住临摹大字

iPad 竖屏（768×948）下纸几乎占满宽度，浮层原先「水平居中」会把纸中央的
半透明临摹字整块盖住。现在默认**靠左（x=12）+ 背景降到 58% 不透明**，
只压左上角一小块米字格；砚台、清水盂、四支毛笔都不碰。
`hanmo.addons.layout.v3` 做一次性迁移：清掉旧的保存位置，之后用户拖到哪儿仍照常记住。
「收起」「↺ 归位」「拖动标题栏」全部保持。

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
需要手工保留的只有这 **5 处**（冲突都一眼能认）：

1. `apps/web/src/main.ts` **第一行** → `import { bootFailed } from './addons/boot';`（启动兜底，必须早于 `import { App }`）
2. `apps/web/src/main.ts` → `import './addons/install';`
3. `apps/web/src/main.ts` → `import './compat';`（**两个分支都带**：这样无论部署哪个分支，iPad5 都不会白屏）
4. `packages/core/src/models.ts` → `defaultSheet()` 里 `paperID: 'sajin'`
5. `apps/web/src/app.ts` → `store.create('试笔', 'sajin', ...)`

另：main.ts 的 `catch` 里多一行 `bootFailed(e);`，把错误显示到浮层。

其余 `packages/`、`desk/`、shader、存档格式、构建脚本全部原样。
如果上游把 `createContext` / `DeskSession` / `changeSheet` 整个重写，外挂只会静默降级、
不会让构建挂掉；真机复测一遍，改动仍然只落在 `addons/` 或 `compat/` 里。

## 验证

三个包 typecheck、`vite build` 通过；浏览器内自检覆盖：
默认纸 `sajin`、`pressure=0`、`stabilizer=1`、点「换」后换字且调用 `clearSheet()`、0 页面错误。
