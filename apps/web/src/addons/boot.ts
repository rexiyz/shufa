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
import { dlog, registerSampler } from './diagnostics';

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
  /** DOM 镜像状态：off=完全直出，live=书写时高频轻量镜像，ok/software=静止帧。 */
  mirror: 'off' | 'live' | 'pending' | 'ok' | 'software' | 'empty';
  snapshots: number;
  /** 抽样结果：非黑像素占比，用来区分「不合成」和「根本没画」。 */
  pixels: string;
  /** 两条独立抽样：2D drawImage 读回 / gl.readPixels 直接读 GPU。 */
  lit2d: string;
  litGPU: string;
  /** 本次会话因上下文丢失而重载的次数（上限 1，防止无限刷新）。 */
  reloads: number;
  /** 首张镜像出图耗时（ms），-1 = 还没出图。 */
  firstShotMs: number;
  /** 是否老 iOS（iPadOS ≤16.x）：决定要不要开启兼容与镜像。 */
  oldIOS: boolean;
  /** 镜像启用原因，诊断里直接看得到。 */
  mirrorMode: string;
  /** 全局 JS 异常的完整堆栈（含文件/行号），不再只留一句「Type error」。 */
  jsError: string;
  /** 异常来自哪里：window.error / unhandledrejection / rAF / desk.load。 */
  jsWhere: string;
  /** L3 渲染诊断单独存，绝不覆盖真正的 JS 异常。 */
  mirrorError: string;
  /** 镜像策略：auto=书写时直出/静止时镜像；on=持续镜像；off=完全直出。 */
  mirrorChoice: 'auto' | 'on' | 'off';
  /** 手指是否正落在画布上（书写中不做任何截图/GPU 读回）。 */
  writing: boolean;
  /** 纹理上传兜底统计（compat 层写入）。 */
  texSafe?: { offscreenDisabled: boolean; converted: number; fallbacks: number };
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
  lit2d: '?',
  litGPU: '?',
  reloads: readReloads(),
  firstShotMs: -1,
  oldIOS: false,
  mirrorMode: 'off',
  jsError: '',
  jsWhere: '',
  mirrorError: '',
  mirrorChoice: 'off', // 与 state 默认一致：直出
  writing: false,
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

/** 把异常记成「一句话 + 完整堆栈」，并写进事件流；诊断面板能直接截图给回。 */
export function recordJsError(e: unknown, where: string) {
  const err = e as any;
  const msg = String((err && (err.message || err)) || e || 'unknown');
  const stack = String((err && err.stack) || '').replace(/\s+/g, ' ').slice(0, 420);
  const full = `${where}: ${msg}${stack ? ' | ' + stack : ''}`;
  if (!boot.jsError) { boot.jsError = full; boot.jsWhere = where; }
  if (!boot.error || /^GPU|^WebGL 上下文/.test(boot.error)) boot.error = msg;
  dlog(`JS异常 ${full}`);
}

window.addEventListener('error', (e) => {
  const err = (e as ErrorEvent).error as any;
  const msg = String((e as ErrorEvent).message || e.type);
  const stack = String((err && err.stack) || '').replace(/\s+/g, ' ').slice(0, 420);
  const loc = `${(e as ErrorEvent).filename || ''}:${(e as ErrorEvent).lineno || 0}:${(e as ErrorEvent).colno || 0}`;
  if (!boot.jsError) {
    boot.jsError = `window.error: ${msg} | ${stack || '(无stack)'} | ${loc}`;
    boot.jsWhere = 'window.error';
    dlog(`JS异常 ${boot.jsError}`);
  }
  if (!boot.error) boot.error = msg;
  if (boot.phase === 'loading') boot.phase = 'failed';
});
window.addEventListener('unhandledrejection', (e) => {
  const r: any = e.reason;
  const msg = String((r && (r.message || r)) || 'unhandled rejection');
  const stack = String((r && r.stack) || '').replace(/\s+/g, ' ').slice(0, 420);
  if (!boot.jsError) {
    boot.jsError = `unhandledrejection: ${msg} | ${stack || '(无stack)'}`;
    boot.jsWhere = 'unhandledrejection';
    dlog(`JS异常 ${boot.jsError}`);
  }
  if (!boot.error) boot.error = msg;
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
      dlog(`画布 buf ${boot.buffer} · ${String(gl.getParameter(gl.VERSION)).slice(0, 40)}`);
    }
  } catch (e) {
    boot.webgl2 = false;
    if (!boot.error) boot.error = String(e instanceof Error ? e.message : e);
    dlog('画布诊断异常 ' + String(e).slice(0, 60));
  }
  registerMirrorCanvas(canvas);
}

