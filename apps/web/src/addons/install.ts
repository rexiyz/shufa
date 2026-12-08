/**
 * 外挂唯一接线点：只在入口被 import 一次。
 *
 * 全程运行时包装，不改原版任何一行逻辑：
 *   - 包一层 App.showDesk，拿到当前书桌；
 *   - 等原版 load() 把纸铺好之后，再挂上满墨与字帖
 *     （load 会重置 copybook，必须等它完成）；
 *   - 浮层开关变化时对当前书桌重新应用。
 *
 * 原库升级时：保留整个 addons/ 目录，并把入口那行 import 加回去即可。
 */
import { App } from '../app';
import { DeskScreen } from '../desk/desk';
import { applyFullInk } from './full-ink';
import { applyGlyphCopybook, removeGlyphCopybook } from './copybook';
import { randomCommonChar } from './common-chars';
import { mountOverlay } from './overlay';
import { state, saveState } from './state';
import { installDefaults, steadyState } from './defaults';
import { bootReady } from './boot';
import { dlog } from './diagnostics';

type Desk = any;

let currentDesk: Desk | null = null;

function liveDesk(): Desk | null {
  return currentDesk && !currentDesk.disposed ? currentDesk : null;
}

/** 对当前书桌重新应用全部外挂。 */
export function applyAll(desk: Desk | null = liveDesk()) {
  if (!desk || desk.disposed) return;
  applyFullInk(desk);
  if (state.copybook) applyGlyphCopybook(desk);
  else removeGlyphCopybook(desk);
}

function afterLoaded(desk: Desk, tries = 0) {
  if (desk.disposed) return;
  if (desk.loaded || tries > 200) {
    applyAll(desk);
    // 存档里自带字帖时，原版的 showCopybook 是异步的，可能稍后覆盖图片；补一次。
    window.setTimeout(() => applyAll(desk), 420);
    return;
  }
  window.setTimeout(() => afterLoaded(desk, tries + 1), 30);
}

/**
 * iPadOS 16 / Safari 16 上真正导致黑屏的地方（三份设备诊断一致）：
 *   `desk.load()` 里 `Promise.all([loadInk, loadFine, loadRecording, loadCopybook])`
 *   只要其中一个抛 `TypeError: Type error`，整个 load 就 reject，
 *   `paper.layOut()` 不执行、`loaded` 永远是 false，渲染循环画的是空帧。
 *   —— 与 WebGL / GPU / 宿主合成层都无关（离屏自检三台都是红色 255,0,0,255）。
 *
 * 这里在运行时包一层：**不复制、不修改原版 load 的任何一行**。
 * 成功时原样透传；失败时把真实堆栈写进诊断，然后降级铺一张空纸，
 * 让纸、格线、砚台、毛笔、桌面立刻画出来。外挂的字帖随后照常贴上。
 */
function hardenDeskLoad() {
  const proto = DeskScreen.prototype as any;
  if (proto.__shufaLoadHarden || typeof proto.load !== 'function') return;
  proto.__shufaLoadHarden = true;
  const orig = proto.load;

  proto.load = async function (this: any, ...args: any[]) {
    try {
      return await orig.apply(this, args);
    } catch (e) {
      const err = e as Error;
      const msg = String((err && err.message) || e);
      const stack = String((err && err.stack) || '').replace(/\s+/g, ' ').slice(0, 320);
      dlog(`load 失败 ${msg} | ${stack}`);
      const b = (window as any).__hanmoBoot;
      if (b) { b.error = `${msg} | ${stack}`; b.loadFailed = msg; }
      console.error('[shufa] desk.load failed:', e);

      if (this.disposed) return;
      // 降级：丢掉读不出来的存档数据，铺一张干净空纸。
      // 参数是原版 paper.layOut 的签名，不依赖任何内部私有字段。
      try {
        const art = this.artwork;
        this.paper.layOut(art.widthCM, art.heightCM, null, null, null);
        this.paper.setCopybook(art.copybook ?? null);
        this.loaded = true;
        this.hooks.invalidate();
        dlog('降级铺纸成功 · 空纸已出，原版渲染恢复');
        if (b) b.loadRecovered = true;
      } catch (e2) {
        dlog('降级铺纸也失败 ' + String(e2).slice(0, 160));
      }
    }
  };
}

function onDesk(desk: Desk) {
  bootReady(); // 原版画布已经起来了，浮层状态转绿
  dlog(`书桌打开 · 纸 ${desk?.artwork?.paperID || '?'} · 已加载=${!!desk?.loaded}`);
  currentDesk = desk;
  if (state.autoNew && state.copybook) {
    state.char = randomCommonChar(state.char);
    saveState();
    overlay?.refresh();
  }
  // 满墨不必等纸铺好
  applyFullInk(desk);
  afterLoaded(desk);
}

let overlay: ReturnType<typeof mountOverlay> | null = null;

/**
 * 浮层「换」：换一个常用字，同时铺一张干净的新纸。
 * 换纸复用原版 Desk.changeSheet(() => paper.clearSheet())（就是「换一张新纸」按钮的动作，
 * 带揉纸动画、会重置撤销栈），只清墨层；字帖底图不受影响，随后 applyAll 贴上新字。
 */
export function nextCharWithNewSheet() {
  const before = state.char;
  state.char = randomCommonChar(state.char);
  dlog(`换字换纸 ${before} → ${state.char}`);
  saveState();
  overlay?.refresh();

  const desk = liveDesk();
  if (desk && !desk.disposed) {
    try {
      desk.changeSheet(() => desk.paper.clearSheet());
    } catch {
      // 上游若改了私有方法名，退化为直接清纸，功能不丢。
      try { desk.paper.clearSheet(); } catch { /* 播放中不允许清，忽略 */ }
    }
  }
  applyAll();
}

export function installAddons() {
  installDefaults(); // 必须早于 new App() / new DeskSession()
  hardenDeskLoad();  // 必须早于第一次 desk.load()
  const proto = App.prototype as any;
  const originalShowDesk = proto.showDesk;
  if (typeof originalShowDesk === 'function' && !proto.__hanmoAddonsShowDesk) {
    proto.showDesk = function (work: unknown) {
      const result = originalShowDesk.call(this, work);
      const desk = (this as any).desk;
      if (desk) onDesk(desk);
      return result;
    };
    proto.__hanmoAddonsShowDesk = true;
  } else {
    console.warn('[练字外挂] 没找到 App.showDesk，外挂未接线；原库升级后请检查入口。');
  }

  overlay = mountOverlay(() => applyAll(), nextCharWithNewSheet);

  // 调试用：控制台里可以直接改状态、换字换纸、看默认笔感。
  (window as any).hanmoAddons = {
    state,
    apply: () => applyAll(),
    nextChar: nextCharWithNewSheet,
    steady: steadyState,
    desk: () => liveDesk(),
  };
}

installAddons();
