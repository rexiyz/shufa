/**
 * 设备诊断 —— 给 iPad 第五代 / 内嵌预览两边排障用。
 *
 * 不依赖任何原版模块：只读 DOM / WebGL 全局信息，和 addons/boot.ts 写在
 * window.__hanmoBoot 上的启动状态。所有读取都是只读的，不新建 WebGL context、
 * 不调用 loseContext、不改变 framebuffer 绑定。
 *
 * 对外：
 *   window.shufaDebug()       → 结构化对象（控制台里可查）
 *   window.shufaDebugText()   → 可截图 / 可复制的多行文本
 *   window.shufaEvents()      → 最近 24 条带时间戳的事件
 *   dlog('...')               → 模块内部记一条事件
 */
export interface DiagEvent { t: number; msg: string }

const events: DiagEvent[] = [];
const t0 = performance.now();

export function dlog(msg: string) {
  events.push({ t: Math.round(performance.now() - t0), msg });
  if (events.length > 24) events.shift();
  try { (globalThis as any).__hanmoEvents = events; } catch { /* ignore */ }
}

export function recentEvents(): DiagEvent[] { return events.slice(); }

let glProbe = '未运行';
let glProbeDone = false;

/**
 * 一次性离屏 GL 自检：新建一个 2×2 的 WebGL2 context，清成红色再 readPixels。
 * 用来区分「宿主 GPU 根本不执行绘制」和「原版渲染失败」——这是两边黑屏时
 * 最关键的分叉。只跑一次（浏览器同时存在的 context 数量有上限），
 * 且只在用户主动展开诊断面板时调用；不调用 loseContext，不碰主画布。
 */