// MARK: WebGL 帧镜像
//
// 有些第三方 App 的「代码/预览」内嵌 webview 能创建 WebGL2、能执行绘制命令、
// 不报任何错，但就是不把 WebGL 图层合成到页面上 —— 表现为 DOM 浮层正常、
// 画布整块纯黑（真机截图：帧4 · 768×948 · 非Safari环境）。
//
// 真机两张截图证明「两边都黑」：内嵌预览写「抽样0%」，
// Safari 写「帧4 · 1536×1828」也是纯黑。所以上一版「只在非 Safari 内嵌环境
// 启用镜像」是错的 —— iPad5 的 Safari 同样要开。
//
// 三级兜底：
//   L1  drawImage(canvas) 有像素 → toDataURL 贴全屏 <img>（DOM 一定合成）
//   L2  drawImage 读不回、但 gl.readPixels 有像素 → readPixels 降采样生成
//       2D canvas 再贴 <img>（软件截图，绕过 preserveDrawingBuffer 失效）
//   L3  两条都 0 → 给 canvas 加合成层 CSS、请原版重画，错误写清楚
//
// pointer-events:none 保证手写事件仍落到 WebGL 画布；新设备 / 桌面完全不动。

let mirrorCanvas: HTMLCanvasElement | null = null;
let mirrorImg: HTMLImageElement | null = null;
let sampleCanvas: HTMLCanvasElement | null = null;
let shotCanvas: HTMLCanvasElement | null = null;
let lastAttempt = 0;
let lastSuccess = 0;
let lastSrcUpdate = 0;
let lastGpuProbe = 0;
let lastObjectUrl = '';
let lastSig = '';
let quietShots = 0;
let redrawTries = 0;
let softwareTries = 0;
let cssHackDone = false;
let writeEndTimer = 0;
let recoveryTimer = 0;
let inputHooksDone = false;

/**
 * 延迟修正：auto = 只在「内嵌 webview / 老 iOS」需要镜像时启用，
 * 且**书写期间暂停镜像**（见 watchWriting），让 WebGL 画布实时显示。
 * on = 强制持续镜像（给确实不合成 WebGL 图层的宿主）；off = 完全直出。
 */
function mirrorEnabled(): boolean {
  if (boot.mirrorChoice === 'off') return false;
  if (boot.mirrorChoice === 'on') return true;
  return boot.embedded || boot.oldIOS;
}

/** 老 iPad / 内嵌 webview：这些设备上跳过换纸揉纸动画等重活。 */
export function isLowPowerDevice(): boolean {
  return boot.oldIOS || boot.embedded;
}

