/**
 * 启动兜底 —— 必须在任何原版模块被求值之前 import。
 *
 * iPad 第五代 / iPadOS 16.7 Safari 上最常见的「只看见外挂浮层、原版一片空白」，
 * 根因不是外挂：原版 ArtworkStore 构造时立刻 `indexedDB.open(...)`，
 * 一旦 IndexedDB 被拒绝（file://、隐私模式、老 WebKit 的存储限制），
 * `store.ready` 就永远不 resolve，画廊与书桌都不画；而外挂浮层是独立 DOM，
 * 所以只剩它孤零零挂在空白页上。
 *
 * 这里给 `indexedDB.open` 包一层：原生成功就用原生；抛错、onerror 或超时，
 * 就换成一个内存版 IDB（作品列表镜像到 localStorage）。`store.ready` 一定 resolve，
 * 原版一行都不用改。Compression Streams 在老 Safari 上缺失时也做直通兜底，
 * 免得保存墨迹时抛错。
 *
 * 同时记录启动状态到 window.__hanmoBoot，浮层会显示「原版是否起来」；
 * 并把 .fatal 的层级抬到浮层之上，错误页不再被浮层盖住。
 */
export interface BootState {
  phase: 'loading' | 'ok' | 'failed';
  error: string;
  storage: 'native' | 'memory' | 'pending';
  webgl2: boolean | null;
  /** 主渲染循环实际跑过的帧数；停在 0/1 说明画布没被绘制。 */
  frames: number;
  /** 主画布的 drawingBuffer 尺寸；0×0 就是黑屏的直接原因。 */
  buffer: string;
  contextLost: boolean;
  glVersion: string;
  /** 是否在第三方 App 的内嵌 webview 里（这类环境常不合成 WebGL 图层）。 */
  embedded: boolean;
  /** DOM 镜像状态：off=不需要，ok=已出图，empty=WebGL 缓冲本身没像素。 */
  mirror: 'off' | 'pending' | 'ok' | 'empty';
  snapshots: number;
  /** 抽样结果：非黑像素占比，用来区分「不合成」和「根本没画」。 */
  pixels: string;
  /** 本次会话因上下文丢失而重载的次数（上限 1，防止无限刷新）。 */
  reloads: number;
  /** 首张镜像出图耗时（ms），-1 = 还没出图。 */
  firstShotMs: number;
}

const RELOAD_KEY = 'hanmo.boot.reloadCount';
const readReloads = (): number => {
  try { return Number(sessionStorage.getItem(RELOAD_KEY) || 0) || 0; } catch { return 0; }
};

const boot: BootState = {
  phase: 'loading',
  error: '',
  storage: 'pending',
  webgl2: null,
  frames: 0,
  buffer: '?',
  contextLost: false,
  glVersion: '',
  embedded: false,
  mirror: 'off',
  snapshots: 0,
  pixels: '?',
  reloads: readReloads(),
  firstShotMs: -1,
};

const startedAt = performance.now();

(globalThis as any).__hanmoBoot = boot;

declare global {
  interface Window { __hanmoBoot?: BootState; }
}

// MARK: 诊断：全局错误 + fatal 层级

const css = document.createElement('style');
css.textContent =
  '.fatal{z-index:2147483000 !important;background:#1b1c1d}' +
  '#hanmo-addons .ha-status{font-size:10px;line-height:1.35;color:#8f8778;padding:2px 10px 7px}' +
  '#hanmo-addons .ha-status.ha-bad{color:#ff9b8a}';
document.head.appendChild(css);

window.addEventListener('error', (e) => {
  if (!boot.error) boot.error = String(e.message || e.type);
  if (boot.phase === 'loading') boot.phase = 'failed';
});
window.addEventListener('unhandledrejection', (e) => {
  const r: any = e.reason;
  if (!boot.error) boot.error = String((r && (r.message || r)) || 'unhandled rejection');
  if (boot.phase === 'loading') boot.phase = 'failed';
});

