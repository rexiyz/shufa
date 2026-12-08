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
}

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
};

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
}

/** 把主画布缩到 32×32 抽样，判断 WebGL 缓冲里到底有没有像素。 */
function samplePixels(): number {
  if (!mirrorCanvas || !sampleCanvas) return 0;
  try {
    const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 0;
    ctx.drawImage(mirrorCanvas, 0, 0, 32, 32);
    const d = ctx.getImageData(0, 0, 32, 32).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) {
      // 黑色背景 #1b1c1d 与透明都算「没画面」
      if (d[i] > 42 || d[i + 1] > 42 || d[i + 2] > 42) lit++;
    }
    return lit / (32 * 32);
  } catch { return 0; }
}

/** 只计数 + 在回调刚画完时抓帧，不改原版任何行为。 */
function countFrames() {
  const orig = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb: FrameRequestCallback) => orig((t) => {
    boot.frames++;
    cb(t);
    if (!boot.embedded || !mirrorCanvas || !mirrorImg) return;
    // 前几帧每次都抓，尽快出图；之后节流，避免 iPad5 上编码太频繁。
    const now = performance.now();
    if (boot.frames > 4 && now - lastShot < 300) return;
    lastShot = now;
    try {
      const lit = samplePixels();
      boot.pixels = `${Math.round(lit * 100)}%`;
      if (lit < 0.01) {
        boot.mirror = 'empty';
        return;
      }
      const url = mirrorCanvas.toDataURL('image/jpeg', 0.72);
      if (url.length < 2000) return; // 明显是空图
      mirrorImg.src = url;
      mirrorImg.style.display = 'block';
      boot.mirror = 'ok';
      boot.snapshots++;
    } catch { /* 快照失败：保持 WebGL 原样 */ }
  });
}

/** WebGL 上下文丢失：原版只 preventDefault 等 restored，老设备上常常等不到。 */
function watchContextLoss() {
  document.addEventListener('webglcontextlost', (e) => {
    boot.contextLost = true;
    boot.error = 'WebGL 上下文丢失（GPU 资源被回收）';
    if (boot.phase === 'ok') boot.phase = 'failed';
    const t = e.target as HTMLCanvasElement;
    // 给浏览器一点时间自己恢复；没恢复就自动重载一次。
    window.setTimeout(() => {
      const gl = t && t.getContext ? (t.getContext('webgl2') as WebGL2RenderingContext | null) : null;
      if (!gl || gl.isContextLost()) location.reload();
    }, 1800);
  }, true);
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