/** 浮层「镜像」按钮调用，即时生效，不用重载。 */
export function setMirror(choice: 'auto' | 'on' | 'off') {
  boot.mirrorChoice = choice;
  const on = mirrorEnabled();
  boot.mirrorMode = !on ? '关（直出）' : choice === 'on' ? '持续镜像'
    : boot.embedded ? '自动·轻量高频镜像' : '自动·老iOS';
  if (!on) {
    if (mirrorImg) mirrorImg.style.display = 'none';
    // 直出时连 1.2s 的空轮询都停掉，老设备上少一次主线程唤醒。
    if (mirrorInterval) { clearInterval(mirrorInterval); mirrorInterval = 0; }
    boot.mirror = 'off';
    // 直出时撤掉全屏 canvas 的合成层 CSS：老 iPad 上 will-change/translateZ
    // 会额外建一个合成层，每一帧都要多合成一次，纯属浪费。
    const hack = document.getElementById('ha-gl-composite-hack');
    if (hack) hack.remove();
    cssHackDone = false;
  } else {
    ensureMirror();
    if (!mirrorInterval) mirrorInterval = window.setInterval(() => captureFrame(false), 1200);
    if (mirrorImg && boot.snapshots > 0) mirrorImg.style.display = 'block';
    // 已有静止帧就直接复用，别把状态挂回 pending 让用户以为又没出图。
    boot.mirror = boot.snapshots > 0 ? 'ok' : 'pending';
    window.dispatchEvent(new Event('resize'));
    [30, 260, 720].forEach((ms) => window.setTimeout(() => captureFrame(false, true), ms));
  }
  dlog(`镜像策略 → ${choice} · ${boot.mirrorMode}`);
  // 原版一直用 preserveDrawingBuffer:true，镜像随时可以读回，无需重载。
}

function glOf(canvas: HTMLCanvasElement | null): WebGL2RenderingContext | null {
  if (!canvas) return null;
  try { return canvas.getContext('webgl2') as WebGL2RenderingContext | null; } catch { return null; }
}

/** L1：把主画布缩到 32×32 抽样，同时给一个量化签名（避免无谓换图）。 */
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
      // 每通道降到 16 级：抗墨迹风干/玻璃动画的亚像素噪声。
      sig = (sig * 31 + (d[i] >> 4) + (d[i + 1] >> 4) * 3 + (d[i + 2] >> 4) * 7) >>> 0;
    }
    return { lit: lit / (32 * 32), sig: String(sig) };
  } catch { return { lit: 0, sig: '' }; }
}

/** 直接从 GPU 的当前 framebuffer 读中心 64×64，判断「到底有没有画」。 */
function sampleGL(): { lit: number; gl: WebGL2RenderingContext | null } {
  const gl = glOf(mirrorCanvas);
  if (!gl || gl.isContextLost()) return { lit: 0, gl: null };
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  if (w <= 0 || h <= 0) return { lit: 0, gl };
  const sw = Math.min(64, w), sh = Math.min(64, h);
  const buf = new Uint8Array(sw * sh * 4);
  try {
    gl.readPixels(Math.floor((w - sw) / 2), Math.floor((h - sh) / 2), sw, sh,
      gl.RGBA, gl.UNSIGNED_BYTE, buf);
  } catch { return { lit: 0, gl }; }
  let lit = 0;
  for (let i = 0; i < buf.length; i += 4) {
    if (buf[i] > 42 || buf[i + 1] > 42 || buf[i + 2] > 42) lit++;
  }
  return { lit: lit / (sw * sh), gl };
}

/** L2：GPU 有像素但 canvas 读不回时，用 readPixels 降采样成 2D 图。 */
function softwareShot(gl: WebGL2RenderingContext): string | null {
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  if (w <= 0 || h <= 0 || w * h > 8_000_000) return null;
  const buf = new Uint8Array(w * h * 4);
  try {
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  } catch { return null; }
  const step = w > 1200 ? 4 : 3;
  const ow = Math.max(1, Math.round(w / step)), oh = Math.max(1, Math.round(h / step));
  const out = document.createElement('canvas');
  out.width = ow; out.height = oh;
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  const id = ctx.createImageData(ow, oh);
  for (let y = 0; y < oh; y++) {
    const sy = Math.min(h - 1, Math.floor(y * h / oh));
    const row = (h - 1 - sy) * w * 4; // WebGL 原点在左下，翻正
    for (let x = 0; x < ow; x++) {
      const sx = Math.min(w - 1, Math.floor(x * w / ow));
      const s = row + sx * 4, d = (y * ow + x) * 4;
      id.data[d] = buf[s]; id.data[d + 1] = buf[s + 1];
      id.data[d + 2] = buf[s + 2]; id.data[d + 3] = 255;
    }
  }
  ctx.putImageData(id, 0, 0);
  try { return out.toDataURL('image/jpeg', 0.72); } catch { return null; }
}