/** main.ts 的 catch 会调用它，把 App 构造失败的原因显示到浮层。 */
export function bootFailed(e: unknown) {
  boot.phase = 'failed';
  boot.error = String(e instanceof Error ? e.message : e);
}

/** 书桌成功打开后由 addons/install.ts 调用。 */
export function bootReady() {
  boot.phase = 'ok';
}

// MARK: IDBRequest 兼容对象
//
// 原版用 request(r) 包装：`r.onsuccess = () => resolve(r.result)` 是「先赋值、后异步触发」。
// 用属性 setter 在赋值那一刻就排定触发，彻底避开「结果已经好了但 handler 还没挂上」
// 或反过来「handler 挂上了但结果没送到」的时序问题（老 WebKit 上尤为常见）。

interface FakeRequest {
  result: any;
  error: unknown;
  onsuccess: ((e?: unknown) => void) | null;
  onerror: ((e?: unknown) => void) | null;
  onupgradeneeded: ((e?: unknown) => void) | null;
  deliver(value: any): void;
}

function fakeRequest(): FakeRequest {
  const r: any = { result: undefined, error: null, onupgradeneeded: null };
  let handler: ((e?: unknown) => void) | null = null;
  let value: any = undefined;
  let ready = false;
  let fired = false;

  const fire = () => {
    if (!ready || fired || typeof handler !== 'function') return;
    fired = true;
    r.result = value;
    try { handler(); } catch { /* 交给原版自己的错误处理 */ }
  };

  Object.defineProperty(r, 'onsuccess', {
    configurable: true,
    get: () => handler,
    set: (fn) => { handler = fn; fire(); },
  });
  Object.defineProperty(r, 'onerror', {
    configurable: true,
    get: () => null,
    set: () => { /* 内存实现不会失败 */ },
  });
  r.deliver = (v: any) => {
    if (ready) return;
    ready = true;
    value = v;
    fire();
    // 宏任务再兜一次：即使 setter 尚未被调用也不会漏。
    setTimeout(fire, 0);
  };
  return r as FakeRequest;
}

// MARK: 内存版 IndexedDB

const LS_KEY = 'hanmo.memdb.v1';
type Row = { id?: string; [k: string]: unknown };

function memoryDB(): any {
  const tables: Record<string, Map<string, unknown>> = {
    works: new Map(), folders: new Map(), blobs: new Map(),
  };
  try {
    const saved = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    for (const name of ['works', 'folders']) {
      const rows = saved[name];
      if (Array.isArray(rows)) for (const row of rows as Row[]) {
        if (row && row.id) tables[name].set(row.id, row);
      }
    }
  } catch { /* 存储不可读：空库起步 */ }

  let saveTimer = 0;
  const persist = () => {
    // 墨迹 blob 很大，只持久化作品与文件夹元数据。
    if (saveTimer) return;
    saveTimer = window.setTimeout(() => {
      saveTimer = 0;
      try {
        localStorage.setItem(LS_KEY, JSON.stringify({
          works: [...tables.works.values()],
          folders: [...tables.folders.values()],
        }));
      } catch { /* 配额满：本次会话仍可用 */ }
    }, 120);
  };

  const done = (value: any) => {
    const req = fakeRequest();
    req.deliver(value);
    return req;
  };

  const objectStore = (name: string) => {
    const t = tables[name] ?? (tables[name] = new Map());
    return {
      getAll: () => done([...t.values()]),
      get: (key: string) => done(t.get(key)),
      put: (value: Row | Blob, key?: string) => {
        const k = key ?? ((value as Row)?.id ?? '');
        t.set(k, value);
        if (name !== 'blobs') persist();
        return done(k);
      },
      delete: (key: string) => {
        t.delete(key);
        if (name !== 'blobs') persist();
        return done(undefined);
      },
    };
  };

  return {
    createObjectStore: () => ({}), // openDB 的 onupgradeneeded 会调用
    transaction: (_names: string | string[], _mode?: string) => ({ objectStore }),
  };
}

