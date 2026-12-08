/**
 * 兼容层入口。在 main.ts 的最顶上 import 一次即可，必须早于 App 的构造。
 *
 * 这个目录是完全独立的：不 import 原版任何模块，也不被原版任何模块 import，
 * 所以上游更新时它不会被牵动；唯一需要留意的是 main.ts 里那一行 import。
 */
import { installPolyfills, offscreenIsDisabled } from './polyfills';
import { installWebGLFallback } from './webgl';
import { installLowPowerMode } from './low-power';

installPolyfills();
installWebGLFallback();
installLowPowerMode();

// 控制台里能确认兼容层确实挂上了，真机排查时好用。
(globalThis as any).__hanmoIPad5Compat = {
  dpr: window.devicePixelRatio,
  roundRect: typeof (CanvasRenderingContext2D.prototype as any).roundRect === 'function',
  uuid: typeof globalThis.crypto?.randomUUID === 'function',
  structuredClone: typeof (globalThis as any).structuredClone === 'function',
  offscreenDisabled: offscreenIsDisabled(), // 真凶：老 WebKit 的 texImage2D 不接受 OffscreenCanvas
};

declare global {
  interface Window {
    __hanmoIPad5Compat?: unknown;
  }
}