/** L3：iOS 老 WebKit 常把全屏 WebGL canvas 优化成不合成，强制提升合成层。 */
function applyCompositingHack() {
  if (cssHackDone) return;
  cssHackDone = true;
  const s = document.createElement('style');
  s.id = 'ha-gl-composite-hack';
  s.textContent =
    'canvas.stage{-webkit-transform:translateZ(0);transform:translateZ(0);' +
    '-webkit-backface-visibility:hidden;backface-visibility:hidden;' +
    'will-change:transform;isolation:isolate}';
  document.head.appendChild(s);
  dlog('L3 注入合成层 CSS translateZ(0)');
}

// 诊断面板要显示两条独立抽样。书写时直接给缓存值：
// gl.readPixels 是同步 GPU 读回，展开诊断面板时每 2s 一次也会让笔迹顿一下。
let lastSample = { via2D: -1, viaGPU: -1 };
registerSampler(() => {
  if (boot.writing) return lastSample;
  const a = samplePixels();
  const g = sampleGL();
  lastSample = { via2D: a.lit, viaGPU: g.lit };
  return lastSample;
});

/** 异步、降采样编码：toDataURL 是同步全屏 JPEG 编码，A9 上一帧能卡几百 ms。 */
let encoding = false;
function encodeShot(canvas: HTMLCanvasElement, cb: (url: string) => void, fast = false) {
  if (encoding) return; // 一次只跑一个异步编码，别在 A9 上堆任务
  encoding = true;
  let done = false;
  const finish = (u: string | null) => {
    encoding = false;
    // 注意：URL.createObjectURL 只有几十字符，不能用 dataURL 的「长度 >= 2000」判断。
    if (u) cb(u);
  };
  try {
    if (!shotCanvas) shotCanvas = document.createElement('canvas');
    const long = Math.max(canvas.width, canvas.height);
    // 书写时缩到最长边 640：JPEG 编码量降到约 1/2，A9 上明显更快；
    // 静止帧保留 1024，字帖和纸纹更清楚。
    const cap = fast ? 640 : 1024;
    const k = long > cap ? cap / long : 1;
    const w = Math.max(1, Math.round(canvas.width * k));
    const h = Math.max(1, Math.round(canvas.height * k));
    shotCanvas.width = w; shotCanvas.height = h;
    const ctx = shotCanvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(canvas, 0, 0, w, h);
      if (typeof shotCanvas.toBlob === 'function') {
        shotCanvas.toBlob((blob) => {
          if (done) return;
          done = true;
          if (!blob) { encoding = false; return; }
          if (lastObjectUrl) { try { URL.revokeObjectURL(lastObjectUrl); } catch { /* ignore */ } }
          const u = URL.createObjectURL(blob);
          lastObjectUrl = u;
          finish(u);
        }, 'image/jpeg', 0.72);
        // 老 WebKit 偶发不回调：600ms 后解锁，绝不让 encoding 永久卡住后续帧。
        window.setTimeout(() => {
          if (done) return;
          done = true;
          encoding = false;
        }, 600);
        return;
      }
      encoding = false;
      const u = shotCanvas.toDataURL('image/jpeg', 0.72);
      finish(u);
      return;
    }
  } catch { /* 落到下面的同步兜底 */ }
  encoding = false;
  try {
    const u = canvas.toDataURL('image/jpeg', 0.72);
    finish(u);
  } catch { /* 宿主不支持编码：保持上一帧 */ }
}