function installIndexedDBFallback() {
  const factory: any = (globalThis as any).indexedDB;
  const original = factory && typeof factory.open === 'function' ? factory.open.bind(factory) : null;

  const patchedOpen = (_name: string, _version?: number) => {
    const req = fakeRequest();
    let upgradeDone = false;

    const deliver = (db: any, isMemory: boolean) => {
      boot.storage = isMemory ? 'memory' : 'native';
      if (isMemory && !upgradeDone && typeof req.onupgradeneeded === 'function') {
        upgradeDone = true;
        // onupgradeneeded 里会读 r.result 并调用 createObjectStore
        (req as any).result = db;
        try { req.onupgradeneeded!({ target: req }); } catch { /* no-op */ }
      }
      req.deliver(db);
    };

    if (!original) {
      Promise.resolve().then(() => deliver(memoryDB(), true));
      return req;
    }

    let real: any;
    try {
      real = original(_name, _version);
    } catch {
      Promise.resolve().then(() => deliver(memoryDB(), true));
      return req;
    }

    // 原生 open 长时间不给结果（某些 iOS WebKit 会这样）也要放行，别把画廊卡死。
    const timer = window.setTimeout(() => deliver(memoryDB(), true), 1500);
    real.onupgradeneeded = (e: any) => {
      upgradeDone = true;
      (req as any).result = real.result;
      if (typeof req.onupgradeneeded === 'function') {
        try { req.onupgradeneeded(e); } catch { /* 已存在 */ }
      }
    };
    real.onsuccess = () => { clearTimeout(timer); deliver(real.result, false); };
    real.onerror = () => { clearTimeout(timer); deliver(memoryDB(), true); };
    return req;
  };

  try {
    Object.defineProperty(factory, 'open', {
      configurable: true, writable: true, value: patchedOpen,
    });
  } catch {
    // 实例不可扩展时，整体替换全局 indexedDB（原版只用 open 这一个入口）。
    try {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true, value: { open: patchedOpen },
      });
    } catch { /* 实在改不了：浮层会显示诊断 */ }
  }
}

// MARK: Compression Streams

function installCompressionFallback() {
  const g = globalThis as any;
  if (typeof g.TransformStream !== 'function') return;
  // 缺 gzip 支持时直通：写入不压缩、读取不解压，两边一致，数据不会坏。
  const Pass = class extends TransformStream<any, any> {
    constructor(_format?: string) { super(); }
  };
  if (typeof g.CompressionStream !== 'function') g.CompressionStream = Pass;
  if (typeof g.DecompressionStream !== 'function') g.DecompressionStream = Pass;
}

// MARK: 渲染诊断
//
// 绝不在这里新建 WebGL context：iPadOS 16 的 Safari 对同时存在的 context 数量很敏感，
// 之前那个「临时 canvas + loseContext()」的探测，很可能就是主画布随后全黑却不报错的元凶。
// 现在只从已经建好的主画布上读信息，全程只读。

/** 由 main.ts 在 `new App(canvas)` 之后调用。 */
export function reportCanvas(canvas: HTMLCanvasElement) {
  try {
    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
    boot.webgl2 = !!gl;
    if (gl) {
      boot.contextLost = gl.isContextLost();
      boot.buffer = `${gl.drawingBufferWidth}×${gl.drawingBufferHeight}`;
      boot.glVersion = String(gl.getParameter(gl.VERSION) || '');
      // 只读一次：清掉历史错误，不干扰渲染。
      gl.getError();
    }
  } catch (e) {
    boot.webgl2 = false;
    if (!boot.error) boot.error = String(e instanceof Error ? e.message : e);
  }
  registerMirrorCanvas(canvas);
}

