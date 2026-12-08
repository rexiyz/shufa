/**
 * 老 iPad（A9 / iPadOS 16）「写几笔之后越来越慢」的根因修复。
 *
 * 真机 + 诊断脚本定位到的累积链路（packages/render/src/paper.ts）：
 *
 *   每落一笔 → `applyStamps()` 调 `markLive(box, now + dryingTime)`
 *   → 该笔周围的 tile 被标成「活」，默认要活 13.4 秒（最长 90 秒）
 *   → `simulate()` 每帧按 `stepDT = 1/240` 追物理步，60fps 下 4 步/帧，
 *     掉帧时最多 8 步/帧；**每一步**都对 `wetRects` 里每个矩形
 *     做一次全屏 shader draw（scissor 限制）。
 *   → 笔画越多，活 tile 越多、wetRects 越多，每帧 draw call 线性增长，
 *     而且写完抬笔后还要持续跑十几秒 —— 正是「一开始快、写几笔又慢」。
 *
 * 这里全部是**运行时包装**，不改原版任何一行，升级原库时保留本文件即可。
 * 只对老 iPad / 内嵌 webview 生效；新设备与 main 分支零影响。
 *
 * 四项调整（都只是减少「每帧要做多少次」，不动渲染内容与笔画数据）：
 *  1. stepDT 1/240 → 1/120：60fps 下 4 步/帧 → 2 步/帧（draw call 减半）。
 *     simClock 仍按真实 dt 累加，物理总时间守恒，只是积分步长变大。
 *  2. dryingTime 上限 90s → 6s：活 tile 更快释放，不再跨笔画累积。
 *     洇墨持续时间略短，练字几乎无感。
 *  3. simulate 的 dt 夹到 3×stepDT：低帧率时不再「越慢越追步、越追越慢」，
 *     最多 3 步/帧。
 *  4. wetRects 超过 3 个时按行合并成最多 3 组：A9 上 draw call 的
 *     CPU/driver 开销远大于多算几行像素，且保留局部性、不扩成整张纸。
 *
 * 另外把自动保存从 10s 延到 25s：save() 会 readHalves 整张 RGBA16F +
 * 离屏重绘缩略图 + gzip + IndexedDB，停笔后触发一次就是明显卡顿。
 * 关页面 / 切后台时原版 visibilitychange 仍会立即 save，数据不丢。
 */
import { isLowPowerDevice } from './boot';

interface Box { x0: number; y0: number; x1: number; y1: number }

const FLAG = '__shufaPaperPerf';
const SAVE_FLAG = '__shufaSavePerf';

export function applyPaperPerf(desk: any) {
  const renderer = desk?.paper?.renderer;
  if (!renderer || renderer[FLAG] || !isLowPowerDevice()) return;
  renderer[FLAG] = true;

  const proto = Object.getPrototypeOf(renderer);

  // 1. 物理步长翻倍（每帧步数减半）
  //    stepDT 在原版是 `private readonly` 实例字段，JS 运行时可直接遮蔽。
  const STEP_DT = 1 / 120;
  Object.defineProperty(renderer, 'stepDT', {
    configurable: true, writable: true, value: STEP_DT,
  });

  // 2. 墨更快「干」，活 tile 不跨笔画累积
  const dryDesc = Object.getOwnPropertyDescriptor(proto, 'dryingTime');
  if (dryDesc?.get) {
    Object.defineProperty(renderer, 'dryingTime', {
      configurable: true,
      get(this: any) {
        // 原版：Math.min(90, 3 / evaporation) + 0.5（本机约 13.4 秒）
        return Math.min(6, 3 / Math.max(this.evaporation, 0.01)) + 0.5;
      },
    });
  }

  // 3. 掉帧时不追步：把本帧 dt 夹到最多 3 个物理步
  const origSimulate = renderer.simulate;
  if (typeof origSimulate === 'function') {
    renderer.simulate = function (dt: number, now: number) {
      return origSimulate.call(this, Math.min(dt, 3 * this.stepDT), now);
    };
  }

  // 4. 湿区矩形按行合并成最多 3 组，减少每步的 draw call
  const wetDesc = Object.getOwnPropertyDescriptor(proto, 'wetRects');
  if (wetDesc?.get) {
    Object.defineProperty(renderer, 'wetRects', {
      configurable: true,
      get(this: any): Box[] {
        const rects: Box[] = wetDesc.get!.call(this);
        if (rects.length <= 3) return rects;
        // 原版已按行产出，等分 3 组、每组取外接框；不扩成整张纸。
        const groups = 3;
        const out: Box[] = [];
        for (let g = 0; g < groups; g++) {
          const from = Math.floor(g * rects.length / groups);
          const to = Math.floor((g + 1) * rects.length / groups);
          if (to <= from) continue;
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (let i = from; i < to; i++) {
            const b = rects[i];
            x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0);
            x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
          }
          out.push({ x0, y0, x1, y1 });
        }
        return out.length ? out : rects;
      },
    });
  }

  // 5. 自动保存延后，避开停笔后的大读回/压缩卡顿
  if (!desk[SAVE_FLAG] && typeof desk.markDirty === 'function') {
    desk[SAVE_FLAG] = true;
    const origMarkDirty = desk.markDirty;
    desk.markDirty = function (...args: any[]) {
      const r = origMarkDirty.apply(this, args);
      // 原版刚设了一个 10s 定时器；清掉换成 25s，其余状态原样保留。
      clearTimeout(this.saveTimer);
      this.saveTimer = window.setTimeout(this.autosave, 25_000);
      return r;
    };
  }

  // 诊断面板能直接看到生效的参数
  const b = (globalThis as any).__hanmoBoot;
  if (b) {
    b.paperPerf = {
      stepDT: renderer.stepDT,
      dryingTime: renderer.dryingTime,
      autosaveMs: 25_000,
      maxWetRects: 3,
    };
  }
}
