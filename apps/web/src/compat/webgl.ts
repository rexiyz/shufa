/**
 * WebGL2 浮点渲染目标的老 Safari 兜底 —— 这是 iPad 第五代能不能打开的关键。
 *
 * 原版 packages/render/src/gl.ts 的 createContext 里有这样一条硬性门禁：
 *     if (!gl.getExtension('EXT_color_buffer_float')) throw new Error(...)
 * 但 iOS 的 WebKit 只保证 16 位半浮点渲染目标，很多版本（尤其 A9 老设备）
 * 只上报 EXT_color_buffer_half_float，于是整个 app 在启动第一帧就白屏。
 *
 * 而本项目所有 FBO 用的都是 RGBA16F / RG16F / R16F（见 formats()），
 * 也就是 16 位半浮点，根本不需要 32 位浮点渲染目标。那条门禁判错了扩展名。
 *
 * 这里用运行时包装 getContext，让门禁在缺少 EXT_color_buffer_float、
 * 但有 EXT_color_buffer_half_float 时拿到一个 truthy 的扩展对象。
 * 不改 packages/render 任何一行，升级原库时不受影响；真机上 FBO 的
 * checkFramebufferStatus 仍会照常校验，硬件真不支持时依然会明确报错。
 */
export function installWebGLFallback() {
  if (typeof HTMLCanvasElement === 'undefined') return;
  const proto = HTMLCanvasElement.prototype as any;
  if (proto.__shufaWebGLPatched) return;
  proto.__shufaWebGLPatched = true;

  const originalGetContext = proto.getContext;
  const ua = navigator.userAgent;
  const oldIOS = /iPad|iPhone|iPod/.test(ua) && /(?:CPU OS|iPhone OS) (?:1[0-6])_/.test(ua);

  proto.getContext = function (type: string, attrs?: unknown) {
    // ⚠️ 不要动 preserveDrawingBuffer：原版 gfx/compositor.ts 自己传 true。
    // 曾试着在直出时改成 false 省一份缓冲，结果 A9 / WebKit16 上按需渲染的
    // 画布直接黑掉（只有浮层和底部工具栏幸存）—— 关掉后合成完缓冲即被清空，
    // 而原版并不是每帧都重画。这块「优化」是真回归，已撤销。
    const ctx = originalGetContext.call(this, type, attrs);
    if (type !== 'webgl2' || !ctx) return ctx;
    const gl = ctx as any;
    if (gl.__shufaExtPatched) return ctx;
    gl.__shufaExtPatched = true;

    // 老 iOS（iPadOS ≤16.x）上，主动丢掉任意一个 WebGL context 都可能让
    // 主画布一起被 GPU 回收：原版 rebuild.ts / paperSwap.ts 在铺样例墨、
    // 换纸动画结束时会 new 一个临时 context 再 loseContext()，
    // 这正是「浮层还在、画布全黑、且不报任何 JS 错误」的典型成因。
    // 这里把 loseContext 变成空操作（只是少一次主动释放，不影响功能）。
    const getExt = gl.getExtension.bind(gl);
    gl.getExtension = (name: string) => {
      let ext = getExt(name);
      if (oldIOS && ext && name === 'WEBGL_lose_context') {
        return new Proxy(ext, {
          get(target, key) {
            if (key === 'loseContext') return () => {};
            const v = (target as any)[key];
            return typeof v === 'function' ? v.bind(target) : v;
          },
        });
      }
      if (ext || name !== 'EXT_color_buffer_float') return ext;
      // 先尝试真正启用半浮点扩展；驱动不报这个扩展名时也放行，
      // 由 Target 里的 checkFramebufferStatus() 做最终裁决 —— 那才是权威判据。
      // 硬件真的不支持时依旧会明确抛 "Framebuffer incomplete"，不会静默画错。
      return getExt('EXT_color_buffer_half_float') || ({} as any);
    };
    return ctx;
  };
}