// MARK: WebGL 帧镜像
//
// 有些第三方 App 的「代码/预览」内嵌 webview 能创建 WebGL2、能执行绘制命令、
// 不报任何错，但就是不把 WebGL 图层合成到页面上 —— 表现为 DOM 浮层正常、
// 画布整块纯黑（真机截图：帧4 · 768×948 · 非Safari环境）。
//
// 这里在原版每次绘制刚结束（同一个 rAF 回调内，合成之前）把主画布快照成
// 普通 JPEG，贴到一张覆盖全屏的 <img> 上。图片层是 DOM，宿主一定会合成。
// pointer-events:none 保证手写事件仍落到 WebGL 画布上，镜像只是「看得见」。
// 只统计帧数、只在内嵌环境启用，真 Safari / 桌面浏览器完全不受影响。

let mirrorCanvas: HTMLCanvasElement | null = null;
let mirrorImg: HTMLImageElement | null = null;
let sampleCanvas: HTMLCanvasElement | null = null;
let lastShot = 0;
let lastSig = '';
let quietShots = 0;
let redrawTries = 0;

/** 把主画布缩到 32×32 抽样：有画面吗、以及一个短内容签名（避免无谓换图）。 */
function samplePixels(): { lit: number; sig: string } {
  if (!mirrorCanvas || !sampleCanvas) return { lit: 0, sig: '' };
  try {
    const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { lit: 0, sig: '' };
    ctx.drawImage(mirrorCanvas, 0, 0, 32, 32);
    const d = ctx.getImageData(0, 0, 32, 32).data;
    let lit = 0, sig = 0;
    for (let i = 0; i < d.length; i += 4) {
      // 黑色背景 #1b1c1d 与透明都算「没画面」
      if (d[i] > 42 || d[i + 1] > 42 || d[i + 2] > 42) lit++;
      // 每通道降到 16 级：抗墨迹风干/玻璃动画的亚像素噪声，避免静止时误判「画面变了」。
      sig = (sig * 31 + (d[i] >> 4) + (d[i + 1] >> 4) * 3 + (d[i + 2] >> 4) * 7) >>> 0;
    }
    return { lit: lit / (32 * 32), sig: String(sig) };
  } catch { return { lit: 0, sig: '' }; }
}

/** 抓一帧贴到 DOM 图片层。不依赖原版是否继续请求 rAF —— 独立轮询兜底。 */
function captureFrame(force = false) {
  if (!boot.embedded || !mirrorCanvas || !mirrorImg) return;
  const now = performance.now();
  // 画面安静时降到 ~600ms 一次，写字时保持 ~260ms；A9 上少做 GPU 读回和 JPEG 编码。
  const interval = quietShots > 2 ? 600 : 260;
  if (!force && now - lastShot < interval) return;
  lastShot = now;
  try {
    const { lit, sig } = samplePixels();
    boot.pixels = `${Math.round(lit * 100)}%`;

    if (lit < 0.01) {
      // 缓冲里没东西：可能是 preserveDrawingBuffer 没生效、或原版还没画完。
      // 主动发 resize（App 监听 resize → invalidate）请它重画一帧，最多试 3 次。
      if (redrawTries < 3) {
        redrawTries++;
        window.dispatchEvent(new Event('resize'));
        boot.mirror = 'pending';
      } else {
        boot.mirror = 'empty';
        boot.error = 'WebGL 缓冲无像素（宿主未输出画布内容）';
      }
      return;
    }

    // 内容没变就不换 img.src：避免反复解码造成「一直在刷新」的闪烁感。
    if (!force && sig === lastSig && boot.snapshots > 0) {
      quietShots = Math.min(10, quietShots + 1);
      return;
    }
    quietShots = 0;
    lastSig = sig;

    const url = mirrorCanvas.toDataURL('image/jpeg', 0.72);
    if (url.length < 2000) return; // 明显是空图
    mirrorImg.src = url;
    mirrorImg.style.display = 'block';
    if (boot.firstShotMs < 0) boot.firstShotMs = Math.round(now - startedAt);
    boot.mirror = 'ok';
    boot.snapshots++;
  } catch { /* 快照失败：保持 WebGL 原样 */ }
}