function applyShot(url: string, mode: 'ok' | 'software') {
  if (!mirrorEnabled() || !mirrorImg) return;
  mirrorImg.src = url;
  mirrorImg.style.display = 'block';
  const now = performance.now();
  lastSrcUpdate = now;
  lastSuccess = now;
  redrawTries = 0;
  if (boot.firstShotMs < 0) {
    boot.firstShotMs = Math.round(now - startedAt);
    dlog(`首图 ${boot.firstShotMs}ms · ${mode} · 2D${boot.lit2d}/GPU${boot.litGPU}`);
  }
  boot.mirror = mode;
  boot.snapshots++;
}

/**
 * 抓一帧。延迟修正（上一版在 iPad5 上写字明显拖沓）的核心约束：
 *   - 书写期间（auto）**一次都不抓**：不做 sampleGL 的 GPU 同步读回、
 *     不做全屏 JPEG 编码、不换 img.src，也不在 rAF 回调里做任何额外工作；
 *   - 静止时只做 32×32 的 drawImage 抽样，签名不变立即返回；
 *   - gl.readPixels 只在 L1 连续读不到时、每 2s 最多一次；
 *   - 截图走降采样 + toBlob 异步，主线程不被编码阻塞。
 */
function captureFrame(fromRAF: boolean, force = false) {
  if (!mirrorEnabled() || !mirrorCanvas || !mirrorImg) return;
  // 判过「宿主无像素」之后就彻底静止；只有 force（按钮/抬笔）才重试。
  if (boot.mirror === 'empty' && !force) return;
  if (boot.mirrorChoice === 'off' && !force) return; // 完全直出：零截图开销
  const now = performance.now();
  // 首图前 rAF 内必须抓（rAF 外常读到空缓冲）；首图之后：
  //   静止 → rAF 内立即返回；书写 → 允许高频轻量抓帧。
  if (fromRAF && !force && boot.snapshots > 0 && !boot.writing) return;
  const gap = boot.writing ? 45 : 120;
  if (fromRAF && !force && now - lastAttempt < gap) return;
  if (!fromRAF && !force && boot.snapshots > 0 && now - lastSuccess < (boot.writing ? 400 : 900)) return;
  lastAttempt = now;
  try {
    const a = samplePixels();
    boot.lit2d = `${Math.round(a.lit * 100)}%`;
    boot.pixels = boot.lit2d;

    if (a.lit >= 0.01) {
      // L1：内容没变就不换图，避免反复解码造成的闪烁。
      if (!force && !boot.writing && a.sig === lastSig && boot.snapshots > 0) {
        quietShots = Math.min(10, quietShots + 1);
        lastSuccess = now;
        return;
      }
      quietShots = 0;
      lastSig = a.sig;
      const minGap = boot.writing ? 80 : 320;
      if (!force && now - lastSrcUpdate < minGap) { lastSuccess = now; return; }
      encodeShot(mirrorCanvas, (u) => applyShot(u, 'ok'), boot.writing);
      return;
    }

    // L1 空：GPU 抽样只在这里做，且每 2s 最多一次（诊断面板另有缓存）。
    let gpuLit = 0;
    if (now - lastGpuProbe > 2000) {
      lastGpuProbe = now;
      const g = sampleGL();
      gpuLit = g.lit;
      boot.litGPU = `${Math.round(g.lit * 100)}%`;
      if (g.lit >= 0.01 && g.gl && softwareTries < 8) {
        softwareTries++;
        const u = softwareShot(g.gl);
        if (u && u.length >= 2000) { applyShot(u, 'software'); return; }
      }
    }

    // 强制探测（启动/抬笔/按钮）没读到 2D 像素时，再试一次 GPU 软件截图；
    // 不立刻走 L3，避免把首图误判成 empty。
    if (force) {
      const g2 = sampleGL();
      if (g2.lit >= 0.01 && g2.gl) {
        const u2 = softwareShot(g2.gl);
        if (u2 && u2.length >= 2000) { applyShot(u2, 'software'); }
      }
      return;
    }

    // L3：最多请原版重画 2 次，然后彻底静止，不再 dispatch resize 风暴。
    applyCompositingHack();
    if (redrawTries < 2) {
      redrawTries++;
      window.dispatchEvent(new Event('resize'));
      boot.mirror = 'pending';
    } else if (boot.snapshots === 0) {
      // 首图还没出过：只是时机问题，保持 pending 让后面的帧继续尝试，
      // 绝不判 empty —— 判了就再也不会有非 force 抓帧。
      boot.mirror = 'pending';
    } else {
      boot.mirror = 'empty';
      boot.mirrorError = gpuLit > 0 ? 'GPU有像素但canvas读不回' : 'GPU 缓冲无像素（宿主未执行绘制）';
      dlog('L3 停止重试 · ' + boot.mirrorError);
    }
  } catch (e) {
    dlog('capture 异常 ' + String(e).slice(0, 60));
  }
}

