/**
 * iPad 第五代（A9 / iPadOS 16 Safari）缺失的 Web API 补丁。
 *
 * 原则：
 *  - 全部是运行时补齐，不修改任何原版源码；
 *  - 浏览器已有原生实现时一律跳过，新设备上零开销、零行为差异；
 *  - 只补本项目真正用到的那几个 API，不做大而全的 polyfill。
 *
 * 上游升级时这个文件一般不用动：如果原库开始用新的 API，在这里补一条即可。
 */

// MARK: OffscreenCanvas —— 黑屏真凶

/**
 * 真机堆栈（iPadOS 16.7.16 WKWebView 与 Mac Safari 16.6.2 一字不差）：
 *   TypeError: Type error
 *     texImage2D[native code]
 *     upload → get → text → build / gaugeColumn      (gfx/sprites.ts 的 SpriteCache)
 *
 * Safari / WebKit 16 的 OffscreenCanvas **2D 上下文是可用的**（所以旧版这里
 * `probe.getContext('2d')` 判断「可用」就放行了），但它的
 * `WebGL2RenderingContext.texImage2D` **不接受 OffscreenCanvas 作 TexImageSource**，
 * 一传就抛 TypeError。原版 `App.frame()` 没有兜底，rAF 循环当场停摆 →
 * 帧数停在 4/9、画布 0 像素，而离屏 GPU 自检完全正常。
 *
 * 因此：在本兼容分支里一律禁用 OffscreenCanvas，让 SpriteCache 的 scratch
 * 本来就是普通 HTMLCanvasElement（2D 小画布，功能等价、性能无差）。
 * 不再用「2D 能不能用」当判据 —— 那正是前几轮误判的根源。
 */
let offscreenDisabled = false;
function guardOffscreenCanvas() {
  const OC = (globalThis as any).OffscreenCanvas;
  if (typeof OC !== 'function') return;
  try {
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    offscreenDisabled = true;
  } catch {
    // 某些 WebKit 上该属性不可重定义：下面 installTexImage2DFallback 仍能兜住。
  }
}

export function offscreenIsDisabled() { return offscreenDisabled; }

// MARK: WebGL2 texImage2D 安全包装（第二道保险）

let texConverted = 0;
let texFallbacks = 0;

function markTex() {
  const b = (globalThis as any).__hanmoBoot;
  if (b) b.texSafe = { offscreenDisabled, converted: texConverted, fallbacks: texFallbacks };
}

/** 把 OffscreenCanvas / ImageBitmap / ImageData 转成老 WebKit 一定接受的普通画布。 */
function asCanvas(source: any): HTMLCanvasElement | null {
  try {
    const w = Number(source?.width), h = Number(source?.height);
    if (!(w > 0 && h > 0)) return null;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    if (typeof ImageData !== 'undefined' && source instanceof ImageData) ctx.putImageData(source, 0, 0);
    else ctx.drawImage(source, 0, 0);
    return c;
  } catch { return null; }
}

/**
 * 只拦截 6 参数「DOM source」重载；9 参数像素数组重载原样透传。
 * 命中非 HTMLCanvas/HTMLImage 的 source 时先转画布，仍失败就用全透明像素上传，
 * 保证渲染帧绝不因纹理上传抛异常而中断。
 */
function installTexImage2DFallback() {
  const P = (globalThis as any).WebGL2RenderingContext?.prototype;
  if (!P || typeof P.texImage2D !== 'function' || P.__shufaTexPatched) return;
  P.__shufaTexPatched = true;
  const orig = P.texImage2D;

  P.texImage2D = function (this: WebGL2RenderingContext, ...args: any[]) {
    // 9 参数 / TypedArray 等重载：原样，零开销
    if (args.length !== 6) return orig.apply(this, args as any);
    const source = args[5];
    if (!source || typeof source !== 'object' || ArrayBuffer.isView(source)) {
      return orig.apply(this, args as any);
    }
    const isCanvas = typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement;
    const isImage = typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement;

    if (isCanvas || isImage) {
      // 正常路径：老 WebKit 接受普通画布 / 图片。也包 try/catch —— 某些宿主
      // 对 texImage2D 一律抛 TypeError，这时绝不能让 App.frame() 崩掉。
      try { return orig.apply(this, args as any); } catch { /* 落到像素兜底 */ }
    } else {
      // OffscreenCanvas / ImageBitmap / ImageData：转成普通画布再传
      texConverted++;
      markTex();
      const c = asCanvas(source);
      if (c) {
        try {
          return orig.call(this, args[0], args[1], args[2], args[3], args[4], c);
        } catch { /* 落到像素兜底 */ }
      }
    }

    // 最后兜底：纯像素数组重载，老 WebKit 一定支持，且不会抛 TypeError
    texFallbacks++;
    markTex();
    const w = Math.max(1, Math.round(Number(source.width) || 1));
    const h = Math.max(1, Math.round(Number(source.height) || 1));
    const px = new Uint8Array(w * h * 4); // 全透明，宁可少一张贴图也不让渲染循环断
    try {
      return orig.call(this, args[0], args[1], args[2], w, h, 0, args[3], args[4], px);
    } catch (e) {
      // 连兜底都失败：吞掉，画布其余部分照常画
      console.warn('[shufa] texImage2D fallback failed', e);
      return undefined;
    }
  };
}