function registerMirrorCanvas(canvas: HTMLCanvasElement) {
  mirrorCanvas = canvas;
  if (!boot.embedded) return;
  boot.mirror = 'pending';

  mirrorImg = document.createElement('img');
  mirrorImg.id = 'ha-gl-mirror';
  mirrorImg.alt = '';
  mirrorImg.style.cssText =
    'position:fixed;inset:0;width:100%;height:100%;object-fit:fill;' +
    'pointer-events:none;z-index:2;display:none;background:#1b1c1d';
  document.body.appendChild(mirrorImg);

  sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = 32;
  sampleCanvas.height = 32;

  // 上一版卡在「镜像启动中」的原因：这里直到 1.2s 后才注册，
  // 而原版按需渲染，注册前的几帧全被跳过、注册后又没有新帧 → 永远 pending。
  // 现在立刻抓一次，并用独立定时器兜底，完全不依赖 rAF 是否继续。
  window.setTimeout(() => captureFrame(true), 50);
  window.setTimeout(() => captureFrame(true), 450);
  window.setInterval(() => captureFrame(false), 300);
}

/** 只计数 + 在回调刚画完时顺手抓帧（写字时镜像更跟手），不改原版任何行为。 */
function countFrames() {
  const orig = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb: FrameRequestCallback) => orig((t) => {
    boot.frames++;
    cb(t);
    captureFrame(false);
  });
}

/** WebGL 上下文丢失：原版只 preventDefault 等 restored，老设备上常常等不到。 */
function watchContextLoss() {
  // 关键：整个会话最多自动重载一次。老 webview 里丢了 context 重载后又丢，
  // 会变成「一直很慢、看起来反复刷新」的死循环 —— 用户这次的观察不是错觉。
  document.addEventListener('webglcontextlost', (e) => {
    boot.contextLost = true;
    boot.error = 'WebGL 上下文丢失（GPU 资源被回收）';
    if (boot.phase === 'ok') boot.phase = 'failed';
    const t = e.target as HTMLCanvasElement;

    const already = boot.reloads >= 1;
    if (already) {
      boot.error = 'WebGL 上下文反复丢失（已停止自动重载）· 请用 Safari 打开';
      return; // 不再 reload，页面留在可诊断状态
    }

    window.setTimeout(() => {
      const gl = t && t.getContext ? (t.getContext('webgl2') as WebGL2RenderingContext | null) : null;
      if (!gl || gl.isContextLost()) {
        boot.reloads = 1;
        try { sessionStorage.setItem(RELOAD_KEY, '1'); } catch { /* 隐私模式 */ }
        location.reload();
      } else {
        boot.contextLost = false;
        boot.error = '';
        boot.phase = 'ok';
      }
    }, 1800);
  }, true);

  // 平稳跑过 8 秒就认为这次启动是健康的，清掉标记，让以后真偶发丢失还能重载一次。
  window.setTimeout(() => {
    if (!boot.contextLost && boot.phase === 'ok') {
      boot.reloads = 0;
      try { sessionStorage.removeItem(RELOAD_KEY); } catch { /* ignore */ }
    }
  }, 8000);
}

export function installBoot() {
  // 必须在 App 构造之前定好：compat/webgl.ts 建 WebGL context 时要读它。
  const ua = navigator.userAgent;
  boot.embedded = !/Safari/.test(ua) || /(?:CriOS|FxiOS|EdgiOS|QQBrowser|MicroMessenger)/.test(ua);
  if (boot.embedded) boot.mirror = 'pending';

  installIndexedDBFallback();
  installCompressionFallback();
  countFrames();
  watchContextLoss();
}

installBoot();
