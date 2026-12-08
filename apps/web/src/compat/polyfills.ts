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

// MARK: OffscreenCanvas

/**
 * Safari 16.2–16.6 里 OffscreenCanvas 是「部分支持」：对象存在，但 getContext('2d')
 * 可能返回 null。原版 SpriteCache 写的是 typeof 检查，一旦落进去 this.ctx 就是 null，
 * 第一帧就崩。这里实测一次，不可用就把全局设为 undefined，让原版自己走
 * HTMLCanvasElement 的分支（功能完全一致，只是不用离屏画布）。
 */
function guardOffscreenCanvas() {
  const OC = (globalThis as any).OffscreenCanvas;
  if (typeof OC !== 'function') return;
  try {
    const probe = new OC(1, 1);
    if (probe.getContext('2d')) return; // 2D 真的可用，原版照常
  } catch {
    // 构造就抛，视为不可用
  }
  try {
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: undefined,
    });
  } catch {
    // 某些 WebKit 上该属性不可重定义；下面的 roundRect 会顺带补在离屏上下文上
  }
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
  // 顺序要紧：先把残的 OffscreenCanvas 关掉，再在真正会用的上下文上补 roundRect
  guardOffscreenCanvas();
  installRoundRect();
  installUUID();
  installStructuredClone();
  installImageBitmap();
}