export function runGLProbe(): string {
  if (glProbeDone) return glProbe;
  glProbeDone = true;
  try {
    const c = document.createElement('canvas');
    c.width = 2; c.height = 2;
    const gl = c.getContext('webgl2', { preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
    if (!gl) { glProbe = '离屏 webgl2 创建失败（宿主禁用 GPU）'; return glProbe; }
    gl.clearColor(1, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const b = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b);
    glProbe = `清屏红色读回 ${b[0]},${b[1]},${b[2]},${b[3]} · ${b[0] > 200 ? 'GPU绘制正常' : 'GPU绘制失败'}`;
  } catch (e) { glProbe = '离屏GL探针异常 ' + String(e).slice(0, 70); }
  dlog('离屏GPU自检 ' + glProbe);
  return glProbe;
}

const num = (v: unknown): string => (v === null || v === undefined || v === '' ? '?' : String(v));

function uaParts(ua: string) {
  const get = (re: RegExp) => { const m = ua.match(re); return m ? m[1] : '—'; };
  const os = get(/(?:CPU OS|iPhone OS|Android) ([\d_.]+)/);
  const webkit = get(/AppleWebKit\/([\d.]+)/);
  const safari = get(/Version\/([\d.]+)/);
  const chrome = get(/(?:Chrome|CriOS)\/([\d.]+)/);
  const device = /iPad/.test(ua) ? 'iPad' : /iPhone|iPod/.test(ua) ? 'iPhone/iPod'
    : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : '桌面/其他';
  // 内嵌 webview 判定：iOS 上带 Safari 字样通常是真 Safari 或 SFSafariViewController；
  // 完全没有 Safari 字样的 WebKit 多为第三方 App 的 WKWebView。
  const webview = /AppleWebKit/.test(ua) && !/Safari/.test(ua)
    ? '疑似 WKWebView（无 Safari 字样）'
    : (/Safari/.test(ua) ? 'Safari / SafariView' : '非 WebKit');
  return { os, webkit, safari, chrome, device, webview };
}

const GL_ERR: Record<number, string> = {
  0: 'NO_ERROR', 1280: 'INVALID_ENUM', 1281: 'INVALID_VALUE', 1282: 'INVALID_OPERATION',
  1285: 'OUT_OF_MEMORY', 1286: 'INVALID_FRAMEBUFFER_OPERATION',
};

const KEY_EXTS = [
  'EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear',
  'WEBGL_lose_context', 'WEBGL_debug_renderer_info', 'EXT_texture_filter_anisotropic',
  'OES_element_index_uint', 'EXT_blend_minmax', 'EXT_float_blend',
];

export interface Diag {
  ua: string;
  os: string; webkit: string; safari: string; chrome: string; device: string; webview: string;
  platform: string; standalone: string; dpr: number;
  viewport: string; screen: string;
  canvasAttr: string; canvasCSS: string; drawingBuffer: string;
  webgl2: boolean; contextLost: boolean; glError: string;
  vendor: string; renderer: string; glVersion: string; glsl: string;
  attrs: string; ext: string;
  limits: string; framebufferBinding: string;
  readPixels2D: string; readPixelsGPU: string; glProbe: string;
  boot: Record<string, unknown>;
  events: DiagEvent[];
  hostHints: string;
}

/**
 * 只读诊断。drawCanvasSample / readGPUSample 由 boot.ts 注入，
 * 这样这里不重复实现 GPU 读取，也不碰主画布状态。
 */
let sampler: (() => { via2D: number; viaGPU: number }) | null = null;
export function registerSampler(fn: () => { via2D: number; viaGPU: number }) { sampler = fn; }

export function collect(): Diag {
  const ua = navigator.userAgent;
  const p = uaParts(ua);
  const canvas = document.querySelector('canvas.stage') as HTMLCanvasElement | null;
  const boot = ((globalThis as any).__hanmoBoot || {}) as Record<string, unknown>;
  let gl: WebGL2RenderingContext | null = null;
  try { gl = canvas ? (canvas.getContext('webgl2') as WebGL2RenderingContext | null) : null; } catch { /* ignore */ }

  let vendor = '—', renderer = '—', glVersion = '—', glsl = '—';
  let attrs = '—', ext = '—', limits = '—', fb = '—', glError = '—';
  let lost = false, drawingBuffer = '—';

  if (gl) {
    lost = gl.isContextLost();
    drawingBuffer = `${gl.drawingBufferWidth}×${gl.drawingBufferHeight}`;
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      vendor = String(gl.getParameter(dbg ? dbg.UNMASKED_VENDOR_WEBGL : gl.VENDOR));
      renderer = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      glVersion = String(gl.getParameter(gl.VERSION));
      glsl = String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION));
      const a = gl.getContextAttributes();
      attrs = a ? `preserve=${a.preserveDrawingBuffer} alpha=${a.alpha} AA=${a.antialias} premul=${a.premultipliedAlpha} depth=${a.depth}` : '—';
      ext = KEY_EXTS.map((e) => `${e.replace('EXT_', '').replace('WEBGL_', '').replace('OES_', '')}:${gl!.getExtension(e) ? 'Y' : 'N'}`).join(' ');
      limits = `tex=${gl.getParameter(gl.MAX_TEXTURE_SIZE)} rb=${gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)} vp=${Array.from(gl.getParameter(gl.MAX_VIEWPORT_DIMS) || []).join('x')} samples=${gl.getParameter(gl.MAX_SAMPLES)}`;
      const binding = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      fb = binding ? '自定义FBO(非默认)' : '默认framebuffer';
      const err = gl.getError();
      glError = `${err} ${GL_ERR[err] || ''}`;
    } catch (e) { glError = 'THROW ' + String(e).slice(0, 60); }
  }

  const sample = sampler ? sampler() : { via2D: -1, viaGPU: -1 };
  const r = canvas ? canvas.getBoundingClientRect() : null;

  // 宿主注入的特征对象，用来判断是哪家 App 的内嵌 webview。
  const hints: string[] = [];
  try {
    const g = globalThis as any;
    if (g.webkit?.messageHandlers) hints.push('webkit.messageHandlers:' + Object.keys(g.webkit.messageHandlers).slice(0, 4).join(','));
    if (g.YB || g.yuanbao || g.Yuanbao) hints.push('宿主对象:Y*');
    if (g.ReactNativeWebView) hints.push('RN WebView');
    if ((navigator as any).standalone) hints.push('standalone');
  } catch { /* ignore */ }

  return {
    ua,
    os: p.os, webkit: p.webkit, safari: p.safari, chrome: p.chrome,
    device: p.device, webview: p.webview,
    platform: navigator.platform || '?',
    standalone: String((navigator as any).standalone ?? '—'),
    dpr: window.devicePixelRatio || 1,
    viewport: `${innerWidth}×${innerHeight}`,
    screen: `${screen.width}×${screen.height}`,
    canvasAttr: canvas ? `${canvas.width}×${canvas.height}` : '无canvas',
    canvasCSS: r ? `${Math.round(r.width)}×${Math.round(r.height)} @${Math.round(r.x)},${Math.round(r.y)}` : '—',
    drawingBuffer,
    webgl2: !!gl, contextLost: lost, glError,
    vendor, renderer, glVersion, glsl, attrs, ext, limits, framebufferBinding: fb,
    readPixels2D: sample.via2D < 0 ? '未测' : `${Math.round(sample.via2D * 100)}%`,
    readPixelsGPU: sample.viaGPU < 0 ? '未测' : `${Math.round(sample.viaGPU * 100)}%`,
    glProbe,
    boot, events: recentEvents(), hostHints: hints.join(' | ') || '—',
  };
}