let mirrorHooksDone = false;
let mirrorInterval = 0;

/** 幂等创建镜像层；运行时把「镜像」从关切到开也能即时启用。 */
function ensureMirror() {
  if (!mirrorCanvas || mirrorImg) return;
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

  if (!mirrorHooksDone) {
    mirrorHooksDone = true;
    // 关键：原版按需渲染，静止后可能一帧都不再请求 rAF，所以首图**不能**
    // 依赖 rAF。这里用递增间隔的定时器直接抓，第一次顺带请原版重画一次。
    [60, 300, 800, 1600].forEach((ms, i) => {
      window.setTimeout(() => {
        if (i === 0) window.dispatchEvent(new Event('resize'));
        captureFrame(false, true);
      }, ms);
    });
    if (!mirrorInterval) mirrorInterval = window.setInterval(() => captureFrame(false), 1200);
  }
}

function registerMirrorCanvas(canvas: HTMLCanvasElement) {
  mirrorCanvas = canvas;
  if (!mirrorEnabled()) {
    boot.mirror = 'off';
    boot.mirrorMode = '关（直出）';
    return;
  }
  boot.mirror = 'pending';
  dlog(`注册镜像 · ${boot.mirrorMode} · canvas ${canvas.width}×${canvas.height}`);
  ensureMirror();
}

/**
 * 只计数 + 渲染异常兜底。**这里绝对不能做截图 / GPU 读回**——
 * 旧版每个 rAF 都跑 captureFrame(true)，内含 64×64 gl.readPixels（同步等 GPU）
 * 与全屏 toDataURL（同步 JPEG 编码），A9 上每帧阻塞上百毫秒，
 * 手写采样被挤掉，就是「笔画有延迟」的主因。
 */
let rafRestarts = 0;
function countFrames() {
  const orig = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const wrapped = (t: number) => {
      boot.frames++;
      try {
        cb(t);
      } catch (e) {
        recordJsError(e, 'rAF/render');
        if (rafRestarts < 3) {
          rafRestarts++;
          dlog(`渲染异常，重启第 ${rafRestarts} 帧`);
          window.setTimeout(() => orig(wrapped), 80);
        }
        return;
      }
      rafRestarts = 0;
      // 只在首图之前抓：captureFrame 里 snapshots>0 会立即返回，
      // 所以书写期间这里没有任何 GPU 读回 / 编码 / 解码。
      captureFrame(true);
    };
    return orig(wrapped);
  };
}

/**
 * 书写时把镜像 <img> 藏起来，让 WebGL 画布**实时直出**；
 * 抬笔 140ms 后再抓一张静止帧恢复镜像。auto 模式下手写全程零截图开销。
 */
