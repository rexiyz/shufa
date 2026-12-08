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
import { bootReady, recordJsError, isLowPowerDevice } from './boot';
import { applyPaperPerf } from './paper-perf';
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
 * 上一版只处理了 `load()` **reject**，但四张真机诊断里根本没有
 * 「load 失败」事件 —— 说明它既不 reject 也不 resolve（某个 await 卡住），
 * 或者 `TypeError: Type error` 根本来自 rAF 的 render（见 boot.ts 的包装）。
 * 所以这里同时兜住两种：reject 与 5 秒不返回，都降级铺一张空纸。
 * 原版一行不改，只做运行时包装。
 */
function hardenDeskLoad() {
  const proto = DeskScreen.prototype as any;
  if (proto.__shufaLoadHarden || typeof proto.load !== 'function') return;
  proto.__shufaLoadHarden = true;
  const orig = proto.load;

  const recover = (desk: any, reason: string) => {
    if (desk.disposed || desk.__shufaRecovered) return;
    desk.__shufaRecovered = true;
    const b = (window as any).__hanmoBoot;
    if (b) b.loadFailed = reason;
    dlog(`load 兜底触发 · ${reason}`);
    try {
      const art = desk.artwork;
      // 参数是原版 paper.layOut 的公开签名，不碰任何私有字段。
      desk.paper.layOut(art.widthCM, art.heightCM, null, null, null);
      desk.paper.setCopybook(art.copybook ?? null);
      desk.loaded = true;
      desk.hooks.invalidate();
      dlog('降级铺纸成功 · 空纸已出');
      if (b) b.loadRecovered = true;
    } catch (e2) {
      dlog('降级铺纸也失败 ' + String(e2).slice(0, 200));
    }
  };

  proto.load = function (this: any, ...args: any[]) {
    let timer = 0;
    const timeout = new Promise<void>((resolve) => {
      timer = window.setTimeout(() => resolve(), 5000);
    });
    const real = (async () => {
      try {
        return await orig.apply(this, args);
      } catch (e) {
        recordJsError(e, 'desk.load');
        recover(this, 'reject: ' + String((e as any)?.message || e));
      }
    })();
    return Promise.race([
      real,
      timeout.then(() => {
        if (!this.loaded) recover(this, '5s 未返回（await 卡住）');
      }),
    ]).finally(() => window.clearTimeout(timer));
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
  // 老 iPad 的洇墨物理模拟随笔画累积变慢，书桌一打开就装上限流
  applyPaperPerf(desk);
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
    // 原版 changeSheet 的揉纸动画会先 snapshot() 两次：每次都离屏重绘整张纸
    // 再 gl.readPixels 读回（真机计数 736×544 ×2）。A9 上这一步就是「换字卡一下」
    // 的主要来源。老 iPad / 内嵌 webview 直接清墨层，效果一样、瞬间完成。
    // 新设备与 main 分支仍保留原版揉纸动画。
    if (isLowPowerDevice()) {
      try { desk.paper.clearSheet(); }
      catch { /* 播放中不允许清，忽略 */ }
      dlog('换字 · 老设备快路径（跳过揉纸动画）');
    } else {
      try {
        desk.changeSheet(() => desk.paper.clearSheet());
      } catch {
        // 上游若改了私有方法名，退化为直接清纸，功能不丢。
        try { desk.paper.clearSheet(); } catch { /* 播放中不允许清，忽略 */ }
      }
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

  overlay = mountOverlay(
    () => applyAll(),
    nextCharWithNewSheet,
    (v) => {
      const d = liveDesk();
      // 直接调原版公开接口：同时更新 brushState、localStorage 与面板状态。
      try { if (d && d.session && typeof d.session.setStabilizer === 'function') d.session.setStabilizer(v); }
      catch { /* 上游改名就只影响这个滑杆 */ }
    },
  );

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