/** 给浮层用的可截图文本：一屏能放下，字段名短，值不带换行。 */
export function formatText(d: Diag = collect()): string {
  const b: any = d.boot || {};
  const L = (k: string, v: unknown) => `${k.padEnd(9, ' ')} ${num(v)}`;
  return [
    '— shufa 诊断 —',
    L('设备', `${d.device} / iOS ${d.os}`),
    L('内核', `WebKit ${d.webkit} · Safari ${d.safari} · Chrome ${d.chrome}`),
    L('宿主', d.webview),
    L('UA后缀', d.ua.slice(-58)),
    L('平台', `${d.platform} dpr=${d.dpr} ${d.standalone}`),
    L('视口', `${d.viewport} screen ${d.screen}`),
    L('画布', `attr ${d.canvasAttr} · css ${d.canvasCSS} · buf ${d.drawingBuffer}`),
    L('WebGL2', `${d.webgl2} lost=${d.contextLost} err=${d.glError}`),
    L('GPU', `${d.vendor} / ${d.renderer}`),
    L('GL版本', `${d.glVersion} · ${d.glsl}`),
    L('属性', d.attrs),
    L('扩展', d.ext),
    L('上限', d.limits),
    L('FBO', d.framebufferBinding),
    L('抽样', `2D ${d.readPixels2D} / GPU ${d.readPixelsGPU} · boot像素 ${num(b.pixels)}`),
    L('GPU自检', d.glProbe),
    L('镜像', `${num(b.mirror)} 快照${num(b.snapshots)} 首图${num(b.firstShotMs)}ms 重载${num(b.reloads)}`),
    L('启动', `${num(b.phase)} 帧${num(b.frames)} 存储${num(b.storage)}${b.error ? ' 错误:' + b.error : ''}`),
    L('JS异常', num(b.jsError) === '—' || !b.jsError ? '未捕获到' : String(b.jsError)),
    L('渲染判定', num(b.mirrorError) ),
    L('纹理上传', b.texSafe ? `禁Offscreen=${b.texSafe.offscreenDisabled} 转换=${b.texSafe.converted} 兜底=${b.texSafe.fallbacks}` : '未统计'),
    L('纸面限流', b.paperPerf ? `step=${(1/b.paperPerf.stepDT).toFixed(0)}Hz 干燥${b.paperPerf.dryingTime.toFixed(1)}s 湿区≤${b.paperPerf.maxWetRects} 存${b.paperPerf.autosaveMs/1000}s` : '未启用（新设备）'),
    L('load', `失败=${num(b.loadFailed)} 降级=${num(b.loadRecovered)}`),
    L('宿主特征', d.hostHints),
    '— 最近事件 —',
    ...d.events.slice(-14).map((e) => `${String(e.t).padStart(6)}ms ${e.msg}`),
  ].join('\n');
}

export function formatJSON(d: Diag = collect()): string {
  return JSON.stringify(d, null, 2);
}

// 控制台 / 宿主注入脚本可直接调用
try {
  (globalThis as any).shufaDebug = collect;
  (globalThis as any).shufaDebugText = () => formatText();
  (globalThis as any).shufaEvents = recentEvents;
} catch { /* ignore */ }