// MARK: Canvas 2D roundRect

/** 与 CanvasRenderingContext2D.roundRect 一致：只往当前路径里加子路径，不 fill/stroke。 */
function roundRectImpl(
  this: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number,
  radii: number | number[],
) {
  const r = Array.isArray(radii) ? radii : [radii];
  const max = Math.min(Math.abs(w), Math.abs(h)) / 2;
  const clamp = (v: number | undefined, fallback: number) =>
    Math.max(0, Math.min(max, Number(v ?? fallback) || 0));
  const tl = clamp(r[0], 0);
  const tr = clamp(r[1], r[0]);
  const br = clamp(r[2], r[0]);
  const bl = clamp(r[3], r[1] ?? r[0]);

  this.moveTo(x + tl, y);
  this.lineTo(x + w - tr, y);
  this.arcTo(x + w, y, x + w, y + tr, tr);
  this.lineTo(x + w, y + h - br);
  this.arcTo(x + w, y + h, x + w - br, y + h, br);
  this.lineTo(x + bl, y + h);
  this.arcTo(x, y + h, x, y + h - bl, bl);
  this.lineTo(x, y + tl);
  this.arcTo(x, y, x + tl, y, tl);
  this.closePath();
}

/** roundRect 在 Safari 16.4 才原生支持；原版的笔头、橡皮、笺纸格子、画廊卡片共 6 处调用。 */
function installRoundRect() {
  const protos: any[] = [];
  if (typeof CanvasRenderingContext2D !== 'undefined') protos.push(CanvasRenderingContext2D.prototype);
  const O = (globalThis as any).OffscreenCanvasRenderingContext2D;
  if (O && O.prototype) protos.push(O.prototype);
  for (const proto of protos) {
    if (typeof proto.roundRect === 'function') continue;
    proto.roundRect = roundRectImpl;
  }
}

// MARK: crypto.randomUUID

function installUUID() {
  const c = globalThis.crypto;
  if (!c || typeof (c as any).randomUUID === 'function') return;
  Object.defineProperty(c, 'randomUUID', {
    configurable: true,
    value: () => {
      const b = new Uint8Array(16);
      c.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    },
  });
}

// MARK: structuredClone

/** 项目只在 store.ts 里用它克隆纯数据对象（Artwork / 元数据），没有 Map、Date、Blob、循环引用。 */
function installStructuredClone() {
  if (typeof (globalThis as any).structuredClone === 'function') return;
  (globalThis as any).structuredClone = <T>(value: T): T =>
    JSON.parse(JSON.stringify(value)) as T;
}

// MARK: createImageBitmap options

/**
 * `createImageBitmap(blob, { premultiplyAlpha: 'premultiply' })` 的 options.premultiplyAlpha
 * 到 Safari on iOS 17 才支持。老 Safari 要么忽略 options、要么直接抛错。
 * 本项目的字帖/装饰图都是「透明底 + 不透明字」的 canvas，浏览器默认解码本来就是
 * premultiplied，所以丢掉 options 视觉上没有差别；这里保证解码一定成功。
 */
function installImageBitmap() {
  const orig = (globalThis as any).createImageBitmap;
  if (typeof orig !== 'function') return;
  (globalThis as any).createImageBitmap = function (...args: any[]) {
    const hasOptions = args.length > 1 && args[1] && typeof args[1] === 'object';
    let p: Promise<ImageBitmap>;
    try {
      p = orig.apply(globalThis, args) as Promise<ImageBitmap>;
    } catch {
      if (!hasOptions) throw new Error('createImageBitmap failed');
      return orig.call(globalThis, args[0]) as Promise<ImageBitmap>;
    }
    if (!hasOptions) return p;
    return p.catch(() => orig.call(globalThis, args[0]) as Promise<ImageBitmap>);
  };
}

export function installPolyfills() {
  // 顺序要紧：先彻底关掉 OffscreenCanvas（黑屏根因），再装 texImage2D 包装
  // 兜住 ImageBitmap 等其它老 WebKit 不接受的 source，最后补其余 API。
  guardOffscreenCanvas();
  installTexImage2DFallback();
  markTex();
  installRoundRect();
  installUUID();
  installStructuredClone();
  installImageBitmap();
}