function watchWriting() {
  if (inputHooksDone) return;
  inputHooksDone = true;
  const onCanvas = (e: PointerEvent) => {
    const el = e.target as HTMLElement | null;
    return !!el && el.tagName === 'CANVAS' && el.classList.contains('stage');
  };
  const down = (e: PointerEvent) => {
    // 原版所有 UI（含笔架、切换毛笔）都画在 canvas 里。直出模式下
    // 绝不能把「点笔」误判成写字去开高频镜像 —— 这正是切笔也卡的原因。
    if (!mirrorEnabled() || !onCanvas(e) || boot.writing) return;
    boot.writing = true;
    window.clearTimeout(writeEndTimer);
    window.clearTimeout(recoveryTimer);
    if (mirrorEnabled()) boot.mirror = 'live';
    dlog('书写开始 · 轻量高频镜像（不读 GPU / 不阻塞编码）');
  };
  const up = (e: PointerEvent) => {
    if (!boot.writing || !onCanvas(e)) return;
    boot.writing = false;
    if (!mirrorEnabled()) boot.mirror = 'off';
    window.clearTimeout(writeEndTimer);
    writeEndTimer = window.setTimeout(() => {
      // 连续尝试 3 帧：老 WebKit 的 rAF 外常读到空缓冲，一次抓不到就再来。
      let n = 0;
      const attempt = () => {
        if (boot.writing || boot.mirrorChoice === 'off') return;
        captureFrame(false, true);
        if (++n < 3 && boot.mirror === 'live') {
          recoveryTimer = window.setTimeout(attempt, 200);
        }
      };
      attempt();
    }, 140);
    dlog('书写结束 · 恢复静止镜像');
  };
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  // 指针移出窗口也算抬笔，避免一直停在「书写中」
  window.addEventListener('blur', () => {
    if (!boot.writing) return;
    boot.writing = false;
    window.setTimeout(() => captureFrame(false, true), 140);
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

    dlog('webglcontextlost 触发');
    const already = boot.reloads >= 1;
    if (already) {
      boot.error = 'WebGL 上下文反复丢失（已停止自动重载）· 请用 Safari 打开';
      dlog('已停止自动重载（防反复刷新）');
      return; // 不再 reload，页面留在可诊断状态
    }

    window.setTimeout(() => {
      const gl = t && t.getContext ? (t.getContext('webgl2') as WebGL2RenderingContext | null) : null;
      if (!gl || gl.isContextLost()) {
        dlog('1.8s 未恢复 → 重载一次');
        boot.reloads = 1;
        try { sessionStorage.setItem(RELOAD_KEY, '1'); } catch { /* 隐私模式 */ }
        location.reload();
      } else {
        boot.contextLost = false;
        if (!boot.jsError) boot.error = '';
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
  boot.oldIOS = /iPad|iPhone|iPod/.test(ua) && /(?:CPU OS|iPhone OS) (?:1[0-6])_/.test(ua);
  boot.embedded = !/Safari/.test(ua) || /(?:CriOS|FxiOS|EdgiOS|QQBrowser|MicroMessenger)/.test(ua);
  if (mirrorEnabled()) {
    boot.mirror = 'pending';
    boot.mirrorMode = boot.mirrorChoice === 'on' ? '持续镜像'
      : boot.embedded ? '自动·轻量高频镜像' : '自动·老iOS';
    // 老 WebKit 常把全屏 WebGL canvas 优化成不合成；尽早强制提升合成层。
    applyCompositingHack();
  } else {
    boot.mirrorMode = '关（直出）';
  }
  const wk = (ua.match(/AppleWebKit\/([\d.]+)/) || [])[1] || '?';
  const ver = (ua.match(/Version\/([\d.]+)/) || [])[1] || '?';
  dlog(`启动 · WebKit ${wk} Safari ${ver} · 老iOS=${boot.oldIOS} 内嵌=${boot.embedded} dpr=${window.devicePixelRatio || 1}`);

  installIndexedDBFallback();
  installCompressionFallback();
  countFrames();
  watchWriting();
  watchContextLoss();
}

installBoot();
